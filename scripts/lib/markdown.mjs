// A small, dependency-free Markdown -> HTML converter.
// Supports: headings, paragraphs, bold/italic/strike, links, images (with captions),
// ordered/unordered/nested lists, blockquotes, fenced code, tables, horizontal rules,
// hard line breaks and raw HTML (blocks and inline). Post authors are trusted, so raw HTML
// is passed through untouched.

export const escapeHtml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Escapes text but keeps entities such as &amp; &copy; &#8212; intact.
const escText = (s) => s.replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s) => escText(s).replace(/"/g, '&quot;');

export function slugify(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// A link or picture address from a post. javascript:, vbscript: and data: addresses (also when hidden with spaces, tabs, line breaks or control
// characters, which browsers ignore inside the scheme) become "#", so pasted or drafted text can never run script from a click.
const ENTITY = { colon: ':', tab: '\t', newline: '\n', nbsp: ' ', lpar: '(', rpar: ')', amp: '&', sol: '/', period: '.', num: '#', quest: '?', excl: '!', apos: "'", quot: '"' };
// A numeric reference may have any number of digits (&#00000106; is "j"), as in a browser.
const decodeEntities = (t) => t.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z]{2,8}));?/g, (m, d, h, n) => {
  if (n) return ENTITY[n.toLowerCase()] ?? m;
  const cp = d ? Number(d) : parseInt(h, 16);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
});
// Entities are decoded first (the browser decodes them inside href, so "javascript&colon;" is javascript:). A scheme that is not
// http, https, mailto or tel is refused; relative paths, "#" and "?" addresses are kept.
// The address as a browser reads it: entities decoded, then spaces, control and invisible characters removed.
const flattenUrl = (u) => {
  let flat = u;
  for (let i = 0; i < 3; i++) flat = decodeEntities(flat);
  return flat.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '');
};
const cleanUrl = (u) => {
  const url = u.startsWith('<') && u.endsWith('>') ? u.slice(1, -1) : u;
  return unsafeAddress(url) ? '#' : url;
};
const isExternal = (u) => /^https?:\/\//i.test(u);


// ---- raw HTML written by a post author -------------------------------------------------------------------------------------------------------
// Raw HTML is allowed (<b>, <br>, <kbd>, a picture, a div), but every raw tag is read the way a browser reads it and rebuilt without anything that runs or
// loads from a hidden place: event handlers (on...), style and srcdoc attributes, and web addresses that start with a script scheme (javascript:,
// vbscript:, data: and any scheme that is not http, https, mailto or tel; spaces, control characters, entities and capitals are seen through, the same
// rule as a Markdown link). A tag that needs none of this is returned exactly as written. Tags that can run code, submit data or load media from
// somewhere else (script, iframe, form controls, video...) become visible text. External pictures stay allowed, as they are in Markdown pictures: the
// page's Content-Security-Policy decides which hosts load. Use ::video and ::youtube for media.
const RAW_BLOCKED = new Set([
  'script', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'form', 'svg', 'math', 'style',
  'button', 'input', 'textarea', 'select', 'option', 'optgroup', 'video', 'audio', 'source', 'track', 'portal', 'frame', 'frameset', 'applet', 'dialog',
]);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'data', 'background', 'cite', 'longdesc', 'ping', 'manifest', 'codebase', 'lowsrc', 'dynsrc', 'profile', 'usemap', 'archive']);
const DROP_ATTRS = new Set(['style', 'srcdoc']);
const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';

