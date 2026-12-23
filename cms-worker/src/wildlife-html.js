// The body of an article of the "wildlife" kind of website: an HTML fragment (content/posts/<slug>.html). The site's build puts
// it on the page as it is, so the CMS only takes what the site's articles are made of: an allow-list of tags, attributes and
// classes (the site's own list, src/lib/sanitize.mjs there, plus what its articles use). A body is CHECKED and refused with
// reasons, never rewritten: what is published is what the person saw. Pure: no imports, no request.
// A reason never repeats the markup it is about (only a tag or attribute name, which is letters, digits and hyphens).

export const BODY_MAX = 200 * 1024; // UTF-8 bytes
const MAX_REASONS = 8;

const VOID = new Set(['br', 'hr', 'img', 'col']);
const TAGS = new Set([
  'p', 'em', 'i', 'strong', 'b', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'a', 'blockquote', 'cite',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col', 'caption', 'sup', 'sub',
  'br', 'hr', 'img', 'figure', 'figcaption', 'small', 'mark', 'abbr', 'span', 'dl', 'dt', 'dd', 'div',
]);
const CLASSES = {
  blockquote: new Set(['wu-funfact', 'wu-inspiration', 'wu-story']),
  table: new Set(['wu-comparison', 'wu-table']),
  div: new Set(['table-wrap']),
  figure: new Set(['inline-figure']),
};
const ATTRS = {
  a: ['href', 'title', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'loading', 'decoding'],
  th: ['colspan', 'rowspan', 'scope'],
  td: ['colspan', 'rowspan'],
  abbr: ['title'],
  col: ['span'],
};
const NUMBER = /^[1-9][0-9]{0,4}$/;
const VALUES = {
  width: NUMBER, height: NUMBER, colspan: /^[1-9][0-9]?$/, rowspan: /^[1-9][0-9]?$/, span: /^[1-9][0-9]?$/,
  loading: /^(?:lazy|eager)$/, decoding: /^(?:async|auto|sync)$/, scope: /^(?:col|row|colgroup|rowgroup)$/,
};
/** A picture inside an article is a file the site holds itself (its licence and credit are checked there). */
const PICTURE_RE = /^\/media\/inline\/[a-z0-9]+(?:[._-][a-z0-9]+)*\.(?:webp|jpg|jpeg|png|avif)$/;
// control characters (but tab and new line), zero-width and direction marks, the byte-order mark
const HIDDEN_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/;
// a comment, a tag (its attributes may hold quoted text), or a lone "<"
const TOKEN_RE = /<!--|<(\/?)([A-Za-z][A-Za-z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|</g;
// HTML's own white space only (a no-break space is not one: a browser would read it as part of the tag's name)
const ATTR_RE = /[ \t\n\r\f]+([a-z][a-z0-9-]*)="([^"]*)"/y;
// An item belongs directly in its list. A browser closes an open item when the next one starts, together with whatever is still
// open inside it; the end tag left over would then close a part of the PAGE around the article.
const ITEM_OF = { li: ['ul', 'ol'], dt: ['dl'], dd: ['dl'] };

function linkOk(v) {
  // "&" only as &amp; : any other entity is decoded by the browser AFTER this check (&commat; would add a user name)
  if (v.length > 500 || /\s/.test(v) || !v.startsWith('https://') || /&(?!amp;)/.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname !== '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The attributes of one tag as [name, value] pairs, or null when they are not all written as name="value". */
function attrsOf(src) {
  const text = src.replace(/[ \t\n\r\f]*\/?[ \t\n\r\f]*$/, '');
  const out = [];
  ATTR_RE.lastIndex = 0;
  let at = 0;
  while (at < text.length) {
    ATTR_RE.lastIndex = at;
    const m = ATTR_RE.exec(text);
    if (!m) return null;
    out.push([m[1], m[2]]);
    at = ATTR_RE.lastIndex;
  }
  return out;
}

/** The reasons this body cannot be published ([] when it can). At most 8, each one line without markup. */
export function checkHtml(html) {
  if (typeof html !== 'string') return ['The article is not text.'];
  if (new TextEncoder().encode(html).length > BODY_MAX) return ['The article is too long.'];
  const reasons = [];
  const say = (r) => {
    if (reasons.length < MAX_REASONS && !reasons.includes(r)) reasons.push(r);
  };
  if (HIDDEN_RE.test(html)) say('The article has hidden characters.');
  const stack = [];
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(html))) {
    if (m[0] === '<!--') {
      say('Comments are not allowed in an article.');
      continue;
    }
    if (m[0] === '<') {
      say('Write a "less than" sign in the text as &lt;');
      continue;
    }
    const closing = m[1] === '/';
    const name = m[2];
    if (name !== name.toLowerCase()) {
      say('Tags are written in lower case.');
      continue;
    }
    if (!TAGS.has(name)) {
      say(`"${name}" is not used in articles of this website.`);
      continue;
    }
    if (closing) {
      if (VOID.has(name) || m[3].trim() !== '') say(`"${name}" is closed in a way that is not valid.`);
      else if (stack[stack.length - 1] !== name) {
        say(stack.length ? `"${name}" is closed where "${stack[stack.length - 1]}" is still open.` : `"${name}" is closed but was never opened.`);
        const at = stack.lastIndexOf(name);
        if (at >= 0) stack.length = at; // go on from there, so one slip gives one reason
      } else stack.pop();
      continue;
    }
    if (ITEM_OF[name] && !ITEM_OF[name].includes(stack[stack.length - 1])) say(`"${name}" must be directly inside its list.`);
    const attrs = attrsOf(m[3]);
    if (attrs === null) {
      say(`"${name}" has an attribute that is not written as name="value" (a quotation mark inside a value is written &quot;).`);
    } else {
      const seen = new Map();
      for (const [k, v] of attrs) {
        if (seen.has(k)) say(`"${name}" has "${k}" twice.`);
        seen.set(k, v);
        if (k === 'class') {
          if (!CLASSES[name]) say(`"${name}" cannot have "class".`);
          else if (!CLASSES[name].has(v)) say(`"${name}" cannot have that class.`);
        } else if (!(ATTRS[name] ?? []).includes(k)) say(`"${name}" cannot have "${k}".`);
        else if (VALUES[k] && !VALUES[k].test(v)) say(`"${k}" of "${name}" has a value that is not valid.`);
      }
      if (name === 'a') {
        if (!seen.has('href') || !linkOk(seen.get('href'))) say('A link must be a web address starting with https://');
        if (seen.has('target') && seen.get('target') !== '_blank') say('The target of a link can only be _blank.');
        if (seen.get('target') === '_blank' && !/(?:^|\s)noopener(?:\s|$)/.test(seen.get('rel') ?? '')) say('A link that opens a new tab needs rel="noopener".');
        if (seen.has('rel') && !/^(?:noopener|noreferrer|nofollow|sponsored|ugc)(?: (?:noopener|noreferrer|nofollow|sponsored|ugc))*$/.test(seen.get('rel'))) say('"rel" of a link has a value that is not valid.');
      }
      if (name === 'img') {
        if (!seen.has('src') || !PICTURE_RE.test(seen.get('src'))) say('A picture in an article must be a file in /media/inline/ of this website.');
        if (!seen.has('alt')) say('A picture needs alt text (the "alt" attribute).');
      }
    }
    if (!VOID.has(name)) stack.push(name);
  }
  if (stack.length) say(`"${stack[stack.length - 1]}" is not closed.`);
  return reasons;
}
