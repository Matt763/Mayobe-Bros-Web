// Phase E of docs/superpowers/specs/2026-12-15-site-sync-design.md: the texts of the site's own pages (content/pages/*.html).
// Pure (no Worker imports), so guards.js (the last line of defence before a commit), pages.js (the routes) and a test that
// compares it with the app's copy (admin-app/src/shared/pages.ts) read the same rules.
//
// ONE closed registry says what every file in content/pages/ is and who may change it:
//   legal   owner only, a reason of 10+ characters, the app shows the diff first
//   company owner and admin
//   status  not editable here: pages that email links open and whose text the scripts rewrite (the reason is shown)
// A file with no entry here is not editable (the guard refuses it), and scripts/tests/cms-pages.test.mjs fails when a file
// appears in content/pages/ without an entry.
//
// Only the BODY of a page may change. The front matter block stays byte for byte as it is. A body may not remove or add a
// {{...}} token or block (the build turns them into the contact form, the sign-up form, the e-mail addresses and the parts
// that exist only while the newsletter or the counter is on), may not hold anything that runs code, submits data or loads
// media from elsewhere, and keeps every explicit id="" other pages link to.

export const PAGE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const BODY_MAX_BYTES = 200 * 1024;
export const REASON_MIN = 10;
export const PICTURE_DIR = 'assets/img/pages';

const STATUS_WHY = 'The page changes itself from the link in an email, and its text is written by a script. It is changed in the code, not here.';

export const PAGES = Object.freeze({
  'privacy-policy': { tier: 'legal' },
  'cookie-policy': { tier: 'legal' },
  'terms-of-service': { tier: 'legal' },
  'comment-policy': { tier: 'legal' },
  'ai-use-terms': { tier: 'legal' },
  'editorial-policy': { tier: 'legal' },
  'fact-checking-policy': { tier: 'legal' },
  'cache-policy': { tier: 'legal' },
  about: { tier: 'company' },
  contact: { tier: 'company' },
  advertise: { tier: 'company' },
  manage: { tier: 'status', why: STATUS_WHY },
  newsletter: { tier: 'status', why: STATUS_WHY },
});
export const PAGE_SLUGS = Object.freeze(Object.keys(PAGES));
export const TIER_ROLES = Object.freeze({ legal: ['owner'], company: ['owner', 'admin'], status: [] });
export const LEGAL_WHY = 'Policy pages are changed only by the owner.';

export const pageTier = (slug) => (typeof slug === 'string' && Object.hasOwn(PAGES, slug) ? PAGES[slug].tier : null);
/** The editable set: every slug whose tier has at least one role. */
export const editableSlug = (slug) => {
  const t = pageTier(slug);
  return t !== null && TIER_ROLES[t].length > 0;
};
export const mayEditPage = (slug, role) => {
  const t = pageTier(slug);
  return t !== null && TIER_ROLES[t].includes(role);
};
export const pagePath = (slug) => `content/pages/${slug}.html`;
export const pageSlugOfPath = (path) => {
  const m = /^content\/pages\/([a-z0-9]+(?:-[a-z0-9]+)*)\.html$/.exec(String(path));
  return m ? m[1] : null;
};

// ---------- the file: front matter block + body ----------

/** { head, body }: head is the whole front matter block as written (opening line to the closing line and its line end), body
 *  is everything after it. null when the text has no front matter block. */
export function splitPage(text) {
  if (typeof text !== 'string') return null;
  const m = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return null;
  return { head: m[0], body: text.slice(m[0].length) };
}

// ---------- the body ----------

// Tags a page body may use. Anything else (script, iframe, object, embed, form, input, button, style, svg, math, link, meta,
// base, video, audio, ...) is refused by name: a page never needs them, and the contact and sign-up forms and the counter
// switch come in through tokens.
const TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'strong', 'em', 'b', 'i', 'u', 's', 'small', 'sup', 'sub', 'mark',
  'code', 'kbd', 'pre', 'blockquote', 'br', 'hr', 'div', 'span', 'section', 'aside', 'article', 'header', 'footer', 'nav',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'dl', 'dt', 'dd', 'details', 'summary', 'figure', 'figcaption', 'img', 'abbr', 'time',
]);
// Never allowed, whatever the page: elements whose content a browser reads as raw text or RCDATA (noscript, textarea, title, style,
// script, xmp, iframe, noembed, noframes, plaintext). An attribute value that holds "</noscript>" and similar closes such an element
// early, so what looks like harmless text becomes markup (mutation XSS). They are simply not in TAGS above.
// The one exception is a plain note that is ALREADY on a live page, byte for byte (the Privacy Policy's "Without JavaScript nothing is
// counted."): see keepOldNotes().
const ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'class', 'id', 'lang', 'width', 'height', 'loading', 'decoding', 'colspan', 'rowspan', 'scope',
  'open', 'datetime', 'role', 'target', 'rel', 'start', 'reversed', 'type', 'cite', 'hreflang',
]);
const URL_ATTRS = new Set(['href', 'src', 'cite']);
const SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

