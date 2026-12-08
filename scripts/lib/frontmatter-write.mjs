// Writes post front matter that scripts/lib/frontmatter.mjs (the build's parser) reads back unchanged.
// Strings are quoted only when the parser would otherwise misread them; quoting uses single quotes,
// the only form the parser undoes without escape rules ('' inside means one '). No dependencies.

export const POST_KEY_ORDER = [
  'title', 'metaTitle', 'date', 'updated', 'author', 'category', 'label', 'section', 'excerpt', 'metaDescription',
  'image', 'imageAlt', 'imageFocus', 'imageCredit', 'imageSource', 'heroImage', 'heroImageAlt', 'emailImage',
  'emailImageAlt', 'tags', 'featured', 'aliases', 'app', 'sample', 'draft',
];

const NUMBER_RE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

const quote = (s) => `'${s.replace(/'/g, "''")}'`;

function scalarNeedsQuotes(s) {
  return (
    s !== s.trim() ||
    /^['"[]/.test(s) ||
    s.includes('#') ||
    s.includes(': ') ||
    s === 'true' ||
    s === 'false' ||
    NUMBER_RE.test(s)
  );
}

// Inside a list the parser also splits on commas and starts a quoted run at ANY quote character.
const itemNeedsQuotes = (s) => scalarNeedsQuotes(s) || /[,'"\]]/.test(s);

function checkLine(key, s) {
  if (/[\r\n]/.test(s)) throw new Error(`multi-line values are not supported: ${key}`);
}

function writeValue(key, v) {
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`value is not a finite number: ${key}`);
    return String(v);
  }
  if (typeof v === 'string') {
    checkLine(key, v);
    return scalarNeedsQuotes(v) ? quote(v) : v;
  }
  if (Array.isArray(v)) {
    const items = v.map((item) => {
      const s = typeof item === 'number' || typeof item === 'boolean' ? String(item) : item;
      if (typeof s !== 'string') throw new Error(`list items must be strings: ${key}`);
      checkLine(key, s);
      if (s === '') throw new Error(`empty list items are not supported: ${key}`);
      return itemNeedsQuotes(s) ? quote(s) : s;
    });
    return `[${items.join(', ')}]`;
  }
  throw new Error(`unsupported value type: ${key}`);
}

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

export function writeFrontMatter(data, body) {
  const known = POST_KEY_ORDER.filter((k) => Object.hasOwn(data, k));
  const rest = Object.keys(data).filter((k) => !POST_KEY_ORDER.includes(k));
  const lines = [];
  for (const key of [...known, ...rest]) {
    if (!key || key !== key.trim() || key.includes(':') || key.startsWith('#') || /[\r\n]/.test(key)) {
      throw new Error(`invalid front-matter key: ${JSON.stringify(key)}`);
    }
    const v = data[key];
    if (isEmpty(v)) continue;
    lines.push(`${key}: ${writeValue(key, v)}`);
  }
  return `---\n${lines.join('\n')}\n---\n${body ?? ''}`;
}