// True when an address is not plain: it starts with a scheme other than http, https, mailto or tel (also when the scheme is hidden), or an entity
// we cannot read sits where the scheme would be.
function unsafeAddress(value) {
  const flat = flattenUrl(value);
  if (/&[#A-Za-z]/.test(flat.split(/[/?#]/, 1)[0])) return true;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(flat);
  return !!scheme && !/^(?:https?|mailto|tel)$/i.test(scheme[1]);
}

// One raw tag (from "<" to ">", no "<" or ">" inside) -> the tag to print, or null when it must be shown as text.
function cleanRawTag(tag) {
  const end = tag.length - 1;
  const closing = tag[1] === '/';
  let i = closing ? 2 : 1;
  const ns = i;
  while (i < end && !isWs(tag[i]) && tag[i] !== '/') i++;
  const name = tag.slice(ns, i);
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) return null;
  const lower = name.toLowerCase();
  if (RAW_BLOCKED.has(lower)) return null;
  if (closing) return /^<\/[A-Za-z][A-Za-z0-9-]*\s*>$/.test(tag) ? tag : `</${name}>`;
  const attrs = [];
  let changed = false;
  let selfClose = false;
  while (i < end) {
    const c = tag[i];
    if (isWs(c)) { i++; continue; }
    if (c === '/') { i++; if (i >= end) selfClose = true; continue; }
    const st = i;
    if (c === '=') i++;
    while (i < end && !isWs(tag[i]) && tag[i] !== '/' && tag[i] !== '=') i++;
    const an = tag.slice(st, i);
    while (i < end && isWs(tag[i])) i++;
    let value = null;
    if (tag[i] === '=') {
      i++;
      while (i < end && isWs(tag[i])) i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        const close = tag.indexOf(q, i + 1);
        if (close < 0 || close >= end) { value = tag.slice(i + 1, end); i = end; changed = true; } else { value = tag.slice(i + 1, close); i = close + 1; }
      } else {
        const vs = i;
        while (i < end && !isWs(tag[i])) i++;
        value = tag.slice(vs, i);
      }
    }
    const la = an.toLowerCase();
    if (!/^[A-Za-z_:][A-Za-z0-9_:.-]*$/.test(an) || la.startsWith('on') || DROP_ATTRS.has(la)) { changed = true; continue; }
    if (value !== null && URL_ATTRS.has(la) && unsafeAddress(value)) { value = '#'; changed = true; }
    if (value !== null && la === 'srcset' && value.split(',').some((cand) => unsafeAddress(cand.trim().split(/\s+/)[0] || ''))) { changed = true; continue; }
    attrs.push([an, value]);
  }
  if (!changed) return tag;
  const q = (v) => v.replace(/&(?!#?\w+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<${name}${attrs.map(([n, v]) => (v === null ? ` ${n}` : ` ${n}="${q(v)}"`)).join('')}${selfClose ? ' /' : ''}>`;
}

// Raw HTML as a block or any text kept verbatim: every tag is cleaned, a "<" that does not start a well-formed tag (or starts <!-- or <?) is shown as text.
// One pass, each character is looked at a bounded number of times.
function sanitiseRaw(text) {
  let out = '';
  let i = 0;
  for (;;) {
    const lt = text.indexOf('<', i);
    if (lt < 0) return out + text.slice(i);
    out += text.slice(i, lt);
    const c = text[lt + 1] || '';
    const startsTag = /[A-Za-z]/.test(c) || (c === '/' && /[A-Za-z]/.test(text[lt + 2] || ''));
    if (!startsTag) { out += c === '!' || c === '?' ? '&lt;' : '<'; i = lt + 1; continue; }
    let j = lt + 1;
    while (j < text.length && text[j] !== '>' && text[j] !== '<') j++;
    if (text[j] !== '>') { out += '&lt;'; i = lt + 1; continue; }
    const tag = text.slice(lt, j + 1);
    out += cleanRawTag(tag) ?? `&lt;${tag.slice(1)}`;
    i = j + 1;
  }
}

// ---- code spans ---------------------------------------------------------------------------------------------------------------------------------
// A run of N backticks opens a code span that ends at the next run of exactly N backticks (CommonMark); a run with no partner is plain text.
// Linear: the runs are found once and the partner of each is looked up from the right.
function codeSpans(src, put) {
  if (!src.includes('`')) return src;
  const starts = [];
  const lens = [];
  for (let i = 0; i < src.length;) {
    if (src.charCodeAt(i) !== 96) { i++; continue; }
    let j = i + 1;
    while (j < src.length && src.charCodeAt(j) === 96) j++;
    starts.push(i);
    lens.push(j - i);
    i = j;
  }
  const next = new Array(starts.length).fill(-1);
  const seen = new Map();
  for (let r = starts.length - 1; r >= 0; r--) {
    next[r] = seen.has(lens[r]) ? seen.get(lens[r]) : -1;
    seen.set(lens[r], r);
  }
  let out = '';
  let pos = 0;
  for (let r = 0; r < starts.length; r++) {
    const c = next[r];
    if (c < 0) continue;
    out += src.slice(pos, starts[r]) + put(src.slice(starts[r] + lens[r], starts[c]));
    pos = starts[c] + lens[c];
    r = c;
  }
  return out + src.slice(pos);
}

// ---- line patterns that used to be regular expressions that could take minutes on a long line --------------------------------------------------------
const trimHashes = (rest) => {
  let t = rest.trimEnd();
  let k = t.length;
  while (k > 0 && t[k - 1] === '#') k--;
  t = t.slice(0, k).trimEnd();
  return t;
};
const LINE_END = new RegExp(`[\\n\\r${String.fromCharCode(0x2028, 0x2029)}]`);
// "## Title ##" -> { level: 2, text: 'Title' } (what /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/ matched), or null.
function headingOf(line) {
  const m = /^\s{0,3}(#{1,6})\s+/.exec(line);
  if (!m) return null;
  const text = trimHashes(line.slice(m[0].length));
  return LINE_END.test(text) ? null : { level: m[1].length, text };
}
// "#### Title" -> the title (what /^\s{0,3}####\s+(.+?)\s*#*\s*$/ matched), or null.
function slideOf(line) {
  const m = /^\s{0,3}####\s+/.exec(line);
  if (!m) return null;
  const rest = line.slice(m[0].length);
  let text;
  if (rest === '') {
    // the spaces after #### may give one character back to the title
    text = m[0].length - m[0].trimEnd().length >= 2 ? m[0].slice(-1) : null;
    if (text === null || LINE_END.test(text)) return null;
    return text;
  }
  text = trimHashes(rest) || rest[0];
  return LINE_END.test(text) ? null : text;
}
// A table's second line: cells of dashes (with optional colons) between bars (what TABLE_SEP_RE matched).
function isTableSep(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  if (s === '') return false;
  return s.split('|').every((cell) => /^\s*:?-+:?\s*$/.test(cell));
}

// Block nesting (quotes inside quotes, lists inside lists) is shown as plain text from this depth on: no real post goes this deep, and a hostile one
// would otherwise overflow the stack.
const MAX_DEPTH = 32;
let depth = 0;

/* ---------------------------------------------------------------- inline */
export function inline(src) {
  src = src.replace(/\u0000/g, ''); // a placeholder below is ours alone
  const stash = [];
  const written = []; // what the writer typed for each piece
  const put = (html, typed) => { written.push(typed); return `\u0000${stash.push(html) - 1}\u0000`; };
  // A piece inside an address, a title or an alt text goes back to what was typed (and is then escaped by attr()): finished HTML in a quoted value
  // would end the quotes.
  const plain = (s) => {
    for (let i = 0; i < 6 && /\u0000\d+\u0000/.test(s); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_m, n) => written[Number(n)]);
    return s.replace(/\u0000/g, '');
  };

  // code spans
  src = codeSpans(src, (code) => put(`<code>${escapeHtml(code.trim())}</code>`, `\`${code}\``));
  // <https://autolinks>
  src = src.replace(/<(https?:\/\/[^>\s]+)>/g, (_m, u) => put(`<a href="${attr(u)}" rel="noopener">${escText(u)}</a>`, _m));
  // raw inline html tags are kept verbatim; one that held a code span or an <https://...> goes back to what was typed first, and is text when that has a "<" or ">"
  src = src.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/g, (m) => {
    const t = plain(m);
    return put((/[<>]/.test(t.slice(1, -1)) ? null : cleanRawTag(t)) ?? escText(t), t);
  });
  src = escText(src);

  // images
  src = src.replace(
    /!\[([^\]]{0,400})\]\(\s*(<[^>]+>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+"([^"]*)")?\s*\)/g,
    (_m, alt, url, title) =>
      put(`<img src="${attr(cleanUrl(plain(url)))}" alt="${attr(plain(alt))}"${title ? ` title="${attr(plain(title))}"` : ''} loading="lazy" decoding="async">`, _m),
  );
  // links
  src = src.replace(
    /\[((?:[^\[\]]|\[[^\]]{0,500}\])*)\]\(\s*(<[^>]+>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+"([^"]*)")?\s*\)/g,
    (_m, text, url, title) => {
      const href = cleanUrl(plain(url));
      const rel = isExternal(href) ? ' rel="noopener"' : '';
      return put(`<a href="${attr(href)}"${title ? ` title="${attr(plain(title))}"` : ''}${rel}>${emphasis(text)}</a>`, _m);
    },
  );
  // bare URLs
  src = src.replace(/(^|[\s(])(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g, (_m, pre, u) => `${pre}${put(`<a href="${attr(plain(u))}" rel="noopener">${u}</a>`, u)}`);

  src = emphasis(src);
  src = src.replace(/(?:(?<! ) {2,}|\\)\n/g, '<br>\n');

  // restore (placeholders may be nested)
  for (let i = 0; i < 6 && /\u0000\d+\u0000/.test(src); i++) {
    src = src.replace(/\u0000(\d+)\u0000/g, (_m, n) => stash[Number(n)]);
  }
  return src;
}

// A span may run for at most 600 characters: an unclosed * or _ would otherwise scan to the end of the paragraph from every start (quadratic).
function emphasis(s) {
  return s
    .replace(/\*\*\*([^\s*](?:[\s\S]{0,600}?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^\s*](?:[\s\S]{0,600}?[^\s*])?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])__([^\s_](?:[\s\S]{0,600}?[^\s_])?)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*([^\s*](?:[\s\S]{0,600}?[^\s*])?)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_([^\s_](?:[\s\S]{0,600}?[^\s_])?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~([\s\S]{1,600}?)~~/g, '<del>$1</del>');
}

/* ----------------------------------------------------------------- blocks */
// Only plain spaces indent a list, as indentOf() counts them: an item led by another kind of space once made renderList() stand still for ever.
const LIST_RE = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
const HTML_BLOCK_RE =
  /^\s{0,3}<\/?(div|figure|figcaption|table|thead|tbody|tfoot|tr|td|th|iframe|video|audio|source|section|aside|details|summary|ul|ol|li|p|h[1-6]|blockquote|pre|hr|img|picture|script|style|form|center|nav|header|footer|article|dl|dt|dd|button|svg)\b/i;
const VOID_TAGS = new Set(['hr', 'img', 'source', 'br']);

const isBlank = (l) => /^\s*$/.test(l);
const indentOf = (l) => l.match(/^ */)[0].length;

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

// Video lines:   ::video[Caption](assets/video/clip.mp4){poster=assets/posts/clip.webp captions=assets/video/clip.vtt}
//                ::youtube[Caption](https://youtu.be/VIDEOID){poster=assets/posts/clip.webp}
// Every video is played by Plyr (see js/site.js). YouTube is only contacted after the reader presses play.
const MEDIA_RE = /^\s{0,3}::(video|youtube)\[([^\]]*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?\s*$/;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', ogg: 'video/ogg', mov: 'video/quicktime' };
const absPath = (u) => (/^(https?:)?\/\//i.test(u) || u.startsWith('/') ? u : `/${u}`);

let videoCount = 0; // numbers the video figures of one document (id="video-1", ...): emails link to /post/.../#video-1

// PDF line:   ::pdf[Caption that says what is inside](assets/pdf/guide.pdf){title="Name of the PDF" pages=8 size="0.4 MB" poster=assets/posts/guide.webp}
// A card with a cover, a "Read in the page" link (js/pdf-embed.js opens it in the site's own reader, which can also download and print it) and a plain
// Download link that works without script. Only files under assets/pdf/ on this site are accepted: no other host, no other folder.
const PDF_RE = /^\s{0,3}::pdf\[([^\]]*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?\s*$/;
let pdfCount = 0;
function renderPdf(m) {
  const [, caption, src, optText = ''] = m;
  const opts = {};
  for (const mm of optText.matchAll(/([a-z]+)=("[^"]*"|\S+)/gi)) opts[mm[1].toLowerCase()] = mm[2].replace(/^"|"$/g, '');
  const file = src.replace(/^\//, '');
  if (!/^assets\/pdf\/[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/.test(file)) return `<p><em>[PDF link not understood: ${escapeHtml(src)}]</em></p>`;
  const url = `/${file}`;
  const cap = caption.trim();
  const title = (opts.title || cap || 'PDF document').trim();
  const poster = opts.poster ? absPath(opts.poster) : '';
  const facts = [opts.pages ? `${opts.pages.replace(/[^0-9]/g, '')} pages` : '', 'PDF', opts.size || ''].filter(Boolean).join(' · ');
  const n = ++pdfCount;
  const figcap = cap ? `\n<figcaption>${inline(cap)}</figcaption>` : '';
  return `<figure class="pdf-figure" id="pdf-${n}" data-pdf-embed data-pdf-url="${attr(url)}" data-title="${attr(title)}">
<div class="pdf-card">${poster ? `<img class="pdf-cover" src="${attr(poster)}" alt="" loading="lazy" decoding="async">` : ''}<div class="pdf-body"><p class="pdf-kicker">Free PDF</p><p class="pdf-title">${inline(title)}</p><p class="pdf-facts">${escapeHtml(facts)}</p><p class="pdf-actions"><a class="pdf-read" href="${attr(url)}" target="_blank" rel="noopener" data-pdf-open aria-label="Read in the page: ${attr(title)}">Read in the page</a><a class="pdf-download" href="${attr(url)}" download aria-label="Download PDF: ${attr(title)}">Download PDF</a></p></div></div>${figcap}
</figure>`;
}

// The play triangle on the poster button is drawn with CSS (.video-load-play::before), not with an <svg>: neutralise() below turns every raw <svg
// tag of a document into visible text (a security rule for post authors), and it also runs over this trusted markup, which once printed
// "<svg width=..." on top of the picture.
function renderMedia(m) {
  const [, kind, caption, src, optText = ''] = m;
  const opts = {};
  for (const mm of optText.matchAll(/([a-z]+)=("[^"]*"|\S+)/gi)) opts[mm[1].toLowerCase()] = mm[2].replace(/^"|"$/g, '');
  const cap = caption.trim();
  const figcap = cap ? `\n<figcaption>${inline(cap)}</figcaption>` : '';
  const poster = opts.poster ? absPath(opts.poster) : '';
  if (kind === 'youtube') {
    const id = (src.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/) || src.match(/^([A-Za-z0-9_-]{11})$/) || [])[1];
    if (!id) return `<p><em>[video link not understood: ${escapeHtml(src)}]</em></p>`;
    const label = cap || 'this video';
    return `<figure class="video-figure video-embed" id="video-${++videoCount}" data-video-embed data-provider="youtube" data-embed-id="${id}" data-title="${attr(cap)}">
<button class="video-load" type="button" aria-label="Play video: ${attr(label)}">${poster ? `<img src="${attr(poster)}" alt="" loading="lazy" decoding="async">` : ''}<span class="video-load-play" aria-hidden="true"></span></button>${figcap}
</figure>`;
  }
  const ext = (src.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
  const type = MIME[ext] || 'video/mp4';
  const track = opts.captions ? `<track kind="captions" srclang="${attr(opts.lang || 'en')}" label="${attr(opts.label || 'English')}" src="${attr(absPath(opts.captions))}" default>` : '';
  // sources="assets/video/clip-480.mp4:480 assets/video/clip-1080.mp4:1080" adds more files (the number is the picture height); size=720 is the height of
  // the main file. With two or more sizes the player shows a Quality row (js/site.js gives Plyr the list).
  const mainSize = /^\d{3,4}$/.test(opts.size || '') ? ` size="${opts.size}"` : '';
  const more = (opts.sources || '').split(/\s+/).map((s) => s.match(/^(.+):(\d{3,4})$/)).filter(Boolean)
    .map((m) => `<source src="${attr(absPath(m[1]))}" type="${MIME[(m[1].split(/[?#]/)[0].split('.').pop() || '').toLowerCase()] || 'video/mp4'}" size="${m[2]}">`).join('');
  return `<figure class="video-figure" id="video-${++videoCount}">
<video controls playsinline preload="none"${poster ? ` poster="${attr(poster)}"` : ''}${cap ? ` aria-label="${attr(cap)}"` : ''}><source src="${attr(absPath(src))}" type="${type}"${mainSize}>${more}${track}Your browser cannot play this video. <a href="${attr(absPath(src))}">Download it</a>.</video>${figcap}
</figure>`;
}

// Carousel of tables:   :::carousel[What the whole set shows]
//                        #### First group title
//                        | table |
//                        #### Second group title
//                        | table |
//                        :::
// Every "####" starts a slide (a title and what follows it). Without script, and below 64rem, the slides are simply stacked and each table scrolls
// sideways in its own box; js/tables.js turns the stack into a carousel (one group at a time, buttons and chips) on large screens.
const CAROUSEL_RE = /^\s{0,3}:::carousel\[([^\]]*)\]\s*$/;
const CAROUSEL_END_RE = /^\s{0,3}:::\s*$/;
let carouselCount = 0;

function renderCarousel(label, lines) {
  const slides = [];
  let cur = null;
  for (const l of lines) {
    const title = slideOf(l);
    if (title !== null) { cur = { title, lines: [] }; slides.push(cur); } else if (cur) cur.lines.push(l);
  }
  if (!slides.length) return blocks(lines);
  const id = `tbl-carousel-${++carouselCount}`;
  const items = slides.map((sl, i) => {
    const inner = blocks(sl.lines).replace(/aria-label="Table"/g, `aria-label="${attr(`${sl.title}: table`)}"`);
    return `<div class="tbl-slide" id="${id}-s${i + 1}" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${slides.length}: ${attr(sl.title)}" data-title="${attr(sl.title)}">\n<h4 class="tbl-slide-title">${inline(sl.title)}</h4>\n${inner}\n</div>`;
  });
  return `<section class="tbl-carousel" id="${id}" aria-roledescription="carousel" aria-label="${attr(label.trim() || 'Tables')}" data-tbl-carousel>\n${items.join('\n')}\n</section>`;
}

function startsBlock(line, next) {
  if (MEDIA_RE.test(line) || PDF_RE.test(line) || CAROUSEL_RE.test(line)) return true;
  if (FENCE_RE.test(line) || headingOf(line) || HR_RE.test(line) || /^\s{0,3}>/.test(line)) return true;
  if (/^\s{0,3}(?:[-*+]|1[.)])\s+\S/.test(line)) return true;
  if (HTML_BLOCK_RE.test(line)) return true;
  if (line.includes('|') && next !== undefined && next.includes('-') && isTableSep(next)) return true;
  return false;
}

function renderList(lines, start) {
  const first = lines[start].match(LIST_RE);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const block = [];
  let i = start;
  while (i < lines.length) {
    const l = lines[i];
    if (isBlank(l)) {
      // blank lines continue the list only if the next non-blank line is an item or indented
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j])) j++;
      if (j < lines.length && (indentOf(lines[j]) > base || (LIST_RE.test(lines[j]) && indentOf(lines[j]) === base))) {
        block.push(l);
        i++;
        continue;
      }
      break;
    }
    const lm = l.match(LIST_RE);
    if (lm && lm[1].length === base && /\d/.test(lm[2]) !== ordered) break;
    if (indentOf(l) < base) break;
    if (indentOf(l) === base && !lm) break;
    block.push(l);
    i++;
  }
  // split into top-level items
  const items = [];
  let cur = null;
  for (const l of block) {
    const lm = l.match(LIST_RE);
    if (lm && lm[1].length === base) {
      cur = { first: lm[3], rest: [] };
      items.push(cur);
    } else if (cur) cur.rest.push(l);
  }
  const html = items
    .map((it) => {
      const nonBlank = it.rest.filter((x) => !isBlank(x));
      const cut = nonBlank.length ? Math.min(...nonBlank.map(indentOf)) : 0;
      const body = [it.first, ...it.rest.map((x) => (isBlank(x) ? '' : x.slice(Math.min(cut, indentOf(x)))))];
      let inner = blocks(body);
      const single = inner.match(/^<p>([\s\S]*)<\/p>$/);
      if (single && !/<\/p>/.test(single[1])) inner = single[1];
      // tight item followed by a nested list: keep the first line as plain text, not a <p>
      else if (!it.rest.some(isBlank)) inner = inner.replace(/^<p>([\s\S]*?)<\/p>\n(?=<(?:ul|ol)\b)/, '$1\n');
      return `<li>${inner}</li>`;
    })
    .join('\n');
  const startNum = ordered ? parseInt(first[2], 10) : 1;
  const tag = ordered ? 'ol' : 'ul';
  const startAttr = ordered && startNum !== 1 ? ` start="${startNum}"` : '';
  return { html: `<${tag}${startAttr}>\n${html}\n</${tag}>`, next: i };
}

function renderTable(lines, start) {
  const head = splitRow(lines[start]);
  const aligns = splitRow(lines[start + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : ''));
  let i = start + 2;
  const rows = [];
  while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
  const al = (n) => (aligns[n] ? ` style="text-align:${aligns[n]}"` : '');
  const th = head.map((c, n) => `<th${al(n)}>${inline(c)}</th>`).join('');
  const body = rows.map((r) => `<tr>${head.map((_c, n) => `<td${al(n)}>${inline(r[n] ?? '')}</td>`).join('')}</tr>`).join('\n');
  return { html: `<div class="table-wrapper" role="region" aria-label="Table" tabindex="0"><table class="editor-table">\n<thead><tr>${th}</tr></thead>\n<tbody>\n${body}\n</tbody>\n</table></div>`, next: i };
}

export function blocks(lines) {
  if (depth >= MAX_DEPTH) return `<p>${escText(lines.join('\n').trim())}</p>`;
  depth++;
  try {
    return blocksAt(lines);
  } finally {
    depth--;
  }
}

function blocksAt(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    let m;
    // fenced code
    if ((m = line.match(FENCE_RE))) {
      const [, fence, lang] = m;
      const close = new RegExp(`^\\s{0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
      const buf = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if ((m = line.match(CAROUSEL_RE))) {
      const buf = [];
      i++;
      while (i < lines.length && !CAROUSEL_END_RE.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(renderCarousel(m[1], buf));
      continue;
    }
    if ((m = line.match(MEDIA_RE))) {
      out.push(renderMedia(m));
      i++;
      continue;
    }
    if ((m = line.match(PDF_RE))) {
      out.push(renderPdf(m));
      i++;
      continue;
    }
    if ((m = headingOf(line))) {
      out.push(`<h${m.level}>${inline(m.text)}</h${m.level}>`);
      i++;
      continue;
    }
    if (HR_RE.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      out.push(`<blockquote>\n${blocks(buf)}\n</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && isTableSep(lines[i + 1])) {
      const t = renderTable(lines, i);
      out.push(t.html);
      i = t.next;
      continue;
    }
    if (LIST_RE.test(line)) {
      const l = renderList(lines, i);
      out.push(l.html);
      i = l.next;
      continue;
    }
    if ((m = line.match(HTML_BLOCK_RE))) {
      const tag = m[1].toLowerCase();
      const buf = [];
      if (VOID_TAGS.has(tag) || /^\s*<\//.test(line)) {
        while (i < lines.length && !isBlank(lines[i])) buf.push(lines[i++]);
      } else {
        const open = new RegExp(`<${tag}(?:\\s|>|/)`, 'gi');
        const close = new RegExp(`</${tag}\\s*>`, 'gi');
        let depth = 0;
        while (i < lines.length) {
          const l = lines[i++];
          buf.push(l);
          depth += (l.match(open) || []).length - (l.match(close) || []).length;
          if (depth <= 0) break;
        }
      }
      out.push(sanitiseRaw(buf.join('\n')));
      continue;
    }
    // paragraph
    const buf = [line];
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i], lines[i + 1])) buf.push(lines[i++]);
    const text = buf.map((s) => s.replace(/^\s+/, '')).join('\n');
    const img = text.match(/^!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"([^"]*)")?\s*\)$/);
    if (img && img[3]) {
      out.push(
        `<figure><img src="${attr(img[2])}" alt="${attr(img[1])}" loading="lazy" decoding="async"><figcaption>${escText(img[3])}</figcaption></figure>`,
      );
    } else {
      out.push(`<p>${inline(text)}</p>`);
    }
  }
  return out.join('\n');
}

export function markdown(src) {
  depth = 0;
  videoCount = 0;
  pdfCount = 0;
  carouselCount = 0;
  return neutralise(blocks(String(src).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')));
}

// Raw HTML is allowed in a post (<b>, <br>, <kbd>), but never anything that runs or loads code: script, iframe, object, embed, base, meta, link,
// form, svg and math tags become visible text, and on...= event attributes are dropped. This cleaning is the only lock on a page with ads, whose
// Content-Security-Policy allows inline scripts; on every other page the policy is the second one.
function neutralise(html) {
  return dropHandlers(html.replace(/<\s*(script|iframe|object|embed|base|meta|link|form|svg|math|style)\b/gi, '&lt;$1'));
}
// Drops on...= attributes and script addresses, reading each tag as a browser does (its own five kinds of space, quotes respected). A tag that holds a handler or a name no
// writer would use is written again from its parts, every value in quotes; any other tag is left exactly as it is. A tag that never ends is
// text, and so is every "<" after it. One pass.
function dropHandlers(html) {
  const n = html.length;
  let out = '';
  let kept = 0;
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    const lt = i++;
    if (html[i] === '/') i++;
    if (!/[A-Za-z]/.test(html[i] || '')) continue;
    while (i < n && !isWs(html[i]) && html[i] !== '/' && html[i] !== '>') i++;
    const head = html.slice(lt, i);
    const attrs = [];
    let bad = false;
    while (i < n && html[i] !== '>') {
      if (isWs(html[i]) || html[i] === '/') { i++; continue; }
      const st = i++;
      while (i < n && !isWs(html[i]) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') i++;
      const name = html.slice(st, i);
      let j = i;
      while (j < n && isWs(html[j])) j++;
      let value = null;
      if (html[j] === '=') {
        i = j + 1;
        while (i < n && isWs(html[i])) i++;
        const q = html[i];
        if (q === '"' || q === "'") {
          const e = html.indexOf(q, i + 1);
          if (e < 0) { i = n; break; }
          value = html.slice(i + 1, e);
          i = e + 1;
        } else {
          const vs = i;
          while (i < n && !isWs(html[i]) && html[i] !== '>') i++;
          value = html.slice(vs, i);
        }
      }
      const low = name.toLowerCase();
      if (low.startsWith('on') || low === 'srcdoc' || !/^[A-Za-z_:][A-Za-z0-9_:.-]*$/.test(name)) bad = true;
      else if (value !== null && URL_ATTRS.has(low) && unsafeAddress(value)) { bad = true; attrs.push(` ${name}="#"`); }
      else attrs.push(value === null ? ` ${name}` : ` ${name}="${attr(value)}"`);
    }
    if (i >= n) return out + html.slice(kept, lt) + html.slice(lt).replace(/</g, '&lt;');
    if (bad) { out += html.slice(kept, lt) + head + attrs.join(''); kept = i; }
  }
  return out + html.slice(kept);
}

/* ------------------------------------------------- headings / contents */
// Every <tag> (from "<" to the next ">") and every <script>...</script> or <style>...</style> becomes a space. Plain scans: a "<" with no ">" after it
// is looked at once, not once per "<" (the old patterns were quadratic on text such as 50,000 "<").
function stripTags(html) {
  let out = '';
  let i = 0;
  for (;;) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return out + html.slice(i);
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) return out + html.slice(i);
    out += html.slice(i, lt);
    if (gt > lt + 1) out += ' ';
    else out += '<>';
    i = gt + 1;
  }
}
function stripScripts(html) {
  const low = html.replace(/[A-Z]/g, (c) => c.toLowerCase());
  let out = '';
  let i = 0;
  const gone = { script: false, style: false };
  for (;;) {
    let best = -1;
    let tag = '';
    for (const t of ['script', 'style']) {
      if (gone[t]) continue;
      const k = low.indexOf(`<${t}`, i);
      if (k >= 0 && (best < 0 || k < best)) { best = k; tag = t; }
    }
    if (best < 0) return out + html.slice(i);
    const close = low.indexOf(`</${tag}>`, best + tag.length + 1);
    if (close < 0) { gone[tag] = true; continue; }
    out += `${html.slice(i, best)} `;
    i = close + tag.length + 3;
  }
}
export function plainText(html) {
  return stripTags(stripScripts(html))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

// Adds ids to h2/h3 headings (when missing) and returns the table of contents.
export function addHeadingIds(html) {
  const toc = [];
  const used = new Set();
  // Finds <h2 ...>...</h2> and <h3 ...>...</h3> by scanning: a start with no ">" after it, or a level that has no closing tag left, ends the search for
  // that level at once (a pattern with a lazy "[\\s\\S]*?" tried from every "<h2" was quadratic).
  const low = html.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const starts = /<h[23]/g;
  const dead = { h2: false, h3: false };
  let out = '';
  let done = 0; // html before this is already in out
  let i = 0; // where the search goes on
  for (;;) {
    starts.lastIndex = i;
    const m = starts.exec(low);
    if (!m) break;
    const k = m.index;
    const level = low.slice(k + 1, k + 3);
    if (dead[level]) { i = k + 1; continue; }
    const gt = html.indexOf('>', k + 3);
    if (gt < 0) break;
    const close = low.indexOf(`</${level}>`, gt + 1);
    if (close < 0) { dead[level] = true; i = k + 1; continue; }
    const tag = html.slice(k + 1, k + 3);
    let attrs = html.slice(k + 3, gt);
    const inner = html.slice(gt + 1, close);
    const text = plainText(inner);
    let id = (attrs.match(/\sid="([^"]+)"/) || [])[1];
    if (!id) {
      const base = slugify(text) || 'section';
      id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      attrs = `${attrs} id="${id}"`;
    }
    used.add(id);
    toc.push({ level: Number(tag[1]), id, text });
    out += `${html.slice(done, k)}<${tag}${attrs}>${inner}</${tag}>`;
    done = close + 5;
    i = done;
  }
  return { html: out + html.slice(done), toc };
}
