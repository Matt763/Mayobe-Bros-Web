// The settings of a website of the "wildlife" kind (src/sites.js), reached only as /v1/sites/<site>/site/settings. The same
// addresses and answers as the first website's settings (src/site-settings.js), so the app's form works on either:
//
//   GET /v1/site/settings            -> { kind: 'wildlife', groups: { <name>: { label, values, rev, stepUp: false } }, options }
//   PUT /v1/site/settings/:group     { rev, values } -> { state: 'published', commit, group } | { state: 'unchanged', group }
//
// A group is a few keys of ONE file of the website's repository (GROUPS below, a closed list):
//   content/site.json         2-space JSON. Only the keys that really changed are replaced in the file's own text (setKeys).
//   content/categories.json   2-space JSON, a list. Written again whole, and only when the file as it is comes out of that
//                             writing byte for byte; otherwise nothing is written (503), so a save never reformats a file.
//   content/videos.json       ONE line, as Python's json.dumps(list, ensure_ascii=False) writes it (pyJson). The same rule.
// content/posts.json is never read or written here. A save is one commit on the head the checks were made on (expectedHeadOid;
// a push in between: the save is made again, once). `rev` fingerprints the values the form was opened on: when the live values
// are others, nothing is written and the answer is 409 live_changed with the live values.
// A value the form sends back exactly as the file has it is kept as it is, whatever the rules say today: a rule added later
// never stands in the way of changing another field.
// Who: owner and admin, enforced here; the group "ads" (the ads manager) is the owner's alone and needs a fresh authenticator
// OTP in this session, as the first website's does. Errors: 400 bad_group / bad_request, 403 forbidden / step_up_required,
// 409 live_changed / totp_off / try_again,
// 422 invalid { fields }, 503 catalog_unavailable. Audit: site.settings, with the group, the changed keys and the commit.
import { json, error, readJson, safeText } from './http.js';
import { limit } from './limits.js';
import { requireSession } from './session.js';
import { audit } from './audit.js';
import { sha256Hex } from './crypto.js';
import { gh } from './github.js';
import { setKeys } from './guards.js';
import { plainText, adsFields } from './settings-schema.js';
import { needStepUp } from './settings.js';
import { site as fromGit, withRetry, textAddition, message } from './publish.js';
import { blobs, bodyFiles, wildlifeTitles, labelSlugOf, resetWildlifeCache } from './wildlife.js';

