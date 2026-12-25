// The body of an article of the "wildlife" kind of website: an HTML fragment (content/posts/<slug>.html). The site's build puts
// it on the page as it is, so the CMS only takes what the site's articles are made of: an allow-list of tags, attributes and
// classes (the site's own list, src/lib/sanitize.mjs there, plus what its articles use), and one block for a video of the
// website's own (its src/lib/post-video.mjs). A body is CHECKED and refused with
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

// ---------- a video of the website's own ----------
// The ONE shape an article may hold, the same the website's build takes (its src/lib/post-video.mjs) and nothing wider:
//
//   <figure class="wu-video"><video src="/media/FOLDER/NAME.mp4" poster="/media/FOLDER/NAME.webp" controls playsinline preload="none">
//   <track kind="captions" src="/media/FOLDER/NAME.vtt" srclang="en" label="English" default>
//   </video><figcaption>Plain text, no tags.</figcaption></figure>
//
// src: required, a .mp4 or .webm under /media/ (lower-case letters, digits, "-", "_" and "/" only). poster: optional, a .webp,
// .jpg, .jpeg, .png or .avif under /media/. controls, playsinline, preload="none" | "metadata": optional. Up to four tracks, each
// with kind "captions" or "subtitles", a .vtt under /media/, srclang, a label of 1 to 40 characters, and "default" on one at
// most. The caption is text only, at most 300 characters. No other attribute (so no autoplay, no handler, no style), no
// <source>, no text or element inside the video. The website's build also wants each file to be in static/media/; that is
// not looked up here.
// A block of exactly this shape is taken out before the tags are read (a plain figure stands in for it, so where it stands is
// checked like any figure); `video` and `track` are in no list below, so every other use of them is refused by name.
const WS = '[ \\t\\n\\r\\f]';
const MEDIA = '\\/media\\/[a-z0-9][a-z0-9_-]*(?:\\/[a-z0-9][a-z0-9_-]*){0,5}';
const VIDEO_SRC = new RegExp(`^${MEDIA}\\.(?:mp4|webm)$`);
const POSTER_SRC = new RegExp(`^${MEDIA}\\.(?:webp|jpe?g|png|avif)$`);
const TRACK_SRC = new RegExp(`^${MEDIA}\\.vtt$`);
const MAX_TRACKS = 4;
const CAPTION_MAX = 300;
const PLAIN_ATTRS = `((?:${WS}+[a-z]+(?:="[^"<>]*")?)*)${WS}*`;
const VIDEO_FIGURE = new RegExp(`<figure class="wu-video">${WS}*<video${PLAIN_ATTRS}>([^]*?)</video>${WS}*(?:<figcaption>([^<>]*)</figcaption>${WS}*)?</figure>`, 'g');
const TRACK = new RegExp(`<track${PLAIN_ATTRS}>`, 'g');
const ANY_VIDEO = /<\/?(?:video|audio|source|track)\b|<figure\b[^>]*\bwu-video\b/i;
const VIDEO_REASON = 'A video is written as the editor writes it: one figure with a video file of this website from /media/ and, if wanted, caption files and a line of plain text under it.';
const STAND_IN = '<figure class="inline-figure"></figure>';

/** The attributes of a video or a track as a Map (a name without a value: true), or null when a name comes twice. */
function plainAttrs(text) {
  const out = new Map();
  const re = new RegExp(`${WS}+([a-z]+)(?:="([^"<>]*)")?`, 'g');
  let m;
  while ((m = re.exec(text))) {
    if (out.has(m[1])) return null;
    out.set(m[1], m[2] === undefined ? true : m[2]);
  }
  return out;
}
const only = (map, names) => [...map.keys()].every((k) => names.includes(k));
const flag = (map, k) => !map.has(k) || map.get(k) === true || map.get(k) === '';

function videoOk(videoAttrs, inner, caption) {
  const a = plainAttrs(videoAttrs);
  if (!a || !only(a, ['src', 'poster', 'controls', 'playsinline', 'preload'])) return false;
  const src = a.get('src');
  if (typeof src !== 'string' || !VIDEO_SRC.test(src)) return false;
  if (!flag(a, 'controls') || !flag(a, 'playsinline')) return false;
  if (a.has('preload') && a.get('preload') !== 'none' && a.get('preload') !== 'metadata') return false;
  if (a.has('poster') && (typeof a.get('poster') !== 'string' || !POSTER_SRC.test(a.get('poster')))) return false;
  let tracks = 0;
  let defaults = 0;
  let rest = inner;
  for (const m of inner.matchAll(TRACK)) {
    const t = plainAttrs(m[1]);
    if (!t || !only(t, ['kind', 'src', 'srclang', 'label', 'default'])) return false;
    if (t.get('kind') !== 'captions' && t.get('kind') !== 'subtitles') return false;
    if (typeof t.get('src') !== 'string' || !TRACK_SRC.test(t.get('src'))) return false;
    if (typeof t.get('srclang') !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(t.get('srclang'))) return false;
    if (typeof t.get('label') !== 'string' || !/^[^"<>&]{1,40}$/.test(t.get('label'))) return false;
    if (t.has('default')) {
      if (!flag(t, 'default')) return false;
      defaults += 1;
    }
    tracks += 1;
    rest = rest.replace(m[0], '');
  }
  // inside the video: the tracks and HTML's own white space, nothing else
  if (!new RegExp(`^${WS}*$`).test(rest) || tracks > MAX_TRACKS || defaults > 1) return false;
  const text = (caption ?? '').trim();
  return !/[<>"]/.test(text) && text.length <= CAPTION_MAX;
}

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
  // each video block of exactly the allowed shape gives way to a plain figure; whatever else looks like media is refused
  html = html.replace(VIDEO_FIGURE, (all, attrs, inner, caption) => (videoOk(attrs, inner, caption) ? STAND_IN : all));
  if (ANY_VIDEO.test(html)) say(VIDEO_REASON);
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
