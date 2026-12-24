// Site settings from the app (Phase B of docs/superpowers/specs/2026-12-15-site-sync-design.md).
//
//   GET /v1/site/settings            -> { groups: { <name>: { label, values, rev, stepUp, canEdit } }, options, stepUp }
//   PUT /v1/site/settings/:group     {values, rev} -> { state: 'published', commit } | { state: 'unchanged' }
//   (the group "categories" is content/categories.json, not a key of site.config.json: site-categories.js)
//
// A group is a few keys of site.config.json (settings-schema.js GROUPS). A save is ONE guarded commit on main, made like a
// post's: the values are checked for the group (checkGroup), written into the file's own text with setKeys (every other
// byte as it was), then guardChange runs its own, separate check before the commit. `rev` fingerprints the values the form
// was opened on; when the live values changed since, nothing is written and the answer is 409 live_changed with the live
// values (the same choice as a post: use mine or start again).
// Who: owner and admin for details, contact and home picks; the owner only, with a fresh authenticator OTP in this session,
// for the newsletter and counter switches. The server decides; the app only hides what it would refuse.
// Errors: 400 bad_group / bad_request, 403 forbidden / step_up_required, 409 live_changed / totp_off / try_again,
// 422 invalid {fields}, 503 catalog_unavailable.
import { json, error, readJson } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { catalog } from './catalog.js';
import { sha256Hex } from './crypto.js';
import { setKeys } from './guards.js';
import { GROUPS, GROUP_NAMES, readGroup, checkGroup } from './settings-schema.js';
import { guardedCommit, site, withRetry, textAddition, message } from './publish.js';
import { needStepUp } from './settings.js';
import { CATEGORIES_GROUP, CATEGORIES_ROLES, categoriesView, putCategories } from './site-categories.js';

const BODY_MAX = 64 * 1024;

const revOf = (values) => sha256Hex(JSON.stringify(values)).then((h) => h.slice(0, 32));

function ctxOf(c) {
  return {
    posts: new Set(c.postFiles.keys()),
    categories: new Set((Array.isArray(c.categories) ? c.categories : []).map((x) => x?.slug).filter((s) => typeof s === 'string')),
  };
}

const may = (user, group) => GROUPS[group].roles.includes(user.role);

async function view(env, user, c) {
  const groups = {};
  for (const g of GROUP_NAMES) {
    if (!may(user, g) || GROUPS[g].own) continue;
    const values = readGroup(g, c.config);
    groups[g] = { label: GROUPS[g].label, values, rev: await revOf(values), stepUp: GROUPS[g].stepUp };
  }
  const options = {
    posts: [...c.postFiles.keys()].sort().map((slug) => ({ slug, title: c.titles.get(slug)?.title ?? slug })),
    categories: (Array.isArray(c.categories) ? c.categories : []).filter((x) => x && typeof x.slug === 'string').map((x) => ({ slug: x.slug, name: String(x.name ?? x.slug) })),
    commentsApi: Boolean(c.config.commentsApi),
  };
  // the one group that is not in site.config.json: the texts and labels of content/categories.json (site-categories.js)
  if (CATEGORIES_ROLES.includes(user.role)) groups[CATEGORIES_GROUP] = await categoriesView(c);
  return { groups, options };
}

export async function getSettingsRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  await limit(env, user, 'publish');
  const c = await site(() => catalog(env));
  return json(await view(env, user, c));
}

async function attempt(env, user, group, input, rev) {
  const c = await site(() => catalog(env));
  const now = readGroup(group, c.config);
  if (rev !== (await revOf(now))) return { conflict: now, rev: await revOf(now) };
  const { values, fields } = checkGroup(group, input, c.config, ctxOf(c));
  if (Object.keys(fields).length) return { invalid: fields };
  // only the keys whose value really changed are written
  const changes = {};
  for (const k of GROUPS[group].keys) {
    if (Object.hasOwn(values, k) && JSON.stringify(values[k]) !== JSON.stringify(c.config[k])) changes[k] = values[k];
  }
  if (!Object.keys(changes).length) return { state: 'unchanged' };
  let text;
  try {
    text = setKeys(c.configText, changes);
  } catch {
    throw error(503, 'catalog_unavailable');
  }
  const commit = await guardedCommit(env, c, message('Settings', GROUPS[group].label, user, ''), [textAddition('site.config.json', text)], []);
  return { state: 'published', commit, keys: Object.keys(changes) };
}

export async function putSettingsRoute(request, m, env) {
  const group = m[1];
  if (group === CATEGORIES_GROUP) {
    const { user } = await requireSession(env, request, { roles: CATEGORIES_ROLES });
    const b = await readJson(request, BODY_MAX);
    if (typeof b.rev !== 'string' || b.rev.length > 64 || !b.values || typeof b.values !== 'object' || Array.isArray(b.values)) return error(400, 'bad_request');
    await limit(env, user, 'publish');
    return putCategories(env, user, b.values, b.rev);
  }
  if (!GROUP_NAMES.includes(group) || GROUPS[group].own) return error(400, 'bad_group');
  const { user, session } = await requireSession(env, request, { roles: ['owner', 'admin'] });
  if (!may(user, group)) return error(403, 'forbidden');
  const b = await readJson(request, BODY_MAX);
  if (typeof b.rev !== 'string' || b.rev.length > 64 || !b.values || typeof b.values !== 'object' || Array.isArray(b.values)) return error(400, 'bad_request');
  if (GROUPS[group].stepUp) await needStepUp(env, user, session);
  await limit(env, user, 'publish');
  const out = await withRetry(() => attempt(env, user, group, b.values, b.rev));
  if (out.conflict) return json({ error: 'live_changed', live: out.conflict, rev: out.rev }, 409);
  if (out.invalid) return json({ error: 'invalid', fields: out.invalid }, 422);
  if (out.state === 'published') await audit(env, user.id, 'site.settings', `settings:${group}`, { group, keys: out.keys, commit: out.commit });
  return json(out.state === 'published' ? { state: 'published', commit: out.commit, group } : { state: 'unchanged', group });
}