const BODY_MAX = 128 * 1024;
const ROLES = ['owner', 'admin'];
const SITE_FILE = 'content/site.json';
const CATEGORIES_FILE = 'content/categories.json';
const VIDEOS_FILE = 'content/videos.json';
const FILES = [SITE_FILE, CATEGORIES_FILE, VIDEOS_FILE];

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const SITE_PATH = /^\/[A-Za-z0-9/_#-]*$/;
const LABEL_NAME = /^[A-Za-z0-9 &'-]+$/;
const LABELS_MAX = 20; // labels in one category
const LABELS_NEW_MAX = 5; // new labels in one save
const SPOTLIGHT_MAX = 5;
const POPULAR_MAX = 6;

const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const chars = (s) => [...s].length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tidy = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** The groups of settings: the file each one is in, and the keys of it that a save may write. */
export const WILDLIFE_GROUPS = Object.freeze({
  details: { label: 'Site details', file: SITE_FILE, keys: ['tagline', 'description', 'email', 'byline'] },
  social: { label: 'Social links', file: SITE_FILE, keys: ['social'] },
  home: { label: 'Home page', file: SITE_FILE, keys: ['spotlightSpecies', 'popularPosts'] },
  slides: { label: 'Home page slides', file: SITE_FILE, keys: ['slides'] },
  videos: { label: 'Videos', file: VIDEOS_FILE, keys: ['videos'] },
  categories: { label: 'Categories and labels', file: CATEGORIES_FILE, keys: ['categories'] },
  // The ads manager: the owner's alone (`roles`), and a save needs a fresh authenticator OTP (`stepUp`), as on the first website
  // (settings-schema.js GROUPS.ads). The value is checked with the websites' own module. No other group here has either rule.
  ads: { label: 'Advertisements', file: SITE_FILE, keys: ['ads'], roles: ['owner'], stepUp: true },
});
const mayGroup = (user, group) => (WILDLIFE_GROUPS[group].roles ?? ROLES).includes(user.role);
export const WILDLIFE_GROUP_NAMES = Object.freeze(Object.keys(WILDLIFE_GROUPS));

const DETAILS = { tagline: ['Tagline', 10, 200], description: ['Site description', 50, 300], byline: ['Byline', 2, 80] };
const SLIDE_TEXT = { alt: ['Picture description', 10, 300], kicker: ['Small heading', 0, 60], title: ['Title', 2, 60], text: ['Text', 10, 300] };
const VIDEO_TEXT = { title: ['Title', 2, 120], description: ['Description', 0, 600] };
const CATEGORY_TEXT = { short: ['Short description', 20, 220], seoTitle: ['Search title', 20, 90], seoDescription: ['Search description', 60, 220], keywords: ['Keywords', 0, 400] };

/** A value as Python's json.dumps(value, ensure_ascii=False) writes it: one line, ", " between items and ": " after a key. */
export function pyJson(v) {
  if (v === null) return 'null';
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(pyJson).join(', ')}]`;
  if (isPlain(v)) return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${pyJson(x)}`).join(', ')}}`;
  throw new Error('This value cannot be written as JSON.');
}

// ---------- what the form shows ----------

const listOf = (v) => (Array.isArray(v) ? v.filter(isPlain) : []);
const slugsOf = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : []);

/** The values of one group as the form shows them, from the files as they are: live = { site, categories, videos } (parsed).
 * These are what `rev` fingerprints, and the shape a save sends back. */
export function readWildlifeGroup(group, live) {
  const s = live.site;
  if (group === 'details') return { tagline: str(s.tagline), description: str(s.description), email: str(s.email), byline: str(s.byline) };
  if (group === 'social') return { social: listOf(s.social).map((x) => ({ name: str(x.name), href: str(x.href) })) };
  if (group === 'home') return { spotlightSpecies: slugsOf(s.spotlightSpecies), popularPosts: slugsOf(s.popularPosts) };
  if (group === 'slides') {
    return { slides: listOf(s.slides).map((x) => ({ id: str(x.id), alt: str(x.alt), kicker: str(x.kicker), title: str(x.title), text: str(x.text), cta: { label: str(x.cta?.label), href: str(x.cta?.href) } })) };
  }
  if (group === 'videos') return { videos: listOf(live.videos).map((x) => ({ id: str(x.id), title: str(x.title), description: str(x.description), featured: x.featured === true })) };
  if (group === 'categories') {
    return { categories: listOf(live.categories).map((c) => ({
      slug: str(c.slug), short: str(c.short), seoTitle: str(c.seoTitle), seoDescription: str(c.seoDescription), keywords: str(c.keywords),
      labels: listOf(c.labels).map((l) => ({ name: str(l.name), slug: str(l.slug) })),
    })) };
  }
  // the stored value as it is (null when the file has no such key: nothing can be saved then, a save never adds a key)
  if (group === 'ads') return { ads: isPlain(s.ads) ? s.ads : null };
  return {};
}

// ---------- the checks (pure) ----------

/** A full https address of at most `max` characters, as it was typed (trimmed), or null. */
function webAddress(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s.startsWith('https://') || chars(s) > max || /[\s<>"'\\`]/.test(s) || HIDDEN.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password || u.port) return null;
  } catch {
    return null;
  }
  return s;
}

/** Where a slide's button leads: a page of the website ("/birds/") or a full https address; else null. */
function slideAddress(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.startsWith('/')) return chars(s) <= 200 && SITE_PATH.test(s) && !s.includes('//') ? s : null;
  return webAddress(s, 300);
}

// One text of an entry (a slide, a video, a category): put into `next` when it is right, else a message under `key`. A text
// sent back as the entry has it stays untouched; an empty optional text is not added to an entry that never had the key.
function setText(next, was, input, name, [label, min, max], fields, key) {
  const now = str(was[name]);
  if (typeof input === 'string' && input === now) return;
  const t = plainText(input, label, min, max, fields, key);
  if (t === null) return;
  if (t === '' && !Object.hasOwn(was, name)) return;
  next[name] = t;
}

