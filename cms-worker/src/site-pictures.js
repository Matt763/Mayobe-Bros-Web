// Hero and page pictures from the app (Phase D of docs/superpowers/specs/2026-12-15-site-sync-design.md).
//
//   GET /v1/site/pictures   -> { slots: [{ id, group, label, path }], limits, rev }
//   PUT /v1/site/pictures   { slot, bytes (base64 WebP), rev } -> { state: 'published', commit, path, width, height, size }
//
// A slot is a picture path the site reads: a key of site.config.json "pageHeroes" (id "hero:<key>") or the "image" of an entry of
// content/categories.json (id "cat:<category>/<label>/<section>"). A save is ONE guarded commit on main holding the new WebP
// (assets/img/heroes/<name>-<8 hex of its bytes>.webp, a new name every time, so no visitor or CDN keeps the old picture) and the
// one changed path in the config or the categories file, written into the file's own text (every other byte as it was). The
// Worker checks the bytes itself (media-spec.js: a real still WebP, at most 250 KB, 1280 to 1920 px wide, a banner shape) and
// guards.js checks the commit again as its last line of defence. The old picture file stays on the site (nothing is deleted).
// Who: owner and admin. Errors: 400 bad_request / bad_slot, 403 forbidden, 409 live_changed / picture_in_use / try_again,
// 413 too_large (the request), 422 picture_invalid { reason }, 503 catalog_unavailable.
import { json, error, readJson } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog } from './catalog.js';
import { sha256Hex } from './crypto.js';
import { setObjectString, setCategoryImages, categoryImages } from './guards.js';
import { checkMedia, MEDIA_KINDS, BANNER_RATIO } from './media-spec.js';
import { guardedCommit, site, withRetry, textAddition, message, b64 } from './publish.js';

const BODY_MAX = 400 * 1024; // 250 KB of picture as base64 is about 334 KB
const HERO_DIR = 'assets/img/heroes';
const HASHED = /-[0-9a-f]{8}$/;

const revOf = (parts) => sha256Hex(JSON.stringify(parts)).then((h) => h.slice(0, 32));

const humanKey = (key) => key.split('/').map((p) => p.replace(/-/g, ' ')).join(' / ');

// Every picture slot of the site at the head: { id, group, label, path }.
export function slotsOf(c) {
  const slots = [];
  const heroes = c.config?.pageHeroes;
  if (heroes && typeof heroes === 'object' && !Array.isArray(heroes)) {
    for (const [key, path] of Object.entries(heroes)) {
      if (typeof path === 'string') slots.push({ id: `hero:${key}`, group: 'Pages', label: humanKey(key), path });
    }
  }
  let images;
  try {
    images = categoryImages(c.categoriesText);
  } catch {
    images = new Map();
  }
  const names = new Map();
  const walk = (list, prefix, depth) => {
    for (const e of Array.isArray(list) ? list : []) {
      if (!e || typeof e.slug !== 'string') continue;
      const addr = prefix ? `${prefix}/${e.slug}` : e.slug;
      names.set(addr, String(e.name ?? e.slug));
      walk(e.labels, addr, depth + 1);
      walk(e.sections, addr, depth + 1);
    }
  };
  walk(c.categories, '', 0);
  for (const [addr, v] of images) {
    const depth = addr.split('/').length;
    slots.push({
      id: `cat:${addr}`,
      group: depth === 1 ? 'Categories' : depth === 2 ? 'Labels' : 'Sections',
      label: names.get(addr) ?? addr,
      path: v.value,
    });
  }
  return slots;
}

const view = async (c) => {
  const slots = slotsOf(c);
  return {
    slots,
    limits: { maxBytes: MEDIA_KINDS.hero.max, maxSide: MEDIA_KINDS.hero.maxSide, minWidth: MEDIA_KINDS.hero.minWidth, ratioMin: BANNER_RATIO.min, ratioMax: BANNER_RATIO.max },
    rev: await revOf(slots.map((s) => [s.id, s.path])),
  };
};

export async function getPicturesRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'publish');
  const c = await site(() => catalog(env));
  return json(await view(c));
}

function fromBase64(s) {
  if (typeof s !== 'string' || s.length > BODY_MAX || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

// The new path of a slot's picture: the old stem without a trailing hash, plus 8 hex characters of the new bytes.
const pathFor = (old, hash8) => {
  const stem = (/([^/]+)\.webp$/.exec(old)?.[1] ?? 'picture').replace(HASHED, '');
  return `${HERO_DIR}/${stem}-${hash8}.webp`.replace(/\/+/g, '/');
};

async function attempt(env, user, slot, bytes, hash8, rev) {
  const c = await site(() => catalog(env));
  const now = await view(c);
  if (rev !== now.rev) return { conflict: now };
  const target = now.slots.find((s) => s.id === slot);
  if (!target) return { bad: true };
  const path = pathFor(target.path, hash8);
  if (path === target.path) return { state: 'unchanged', path };
  // one picture, one place: the same bytes must not already be another slot's picture
  if (now.slots.some((s) => s.id !== slot && s.path.endsWith(`-${hash8}.webp`))) return { inUse: true };
  let text;
  let config;
  try {
    if (slot.startsWith('hero:')) {
      const key = slot.slice(5);
      config = setObjectString(c.configText, 'pageHeroes', key, path);
    } else {
      config = setCategoryImages(c.categoriesText, { [slot.slice(4)]: path });
    }
    text = config;
  } catch {
    throw error(503, 'catalog_unavailable');
  }
  const file = slot.startsWith('hero:') ? 'site.config.json' : 'content/categories.json';
  const label = target.label;
  const commit = await guardedCommit(env, c, message('Picture', label, user, ''), [{ path, contents: b64(bytes) }, textAddition(file, text)], []);
  return { state: 'published', commit, path, file };
}

export async function putPicturesRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  const b = await readJson(request, BODY_MAX + 1024);
  if (typeof b.slot !== 'string' || b.slot.length > 200 || !/^(?:hero|cat):[A-Za-z0-9/_.-]+$/.test(b.slot)
    || typeof b.rev !== 'string' || b.rev.length > 64) return error(400, 'bad_request');
  const bytes = fromBase64(b.bytes);
  if (!bytes) return error(400, 'bad_request');
  const info = checkMedia('hero', bytes);
  if (!info.ok) return json({ error: 'picture_invalid', reason: info.error, size: bytes.byteLength, max: MEDIA_KINDS.hero.max }, 422);
  await limit(env, user, 'publish');
  const hash8 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 4).map((x) => x.toString(16).padStart(2, '0')).join('');
  const out = await withRetry(() => attempt(env, user, b.slot, bytes, hash8, b.rev));
  if (out.conflict) return json({ error: 'live_changed', live: out.conflict.slots, rev: out.conflict.rev }, 409);
  if (out.bad) return error(400, 'bad_slot');
  if (out.inUse) return error(409, 'picture_in_use');
  if (out.state === 'unchanged') return json({ state: 'unchanged', path: out.path });
  await audit(env, user.id, 'site.picture', `picture:${b.slot}`, { slot: b.slot, path: out.path, bytes: bytes.byteLength, commit: out.commit });
  return json({ state: 'published', commit: out.commit, path: out.path, width: info.width, height: info.height, size: bytes.byteLength });
}
