// The site.config.json settings the app may change, as a short closed registry of GROUPS (Phase B of
// docs/superpowers/specs/2026-12-15-site-sync-design.md). Pure: no imports from the Worker, so guards.js (the last line of
// defence before a commit) and site-settings.js (the routes) read the same rules.
//
// A group names the top-level keys of site.config.json it may write (its `keys`), who may write it (`roles`), whether the
// write needs a fresh authenticator OTP (`stepUp`) and how its values are checked (checkGroup). Nothing outside these keys is
// ever editable here: adsense, analytics, turnstileSiteKey, commentsApi, indexNowKey, verification, blockAiCrawlers, aiAnswers,
// copyGuard, resultsData, pastPapers, name, siteUrl, language and the rest stay a code change. pageHeroes (picture paths) is
// editable only through the picture route, with the picture's bytes in the same commit.
// The one import is the ads manager's own rules (scripts/lib/ads-config.mjs: no dependencies, no Node-only API), the same file
// the two websites' builds and the app check the key "ads" with. AdSense ("adsense") is another, older key and stays out.

import { checkAds, checkForSite } from '../../scripts/lib/ads-config.mjs';

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const chars = (s) => [...s].length;
const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

// text the person typed: tidy (NFKC, spaces collapsed), no hidden characters, no angle brackets (the build escapes text, but a
// setting never needs markup)
const tidy = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

export const GROUPS = Object.freeze({
  details: { label: 'Site details', keys: ['slogan', 'title', 'description', 'keywords', 'heroBadge', 'footerText', 'footerCopyright'], roles: ['owner', 'admin'], stepUp: false },
  contact: { label: 'Social links and contact', keys: ['social', 'contact'], roles: ['owner', 'admin'], stepUp: false },
  home: { label: 'Home page picks', keys: ['homePaths', 'homeRecentCount'], roles: ['owner', 'admin'], stepUp: false },
  construction: { label: 'Under construction', keys: ['maintenance'], roles: ['owner', 'admin'], stepUp: false },
  switches: { label: 'Newsletter and visit counter', keys: ['newsletterAction', 'stats'], roles: ['owner'], stepUp: true },
  // The ads manager (the owner's ads of any network, where and how many, the automatic formats, video adverts): one key, an object
  // of fields only, the owner's alone and never without a fresh authenticator OTP. The second kind of website has the same group
  // (wildlife-site.js).
  ads: { label: 'Advertisements', keys: ['ads'], roles: ['owner'], stepUp: true },
  // Page pictures (Phase D): the values are picture paths, and a path may change only together with the picture's own bytes in the
  // same commit, so this group is written by site-pictures.js (PUT /v1/site/pictures), never by the generic settings route.
  pictures: { label: 'Page pictures', keys: ['pageHeroes'], roles: ['owner', 'admin'], stepUp: false, own: true },
});
export const GROUP_NAMES = Object.freeze(Object.keys(GROUPS));
export const SETTING_KEYS = Object.freeze(GROUP_NAMES.flatMap((g) => GROUPS[g].keys));

const DETAILS = {
  slogan: ['Slogan', 10, 200],
  title: ['Home page title', 20, 90],
  description: ['Site description', 50, 200],
  keywords: ['Keywords', 0, 300],
  heroBadge: ['Home badge', 2, 40],
  footerText: ['Footer text', 20, 400],
  footerCopyright: ['Copyright line', 0, 120],
};
const SOCIAL_HOSTS = {
  facebook: ['facebook.com'],
  twitter: ['x.com', 'twitter.com'],
  instagram: ['instagram.com'],
  linkedin: ['linkedin.com'],
  whatsapp: ['whatsapp.com', 'wa.me'],
};
// "Under construction": which pages can be covered. The fixed addresses below, a whole category (/category/<slug>/*) or one
// article (post:<slug>, the build turns it into the article's address). Policy pages and the email-link pages are never listed.
export const MAINTENANCE_FIXED = Object.freeze(['/', '/about/', '/contact/', '/advertise/', '/popular/', '/rss/', '/search/', '/post/*']);
const MAINTENANCE_MAX_PAGES = 30;