// A list of 1 to `max` live articles without repeats, or null with a message under `key`.
function picks(input, was, max, ctx, fields, key) {
  if (Array.isArray(input) && Array.isArray(was) && same(input, was)) return was;
  if (!Array.isArray(input) || input.length < 1 || input.length > max) fields[key] = `Choose 1 to ${max} articles.`;
  else if (input.some((s) => typeof s !== 'string' || s.length > 100 || !SLUG.test(s))) fields[key] = 'One of the articles is not on the site.';
  else if (new Set(input).size !== input.length) fields[key] = 'An article is chosen twice.';
  else if (ctx.posts && input.some((s) => !ctx.posts.has(s))) fields[key] = 'One of the articles is not on the site.';
  else return input.slice();
  return null;
}

const NOT_THE_SITES = (what) => `The ${what} do not match the website. Open the form again.`;

// The labels of one category from the form: every label the website has, in any order, and new ones. null with messages.
function checkLabels(input, cur, at, fields, count) {
  const was = listOf(cur.labels);
  if (!Array.isArray(input)) {
    fields[at] = 'The labels could not be read.';
    return null;
  }
  const used = new Set(was.map((l) => l.slug));
  const kept = new Set();
  const out = [];
  let ok = true;
  const bad = (j, msg) => {
    fields[`${at}.${j}`] = msg;
    ok = false;
  };
  input.forEach((l, j) => {
    if (!isPlain(l) || typeof l.name !== 'string') return bad(j, 'This label could not be read.');
    const existing = was.find((x) => x.name === l.name);
    if (existing) {
      if (kept.has(existing)) return bad(j, 'This label is listed twice.');
      if (l.slug !== undefined && l.slug !== '' && l.slug !== existing.slug) return bad(j, 'The address of a label cannot be changed here.');
      kept.add(existing);
      return out.push(existing);
    }
    // a new label: its address is made from its name, the way the website's build makes it
    const name = tidy(l.name);
    if (chars(name) < 2 || chars(name) > 40 || !LABEL_NAME.test(name)) return bad(j, "A label name has 2 to 40 letters, numbers, spaces, & ' or -.");
    const slug = labelSlugOf(name);
    if (!SLUG.test(slug)) return bad(j, 'That name cannot be made into a web address. Use words of letters or numbers with one space between them.');
    if (used.has(slug)) return bad(j, 'This category already has a label with that address.');
    used.add(slug);
    count.added += 1;
    return out.push({ name, slug });
  });
  if (!ok) return null;
  if (was.some((l) => !kept.has(l))) fields[at] = 'A label the website has cannot be removed or renamed here.';
  else if (out.length > was.length && out.length > LABELS_MAX) fields[at] = `A category can have at most ${LABELS_MAX} labels.`;
  else if (out.length > was.length && count.added > LABELS_NEW_MAX) fields[at] = `Add at most ${LABELS_NEW_MAX} new labels in one save.`;
  else return out;
  return null;
}

/**
 * Checks what the form sent for one group against the files as they are. live = { site, categories, videos } (parsed),
 * ctx = { posts: Set of the live articles' slugs }. Returns { values, fields }: values = the new value of each key of the group
 * (for `videos` and `categories` the whole new list; every key of an entry that the form does not edit is the file's own),
 * fields = a message for each field that is not right ({} when all is well).
 * Field keys: details `tagline|description|email|byline`; social `social`, `social.<i>.name`, `social.<i>.href`;
 * home `spotlightSpecies`, `popularPosts`; slides `slides`, `slides.<i>.alt|kicker|title|text|cta.label|cta.href`;
 * videos `videos`, `videos.<i>.id|title|description|featured`; categories `categories`,
 * `categories.<i>.short|seoTitle|seoDescription|keywords|labels`, `categories.<i>.labels.<j>`; `form` when it is not a form.
 */