/** Why an address in href, src or cite is not allowed, or '' when it is.
 *  Character references are NOT decoded here: a browser reads them by rules (leading zeros, no semicolon, a long named table) that a
 *  hand-written decoder cannot match, so "&#00000106;avascript:" once slipped through as text. The only reference allowed inside an
 *  address is a plain &amp; (written for a "&" in a query); every other "&" is refused, so there is nothing left to hide a scheme in.
 *  Spaces, control characters and capitals are seen through, so "JaVa script:" is read as javascript:. */
export function urlProblem(value) {
  const raw = String(value);
  if (/&(?!amp;)/.test(raw)) return 'An address may not hold "&" except as &amp;. Write the character itself, or &amp; for an ampersand.';
  const v = raw.replace(/&amp;/g, '&').replace(/[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\s]/gu, '').toLowerCase();
  const m = /^([a-z][a-z0-9+.-]*):/.exec(v);
  if (m) return SCHEMES.has(m[1]) ? '' : `An address may start only with https, http, mailto or tel, not "${m[1]}:".`;
  if (v.startsWith('//')) return 'An address may not start with two slashes.';
  return '';
}

const TOKEN = /\{\{[^{}\n]{1,60}\}\}/g;
const TOKEN_OK = /^\{\{(?:[#^/][a-z][a-z-]*|[a-z][a-z-]*(?::[a-z]{1,20}|:[a-z-]{1,40})?)\}\}$/;

/** The {{...}} tokens of a text, in order, and what is left over of "{{" or "}}" once they are taken out. */
export function tokensOf(text) {
  const tokens = text.match(TOKEN) ?? [];
  const rest = text.replace(TOKEN, '');
  return { tokens, stray: /\{\{|\}\}/.test(rest) };
}

// A block is {{#name}} (or {{^name}}) ... {{/name}}. Returns '' when every opener is closed by its own closer in order, else
// a sentence naming the first one that is not.
function blockProblem(tokens) {
  const stack = [];
  for (const t of tokens) {
    const m = /^\{\{([#^/])([a-z][a-z-]*)\}\}$/.exec(t);
    if (!m) continue;
    if (m[1] === '/') {
      const top = stack.pop();
      if (top !== m[2]) return `${t} has no matching opening token.`;
    } else stack.push(m[2]);
  }
  return stack.length ? `{{#${stack[stack.length - 1]}}} (or {{^${stack[stack.length - 1]}}}) is never closed.` : '';
}

const count = (list) => {
  const m = new Map();
  for (const t of list) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
};

// One scan of the body as a browser would read it. Returns { problems: [{rule, message}], ids: [..] }.
function scanHtml(text) {
  const problems = [];
  const ids = [];
  let i = 0;
  const n = text.length;
  const add = (rule, message) => {
    if (problems.length < 20) problems.push({ rule, message });
  };
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt + 1;
    const c = text[i];
    if (c === '/') {
      const m = /^\/([A-Za-z][A-Za-z0-9-]*)[ \t\r\n]*>/.exec(text.slice(i, i + 80));
      if (!m) { add('lt', 'A "<" does not start a tag. Write "&lt;" to show the character.'); continue; }
      if (!TAGS.has(m[1].toLowerCase())) add('tag', `The tag <${m[1].toLowerCase()}> is not allowed on a page.`);
      i += m[0].length;
      continue;
    }
    if (!c || !/[A-Za-z]/.test(c)) { add('lt', 'A "<" does not start a tag. Write "&lt;" to show the character.'); continue; }
    const nm = /^[A-Za-z][A-Za-z0-9-]*/.exec(text.slice(i, i + 40));
    const name = nm[0].toLowerCase();
    if (!TAGS.has(name)) add('tag', `The tag <${name}> is not allowed on a page.`);
    i += nm[0].length;
    let closed = false;
    while (i < n) {
      while (i < n && /[\s/]/.test(text[i])) i++;
      if (text[i] === '>') { i++; closed = true; break; }
      const an = /^[^\s=>/"'<]+/.exec(text.slice(i, i + 80));
      if (!an) { add('lt', `The tag <${name}> is not well formed.`); i++; break; }
      const attr = an[0].toLowerCase();
      i += an[0].length;
      let value = '';
      let j = i;
      while (j < n && /[ \t\r\n]/.test(text[j])) j++;
      if (text[j] === '=') {
        j++;
        while (j < n && /[ \t\r\n]/.test(text[j])) j++;
        const q = text[j];
        if (q === '"' || q === "'") {
          const end = text.indexOf(q, j + 1);
          if (end < 0) { add('lt', `The tag <${name}> is not closed.`); i = n; break; }
          value = text.slice(j + 1, end);
          i = end + 1;
        } else {
          const um = /^[^\s"'=<>`]+/.exec(text.slice(j, j + 400));
          value = um ? um[0] : '';
          i = j + value.length;
        }
      }
      if (/[<>]/.test(value)) add('attr', `The attribute ${attr} on <${name}> holds a "<" or ">". Write &lt; or &gt; instead.`);
      if (attr.startsWith('on')) add('attr', `The attribute ${attr} runs code and is not allowed.`);
      else if (!ATTRS.has(attr) && !/^aria-[a-z-]{1,30}$/.test(attr)) add('attr', `The attribute ${attr} is not allowed on a page.`);
      else {
        if (URL_ATTRS.has(attr)) {
          const why = urlProblem(value);
          if (why) add('url', why);
        }
        if (attr === 'id') ids.push(value);
      }
    }
    if (!closed && !problems.some((p) => p.rule === 'lt')) add('lt', `The tag <${name}> is not closed.`);
  }
  return { problems, ids };
}

// A <noscript><p>plain text</p></noscript> note that the live body already holds is left as it is; the same note may stay (the same
// number of times), anything else with noscript is refused like any tag not in TAGS.
const NOTE = /<noscript><p>[^<>&]*<\/p><\/noscript>/g;
function keepOldNotes(before, after) {
  const old = count(String(before).match(NOTE) ?? []);
  return after.replace(NOTE, (m) => {
    const k = old.get(m) ?? 0;
    if (!k) return m;
    old.set(m, k - 1);
    return '';
  });
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u;
const byteLength = (s) => new TextEncoder().encode(s).byteLength;

/** Checks a new page body against the live one. Pure. Returns { ok, errors: [{ rule, message }] }.
 *  rule: empty | size | hidden | token | tokens | tag | attr | url | lt | id */
export function checkPageBody(before, after) {
  const errors = [];
  const add = (rule, message) => errors.push({ rule, message });
  if (typeof after !== 'string' || after.trim() === '') return { ok: false, errors: [{ rule: 'empty', message: 'The page text is empty.' }] };
  if (byteLength(after) > BODY_MAX_BYTES) add('size', 'The page text is longer than 200 KB.');
  const hidden = after.replace(/[\n\r\t]/g, '');
  if (HIDDEN.test(hidden)) add('hidden', 'The text holds a hidden or direction-changing character. Retype the line.');

  const a = tokensOf(typeof before === 'string' ? before : '');
  const b = tokensOf(after);
  if (b.stray) add('token', 'A "{{" or "}}" is not part of a whole {{token}}.');
  for (const t of new Set(b.tokens)) if (!TOKEN_OK.test(t)) add('token', `${t} is not a token the site knows.`);
  const was = count(a.tokens);
  const now = count(b.tokens);
  for (const [t, k] of was) {
    const k2 = now.get(t) ?? 0;
    if (k2 < k) add('tokens', k2 === 0 ? `The token ${t} was removed. Put it back where it was.` : `The token ${t} appears ${k2} time(s); it must appear ${k}.`);
  }
  for (const [t, k] of now) {
    const k0 = was.get(t) ?? 0;
    if (k > k0) add('tokens', `The token ${t} was added. Tokens cannot be added here.`);
  }
  const blocks = blockProblem(b.tokens);
  if (blocks && !errors.some((e) => e.rule === 'tokens')) add('tokens', blocks);

  const scan = scanHtml(keepOldNotes(before, after));
  for (const p of scan.problems) errors.push(p);

  const oldIds = scanHtml(keepOldNotes(before, typeof before === 'string' ? before : '')).ids;
  const newIds = new Set(scan.ids);
  for (const id of oldIds) if (!newIds.has(id)) add('id', `The id "${id}" was removed. Links to #${id} would stop working.`);
  if (newIds.size !== scan.ids.length) add('id', 'Two elements have the same id.');
  for (const id of scan.ids) if (!/^[A-Za-z][A-Za-z0-9_:.-]{0,60}$/.test(id)) add('id', `The id "${id}" is not valid.`);

  // one line per rule and message, at most 12
  const seen = new Set();
  const out = errors.filter((e) => (seen.has(e.message) ? false : seen.add(e.message))).slice(0, 12);
  return { ok: out.length === 0, errors: out };
}

/** The page pictures a body refers to: file names under assets/img/pages/ (src or href, with or without a leading slash). */
export function pagePicturesIn(body) {
  const names = new Set();
  for (const m of String(body).matchAll(/(?:src|href)\s*=\s*["']?(?:\{\{base\}\})?\/?assets\/img\/pages\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)/gi)) names.add(m[1].toLowerCase());
  return [...names];
}