const CONTACT_KEYS = ['general', 'support', 'executive'];
const CONTACT_LABEL = { general: 'General email', support: 'Support email', executive: 'Executive email' };

// (exported: the second website's settings, src/wildlife-site.js, check their text the same way)
export function plainText(raw, label, min, max, fields, key) {
  if (typeof raw !== 'string') return (fields[key] = `${label} must be text.`), null;
  const t = tidy(raw);
  if (HIDDEN.test(raw.replace(/[\n\t]/g, ' '))) return (fields[key] = `${label} has hidden characters.`), null;
  if (/[<>]/.test(t)) return (fields[key] = `${label} cannot hold < or >.`), null;
  if (chars(t) < min) return (fields[key] = min === 1 ? `${label} is required.` : `${label} needs at least ${min} characters.`), null;
  if (chars(t) > max) return (fields[key] = `${label} can have at most ${max} characters.`), null;
  return t;
}

function link(value, hosts) {
  const v = value.trim();
  if (!v) return { href: '' };
  if (chars(v) > 200) return { bad: 'Link can have at most 200 characters.' };
  if (!v.startsWith('https://')) return { bad: 'Link must start with https://.' };
  let u;
  try {
    u = new URL(v);
  } catch {
    return { bad: 'Link looks incorrect.' };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (u.username || u.password || u.port || !hosts.includes(host)) return { bad: `Link must be on ${hosts.join(' or ')}.` };
  return { href: u.href };
}

/** The longest "ads" value a save may hold, as JSON (a field's length in the app: FIELD_MAX). A full setting is about 6,000. */
export const ADS_MAX = 20000;

/** What is wrong with a value of the key "ads" for one kind of website, by field ({} when nothing is): checkAds' own reasons, each
 * under "ads.<where>" ("ads.units.postTop.phone", "ads.pool.3"; "ads" for the value as a whole), then the pages that website lacks. */
export function adsFields(value, siteKind) {
  let length = 0;
  try {
    length = JSON.stringify(value ?? null).length;
  } catch {
    length = Infinity;
  }
  if (length > ADS_MAX) return { ads: 'the ads setting can have at most 20,000 characters' };
  const r = checkAds(value);
  const fields = {};
  for (const [where, reason] of Object.entries(r.ok ? checkForSite(value, siteKind) : r.errors)) fields[where === 'ads' ? 'ads' : `ads.${where}`] = reason;
  return fields;
}

// The current values of a group, read from a parsed site.config.json (what GET shows and what `rev` fingerprints).
export function readGroup(group, config) {
  const out = {};
  for (const k of GROUPS[group].keys) if (Object.hasOwn(config, k)) out[k] = config[k];
  return out;
}

// Checks what the person sent for one group against the current config. ctx: { posts: Set of live post slugs,
// categories: Set of category slugs }. Returns { values, fields }: values = the new value of each key of the group (objects
// are the current object with the checked keys replaced, so keys the form does not know stay), fields = messages by field.
export function checkGroup(group, input, config, ctx = {}) {
  const fields = {};
  const values = {};
  if (!isPlain(input)) return { values, fields: { form: 'The form could not be read.' } };

  if (group === 'details') {
    for (const [k, [label, min, max]] of Object.entries(DETAILS)) {
      if (!Object.hasOwn(config, k)) continue;
      const t = plainText(input[k] ?? '', label, min, max, fields, k);
      if (t !== null) values[k] = t;
    }
  } else if (group === 'contact') {
    const social = isPlain(input.social) ? input.social : {};
    const nextSocial = { ...(isPlain(config.social) ? config.social : {}) };
    for (const [k, hosts] of Object.entries(SOCIAL_HOSTS)) {
      if (!Object.hasOwn(social, k)) continue;
      if (typeof social[k] !== 'string') { fields[`social.${k}`] = 'Link must be text.'; continue; }
      const r = link(social[k], hosts);
      if (r.bad) fields[`social.${k}`] = r.bad;
      else nextSocial[k] = r.href;
    }
    values.social = nextSocial;
    const contact = isPlain(input.contact) ? input.contact : {};
    const nextContact = { ...(isPlain(config.contact) ? config.contact : {}) };
    for (const k of CONTACT_KEYS) {
      if (!Object.hasOwn(contact, k)) continue;
      const v = typeof contact[k] === 'string' ? contact[k].trim() : '';
      if (!EMAIL.test(v) || chars(v) > 120 || HIDDEN.test(v)) fields[`contact.${k}`] = `${CONTACT_LABEL[k]} looks incorrect.`;
      else nextContact[k] = v;
    }
    values.contact = nextContact;
  } else if (group === 'home') {
    const n = input.homeRecentCount;
    if (!Number.isInteger(n) || n < 3 || n > 12) fields.homeRecentCount = 'Recent posts must be a whole number from 3 to 12.';
    else values.homeRecentCount = n;
    const list = input.homePaths;
    if (!Array.isArray(list) || list.length < 1 || list.length > 6) {
      fields.homePaths = 'Add 1 to 6 reading paths.';
    } else {
      const out = [];
      list.forEach((p, i) => {
        const at = (k) => `homePaths.${i}.${k}`;
        if (!isPlain(p)) { fields[`homePaths.${i}`] = 'This path could not be read.'; return; }
        const title = plainText(p.title ?? '', 'Title', 2, 60, fields, at('title'));
        const kicker = plainText(p.kicker ?? '', 'Small heading', 0, 40, fields, at('kicker'));
        const sub = plainText(p.sub ?? '', 'Line under the title', 0, 160, fields, at('sub'));
        const category = typeof p.category === 'string' ? p.category : '';
        if (ctx.categories && !ctx.categories.has(category)) fields[at('category')] = 'Choose a category.';
        const posts = Array.isArray(p.posts) ? p.posts : [];
        if (posts.length < 2 || posts.length > 4) fields[at('posts')] = 'Choose 2 to 4 articles.';
        else if (new Set(posts).size !== posts.length) fields[at('posts')] = 'An article is chosen twice.';
        else if (posts.some((s) => typeof s !== 'string' || !SLUG.test(s) || (ctx.posts && !ctx.posts.has(s)))) fields[at('posts')] = 'One of the articles is not on the site.';
        if (title !== null && kicker !== null && sub !== null) {
          const base = Array.isArray(config.homePaths) && isPlain(config.homePaths[i]) ? config.homePaths[i] : {};
          out.push({ ...base, title, kicker, sub, category, posts: posts.slice() });
        }
      });
      if (!Object.keys(fields).some((k) => k.startsWith('homePaths'))) values.homePaths = out;
    }
  } else if (group === 'construction') {
    const m = isPlain(input.maintenance) ? input.maintenance : {};
    const next = { ...(isPlain(config.maintenance) ? config.maintenance : {}) };
    if (typeof m.enabled !== 'boolean') fields['maintenance.enabled'] = 'Choose on or off.';
    else next.enabled = m.enabled;
    if (m.scope !== 'site' && m.scope !== 'pages') fields['maintenance.scope'] = 'Choose the whole website or some pages.';
    else next.scope = m.scope;
    const pages = Array.isArray(m.pages) ? m.pages : null;
    if (!pages || pages.length > MAINTENANCE_MAX_PAGES) fields['maintenance.pages'] = `Choose at most ${MAINTENANCE_MAX_PAGES} pages.`;
    else if (new Set(pages).size !== pages.length) fields['maintenance.pages'] = 'A page is chosen twice.';
    else {
      const bad = pages.find((p) => {
        if (typeof p !== 'string' || p.length > 120) return true;
        if (MAINTENANCE_FIXED.includes(p)) return false;
        const post = /^post:([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(p);
        if (post) return Boolean(ctx.posts) && !ctx.posts.has(post[1]);
        const cat = /^\/category\/([a-z0-9]+(?:-[a-z0-9]+)*)\/\*$/.exec(p);
        return !(cat && (!ctx.categories || ctx.categories.has(cat[1])));
      });
      if (bad !== undefined) fields['maintenance.pages'] = 'One of the chosen pages is not on the site.';
      else if (m.enabled === true && m.scope === 'pages' && pages.length === 0) fields['maintenance.pages'] = 'Choose at least one page, or cover the whole website.';
      else next.pages = pages.slice();
    }
    const title = plainText(m.title ?? '', 'Heading', 4, 70, fields, 'maintenance.title');
    const message = plainText(m.message ?? '', 'Message', 10, 240, fields, 'maintenance.message');
    const eta = plainText(m.eta ?? '', 'Back-by line', 0, 80, fields, 'maintenance.eta');
    if (title !== null) next.title = title;
    if (message !== null) next.message = message;
    if (eta !== null) next.eta = eta;
    values.maintenance = next;
  } else if (group === 'switches') {
    if (input.newsletterAction !== 'api' && input.newsletterAction !== '') fields.newsletterAction = 'Choose on or off.';
    else values.newsletterAction = input.newsletterAction;
    const s = isPlain(input.stats) ? input.stats : {};
    const next = { ...(isPlain(config.stats) ? config.stats : {}) };
    if (typeof s.enabled !== 'boolean') fields['stats.enabled'] = 'Choose on or off.';
    else if (s.enabled && !config.commentsApi && !(isPlain(config.stats) && config.stats.enabled === true)) fields['stats.enabled'] = 'The visit counter needs the comments server address first.';
    else next.enabled = s.enabled;
    if (s.consent !== 'none' && s.consent !== 'accept') fields['stats.consent'] = 'Choose who is counted.';
    else next.consent = s.consent;
    if (!Number.isInteger(s.budget) || s.budget < 1000 || s.budget > 100000) fields['stats.budget'] = 'Daily share must be a whole number from 1,000 to 100,000.';
    else next.budget = s.budget;
    values.stats = next;
  } else if (group === 'ads') {
    // the whole value or nothing: it is exactly the fields checkAds knows, so nothing of the stored value is merged in
    Object.assign(fields, adsFields(input.ads, 'mayobe'));
    if (!Object.keys(fields).length) values.ads = input.ads;
  }
  return { values, fields };
}

// The guard's check of the value a commit would write for one allowed key (shape only; the routes run checkGroup first).
export function settingShapeOk(key, v) {
  if (key in DETAILS) return typeof v === 'string' && v.length <= 600 && !/[<>]/.test(v);
  if (key === 'social') return isPlain(v) && Object.entries(v).every(([k, x]) => typeof x === 'string' && (x === '' || (k in SOCIAL_HOSTS && x.startsWith('https://'))));
  if (key === 'contact') return isPlain(v) && Object.values(v).every((x) => typeof x === 'string' && chars(x) <= 200);
  if (key === 'homeRecentCount') return Number.isInteger(v) && v >= 3 && v <= 12;
  if (key === 'homePaths') return Array.isArray(v) && v.length >= 1 && v.length <= 6 && v.every((p) => isPlain(p) && Array.isArray(p.posts) && p.posts.length >= 2 && p.posts.length <= 4);
  if (key === 'maintenance') {
    return isPlain(v) && typeof v.enabled === 'boolean' && (v.scope === 'site' || v.scope === 'pages') && Array.isArray(v.pages) && v.pages.length <= MAINTENANCE_MAX_PAGES
      && v.pages.every((p) => typeof p === 'string' && p.length <= 120) && ['title', 'message', 'eta'].every((k) => typeof v[k] === 'string' && v[k].length <= 300 && !/[<>]/.test(v[k]));
  }
  if (key === 'pageHeroes') return isPlain(v) && Object.values(v).every((x) => typeof x === 'string' && /^assets\/img\/(?:heroes|pages)\/[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/.test(x));
  if (key === 'newsletterAction') return v === 'api' || v === '';
  if (key === 'ads') return Object.keys(adsFields(v, 'mayobe')).length === 0;
  if (key === 'stats') return isPlain(v) && typeof v.enabled === 'boolean' && (v.consent === 'none' || v.consent === 'accept') && Number.isInteger(v.budget) && v.budget >= 1000 && v.budget <= 100000;
  return false;
}