export function checkWildlifeGroup(group, input, live, ctx = {}) {
  const fields = {};
  const values = {};
  if (!isPlain(input)) return { values, fields: { form: 'The form could not be read.' } };
  const s = live.site;

  if (group === 'details') {
    for (const [k, rule] of Object.entries(DETAILS)) {
      if (typeof input[k] === 'string' && input[k] === s[k]) values[k] = s[k];
      else {
        const t = plainText(input[k], ...rule, fields, k);
        if (t !== null) values[k] = t;
      }
    }
    const email = typeof input.email === 'string' ? input.email.trim() : '';
    if (email === s.email && email) values.email = email;
    else if (!EMAIL.test(email) || chars(email) > 120 || HIDDEN.test(email)) fields.email = 'Email address looks incorrect.';
    else values.email = email;
  } else if (group === 'social') {
    const was = listOf(s.social);
    const list = input.social;
    if (!Array.isArray(list) || list.length !== was.length) fields.social = NOT_THE_SITES('social links');
    else {
      const out = [];
      list.forEach((e, i) => {
        const cur = was[i];
        if (!isPlain(e) || e.name !== cur.name) {
          fields[`social.${i}.name`] = 'This link is not one of the website\'s.';
          return;
        }
        // the build prints every entry: an entry cannot be emptied to hide it
        const href = typeof e.href === 'string' && e.href === cur.href ? cur.href : webAddress(e.href, 200);
        if (href === null) fields[`social.${i}.href`] = 'Give the full address, starting with https://';
        else out.push({ ...cur, href });
      });
      if (!Object.keys(fields).length) values.social = out;
    }
  } else if (group === 'home') {
    const spot = picks(input.spotlightSpecies, s.spotlightSpecies, SPOTLIGHT_MAX, ctx, fields, 'spotlightSpecies');
    const popular = picks(input.popularPosts, s.popularPosts, POPULAR_MAX, ctx, fields, 'popularPosts');
    if (spot) values.spotlightSpecies = spot;
    if (popular) values.popularPosts = popular;
  } else if (group === 'slides') {
    const was = listOf(s.slides);
    const list = input.slides;
    const ids = was.map((x) => x.id);
    // a slide needs pictures made by the site's own tools: none is added or removed here, only put in another order
    if (!Array.isArray(list) || list.length !== was.length || !list.every((x) => isPlain(x) && ids.includes(x.id)) || new Set(list.map((x) => x.id)).size !== list.length) {
      fields.slides = NOT_THE_SITES('slides');
    } else {
      const out = list.map((x, i) => {
        const cur = was.find((y) => y.id === x.id);
        const next = { ...cur };
        for (const [k, rule] of Object.entries(SLIDE_TEXT)) setText(next, cur, x[k], k, rule, fields, `slides.${i}.${k}`);
        const curCta = isPlain(cur.cta) ? cur.cta : {};
        const cta = isPlain(x.cta) ? x.cta : {};
        const nextCta = { ...curCta };
        setText(nextCta, curCta, cta.label, 'label', ['Button text', 2, 40], fields, `slides.${i}.cta.label`);
        if (!(typeof cta.href === 'string' && cta.href === curCta.href)) {
          const href = slideAddress(cta.href);
          if (href === null) fields[`slides.${i}.cta.href`] = 'Give a page of this website starting with /, or a full address starting with https://';
          else nextCta.href = href;
        }
        next.cta = nextCta;
        return next;
      });
      if (!Object.keys(fields).length) values.slides = out;
    }
  } else if (group === 'videos') {
    const was = listOf(live.videos);
    const list = input.videos;
    // a video is made by the site's own tools: none is added here; one that is left out is taken off
    if (!Array.isArray(list) || list.length < 1 || list.length > was.length || !list.every(isPlain)) fields.videos = NOT_THE_SITES('videos');
    else {
      const seen = new Set();
      const out = [];
      let featured = 0;
      list.forEach((x, i) => {
        const at = (k) => `videos.${i}.${k}`;
        const cur = typeof x.id === 'string' ? was.find((y) => y.id === x.id) : null;
        if (!cur) return void (fields[at('id')] = 'This video is not on the website.');
        if (seen.has(cur.id)) return void (fields[at('id')] = 'This video is listed twice.');
        seen.add(cur.id);
        const next = { ...cur };
        for (const [k, rule] of Object.entries(VIDEO_TEXT)) setText(next, cur, x[k], k, rule, fields, at(k));
        if (typeof x.featured !== 'boolean') fields[at('featured')] = 'Choose yes or no.';
        else if (x.featured && cur.section !== 'documentaries') fields[at('featured')] = 'Only a documentary can be featured.';
        else if (x.featured && ++featured > 1) fields[at('featured')] = 'Only one video can be featured.';
        else if (x.featured) next.featured = true;
        else delete next.featured;
        return void out.push(next);
      });
      const idsOk = !Object.keys(fields).some((k) => k.endsWith('.id'));
      if (idsOk && [...new Set(was.map((y) => y.section))].some((sec) => !out.some((y) => y.section === sec))) fields.videos = 'Keep at least one video in every section.';
      if (!Object.keys(fields).length) values.videos = out;
    }
  } else if (group === 'categories') {
    const was = Array.isArray(live.categories) ? live.categories : [];
    const list = input.categories;
    if (!Array.isArray(list) || list.length !== was.length || !list.every((c, i) => isPlain(c) && isPlain(was[i]) && typeof c.slug === 'string' && c.slug === was[i].slug)) {
      fields.categories = NOT_THE_SITES('categories');
    } else {
      const count = { added: 0 };
      const out = list.map((c, i) => {
        const cur = was[i];
        const next = { ...cur }; // its name and its hand-written description are the file's own
        for (const [k, rule] of Object.entries(CATEGORY_TEXT)) setText(next, cur, c[k], k, rule, fields, `categories.${i}.${k}`);
        const labels = checkLabels(c.labels, cur, `categories.${i}.labels`, fields, count);
        if (labels && !same(labels, cur.labels)) next.labels = labels;
        return next;
      });
      if (!Object.keys(fields).length) values.categories = out;
    }
  } else if (group === 'ads') {
    if (same(input.ads, s.ads) && isPlain(s.ads)) values.ads = s.ads;
    else if (input.ads === null && !isPlain(s.ads)) {
      // the file has no such key: the form shows nothing and sends nothing back, and nothing is written
    } else {
      Object.assign(fields, adsFields(input.ads, 'wildlife'));
      if (!Object.keys(fields).length) values.ads = input.ads;
    }
  }
  return { values, fields };
}

