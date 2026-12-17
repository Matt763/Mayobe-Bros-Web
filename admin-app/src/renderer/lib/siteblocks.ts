// The site's one-line blocks (::video, ::youtube, ::pdf) read and written as fields, so a card in the editor can offer an
// Edit dialog that changes exactly that line and nothing else. The patterns are the site's own
// (scripts/lib/markdown.mjs MEDIA_RE and PDF_RE); test/siteblocks.test.ts runs the real builder on what is written here.
// A line that does not parse is NOT a block: the editor shows it as source with a red underline.

export type LineKind = 'video' | 'youtube' | 'pdf';

export interface LineFields {
  kind: LineKind;
  caption: string;
  src: string;
  /** The {key=value ...} options in their original order (the site reads them by key). */
  opts: [string, string][];
}

const MEDIA_RE = /^\s{0,3}::(video|youtube)\[([^\]]*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?\s*$/;
const PDF_RE = /^\s{0,3}::pdf\[([^\]]*)\]\(([^)\s]+)\)(?:\{([^}]*)\})?\s*$/;

function readOpts(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const m of text.matchAll(/([a-z]+)=("[^"]*"|\S+)/gi)) out.push([m[1], m[2].replace(/^"|"$/g, '')]);
  return out;
}

/** The fields of one line, or null when the site would not read it as a video, YouTube or PDF line. */
export function parseLine(line: string): LineFields | null {
  const m = MEDIA_RE.exec(line);
  if (m) return { kind: m[1] as LineKind, caption: m[2], src: m[3], opts: readOpts(m[4] ?? '') };
  const p = PDF_RE.exec(line);
  if (p) return { kind: 'pdf', caption: p[1], src: p[2], opts: readOpts(p[3] ?? '') };
  return null;
}

/** Why a value cannot be written on one of these lines, or '' when it can. */
export function lineProblem(f: LineFields): string {
  if (/[\]\n\r]/.test(f.caption)) return 'The caption cannot hold a closing bracket or a line break.';
  if (!f.src || /[)\s]/.test(f.src)) return 'The file needs an address with no spaces or closing bracket.';
  if (f.kind === 'pdf' && !/^\/?assets\/pdf\/[A-Za-z0-9][A-Za-z0-9._-]*\.pdf$/.test(f.src)) return 'A PDF must be a file under assets/pdf/.';
  if (f.kind === 'youtube' && !youtubeId(f.src)) return 'That is not a YouTube address the site understands.';
  for (const [k, v] of f.opts) {
    if (!/^[a-z]+$/i.test(k)) return 'An option name has only letters.';
    if (/["}\n\r]/.test(v)) return 'An option value cannot hold a quote, a closing brace or a line break.';
  }
  return '';
}

/** The YouTube video id the site finds in an address, or null. */
export function youtubeId(src: string): string | null {
  return (src.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/) || src.match(/^([A-Za-z0-9_-]{11})$/) || [])[1] ?? null;
}

/** The line for these fields, or null when a value cannot be written. Options with an empty value are left out. */
export function buildLine(f: LineFields): string | null {
  if (lineProblem(f)) return null;
  const opts = f.opts
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${/\s/.test(v) ? `"${v}"` : v}`)
    .join(' ');
  return `::${f.kind}[${f.caption}](${f.src})${opts ? `{${opts}}` : ''}`;
}

/** The value of an option, or ''. */
export const optOf = (f: LineFields, key: string): string => f.opts.find(([k]) => k.toLowerCase() === key)?.[1] ?? '';

/** The same fields with one option set (kept in its place) or, when `value` is empty, taken out. */
export function withOpt(f: LineFields, key: string, value: string): LineFields {
  const has = f.opts.some(([k]) => k.toLowerCase() === key);
  const opts: [string, string][] = has ? f.opts.map(([k, v]): [string, string] => (k.toLowerCase() === key ? [k, value] : [k, v])) : [...f.opts, [key, value]];
  return { ...f, opts: opts.filter(([, v]) => v !== '') };
}

/** What a card shows about a line: its title and the facts as chips (present or missing). */
export function cardOf(f: LineFields): { label: string; title: string; chips: { name: string; on: boolean }[]; file: string } {
  const file = f.src.replace(/^\//, '').split('/').pop() || f.src;
  if (f.kind === 'pdf') {
    return { label: 'PDF', title: optOf(f, 'title') || f.caption || 'PDF document', file, chips: [{ name: 'cover', on: !!optOf(f, 'poster') }, { name: 'pages', on: !!optOf(f, 'pages') }] };
  }
  if (f.kind === 'youtube') {
    return { label: 'YouTube', title: f.caption || 'YouTube video', file: youtubeId(f.src) ?? file, chips: [{ name: 'poster', on: !!optOf(f, 'poster') }] };
  }
  return { label: 'Video', title: f.caption || 'Video', file, chips: [{ name: 'poster', on: !!optOf(f, 'poster') }, { name: 'captions', on: !!optOf(f, 'captions') }] };
}