// ---------- reading the repository ----------

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The three files at `ref`, parsed, with the text of each. THROWS when one is missing or is not what it should be. */
async function readLive(env, ref) {
  const [s, c, v] = await blobs(env, ref, FILES);
  if (!s || !c || !v) throw new Error('A settings file is missing.');
  const live = { site: parsed(s.text), categories: parsed(c.text), videos: parsed(v.text) };
  if (!isPlain(live.site) || !Array.isArray(live.categories) || !Array.isArray(live.videos)) throw new Error('A settings file could not be read.');
  return { live, text: { [SITE_FILE]: s.text, [CATEGORIES_FILE]: c.text, [VIDEOS_FILE]: v.text } };
}

const revOf = (values) => sha256Hex(JSON.stringify(values)).then((h) => h.slice(0, 32));

// GitHub or the site could not be reached, or a file is not what it should be: 503, never a stack or a token.
async function fromSite(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Response) throw e;
    throw error(503, 'catalog_unavailable');
  }
}

// GET site/settings. Owner and admin.
export async function getWildlifeSettingsRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { roles: ROLES });
  await limit(env, user, 'publish');
  const [{ live }, files, titles] = await fromSite(() => Promise.all([readLive(env, env.GH_BRANCH), bodyFiles(env), wildlifeTitles(env)]));
  const groups = {};
  for (const g of WILDLIFE_GROUP_NAMES) {
    if (!mayGroup(user, g)) continue;
    const values = readWildlifeGroup(g, live);
    groups[g] = { label: WILDLIFE_GROUPS[g].label, values, rev: await revOf(values), stepUp: WILDLIFE_GROUPS[g].stepUp === true };
  }
  const options = {
    // the live articles, for the home page's lists
    posts: [...files.keys()].sort().map((slug) => {
      const t = titles.get(slug);
      return { slug, title: t ? safeText(t.t, 200) : slug, category: t?.c ?? null, label: t?.l ?? null };
    }),
    // what the form shows beside a value and never sends back: none of it can be changed here
    videos: listOf(live.videos).map((x) => ({ id: str(x.id), provider: str(x.provider), section: str(x.section), videoId: str(x.videoId) })),
    categories: listOf(live.categories).map((c) => ({ slug: str(c.slug), name: safeText(c.name ?? c.slug, 80) })),
    slides: listOf(live.site.slides).map((x) => ({ id: str(x.id), image: str(x.image) })),
    social: listOf(live.site.social).map((x) => ({ name: str(x.name), icon: str(x.icon) })),
  };
  return json({ kind: 'wildlife', groups, options });
}

// One save against the current head. Returns { conflict, rev } | { invalid } | { state } or THROWS a ready Response or HeadMoved.
async function attempt(env, user, group, input, rev) {
  const api = gh(env);
  const g = WILDLIFE_GROUPS[group];
  const headOid = await fromGit(() => api.headOid());
  const { live, text } = await fromGit(() => readLive(env, headOid));
  const now = readWildlifeGroup(group, live);
  const liveRev = await revOf(now);
  if (rev !== liveRev) return { conflict: now, rev: liveRev };
  const ctx = group === 'home' ? { posts: new Set((await fromGit(() => bodyFiles(env))).keys()) } : {};
  const { values, fields } = checkWildlifeGroup(group, input, live, ctx);
  if (Object.keys(fields).length) return { invalid: fields };

  const before = text[g.file];
  let after;
  let keys;
  if (g.file === SITE_FILE) {
    // only the keys whose value really changed are replaced, in the file's own text
    const changes = {};
    for (const k of g.keys) if (Object.hasOwn(values, k) && !same(values[k], live.site[k])) changes[k] = values[k];
    keys = Object.keys(changes);
    if (!keys.length) return { state: 'unchanged' };
    try {
      after = setKeys(before, changes);
    } catch {
      throw error(503, 'catalog_unavailable');
    }
  } else {
    const list = values[group];
    const was = group === 'videos' ? live.videos : live.categories;
    if (same(list, was)) return { state: 'unchanged' };
    // the file is written again whole, in its own style: only when that style is the one it has now, byte for byte
    const tail = before.endsWith('\n') ? '\n' : '';
    const write = group === 'videos' ? (v) => pyJson(v) + tail : (v) => `${JSON.stringify(v, null, 2)}${tail}`;
    let asItIs;
    try {
      asItIs = write(was);
      after = write(list);
    } catch {
      throw error(503, 'catalog_unavailable');
    }
    if (asItIs !== before) throw error(503, 'catalog_unavailable');
    keys = [group];
  }
  if (after === before) return { state: 'unchanged' };
  const commit = await fromGit(() => api.commit({ ...message('Settings', g.label, user, ''), additions: [textAddition(g.file, after)], deletions: [], expectedHeadOid: headOid }));
  return { state: 'published', commit, keys };
}

// PUT site/settings/:group { rev, values }. Owner and admin.
export async function putWildlifeSettingsRoute(request, m, env) {
  const { user, session } = await requireSession(env, request, { roles: ROLES });
  const group = m[1];
  if (!WILDLIFE_GROUP_NAMES.includes(group)) return error(400, 'bad_group');
  if (!mayGroup(user, group)) return error(403, 'forbidden');
  const b = await readJson(request, BODY_MAX);
  if (typeof b.rev !== 'string' || b.rev.length > 64 || !isPlain(b.values)) return error(400, 'bad_request');
  if (WILDLIFE_GROUPS[group].stepUp) await needStepUp(env, user, session);
  await limit(env, user, 'publish');
  const out = await withRetry(() => attempt(env, user, group, b.values, b.rev));
  if (out.conflict) return json({ error: 'live_changed', live: out.conflict, rev: out.rev }, 409);
  if (out.invalid) return json({ error: 'invalid', fields: out.invalid }, 422);
  if (out.state !== 'published') return json({ state: 'unchanged', group });
  resetWildlifeCache(); // the editor's list of categories and labels is read again
  const site = env.SITE_ID;
  await audit(env, user.id, 'site.settings', `${site}:settings:${group}`, { group, keys: out.keys, commit: out.commit, site });
  return json({ state: 'published', commit: out.commit, group });
}

export const WILDLIFE_SITE_ROUTES = [
  ['GET', /^\/v1\/site\/settings$/, getWildlifeSettingsRoute],
  ['PUT', /^\/v1\/site\/settings\/([a-z]{1,20})$/, putWildlifeSettingsRoute],
];
