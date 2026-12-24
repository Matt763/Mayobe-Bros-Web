// The SEO score of a post on a "wildlife" website, counted the way the owner's old Wildlife CMS counted it. Two figures:
// the short "Score: n/100" beside the word count (inlineScore) and the ring of seven metrics in the side panel
// (seoMetrics). Pure: no page, no clock. Words are counted by bodyStats, so the numbers agree with the editor's own.
// These are hints for the writer; nothing here stops a publish.
import { bodyStats } from './wildlife';

export type SeoRate = 'good' | 'ok' | 'fix';

const len = (s: string) => s.trim().length;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

// ---------- the inline score ----------

export interface InlineInput { title: string; description: string; slug: string; cover: string; words: number }

/** "Score: n/100": title 20, description 20, slug 10, cover 15, words 35. Green from 70, amber from 40, else red. */
export function inlineScore(i: InlineInput): { score: number; tone: SeoRate } {
  const title = len(i.title);
  const description = len(i.description);
  let score = 0;
  if (title) score += title >= 40 && title <= 70 ? 20 : 8;
  if (description) score += description >= 100 && description <= 170 ? 20 : 8;
  if (len(i.slug)) score += 10;
  if (len(i.cover)) score += 15;
  score += i.words >= 300 ? 35 : i.words >= 100 ? 15 : i.words > 0 ? 5 : 0;
  return { score, tone: score >= 70 ? 'good' : score >= 40 ? 'ok' : 'fix' };
}

// ---------- the ring ----------

export interface SeoInput { title: string; metaTitle: string; description: string; keywords: string; cover: string; body: string }
export interface SeoMetric {
  id: 'title' | 'description' | 'words' | 'sections' | 'images' | 'links' | 'density';
  label: string;
  /** What is measured now, in words: "57 characters", "1,507 words", "1.2 %". */
  value: string;
  rate: SeoRate;
  /** The target, in plain words: "50 to 60 characters". */
  want: string;
}
export interface SeoResult { score: number; caption: string; metrics: SeoMetric[] }

export const RATE_POINTS: Record<SeoRate, number> = { good: 100, ok: 60, fix: 25 };
export const RATE_NAME: Record<SeoRate, string> = { good: 'Good', ok: 'OK', fix: 'Fix' };

const between = (n: number, good: [number, number], ok: [number, number]): SeoRate =>
  n >= good[0] && n <= good[1] ? 'good' : n >= ok[0] && n <= ok[1] ? 'ok' : 'fix';
const atLeast = (n: number, good: number, ok: number): SeoRate => (n >= good ? 'good' : n >= ok ? 'ok' : 'fix');
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;

/** The first keyword of the comma separated list: lower case, one space between its words ('' when there is none). */
const firstKeyword = (keywords: string) => (keywords.split(',')[0] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** How many times `phrase` stands in `plain` (both lower case, single spaces), not counting an overlap twice. */
function occurrences(plain: string, phrase: string): number {
  let n = 0;
  for (let at = plain.indexOf(phrase); at >= 0; at = plain.indexOf(phrase, at + phrase.length)) n++;
  return n;
}

/** The ring's caption for a score. */
export const seoCaption = (score: number): string => (score >= 85 ? 'Excellent' : score >= 60 ? 'Solid foundation' : 'Needs attention');
/** The ring's colour for a score: the caption's three steps. */
export const seoTone = (score: number): SeoRate => (score >= 85 ? 'good' : score >= 60 ? 'ok' : 'fix');

/** The seven metrics (each Good 100, OK 60, Fix 25), their mean as the score, and the caption under the ring. */
export function seoMetrics(i: SeoInput): SeoResult {
  const title = len(i.metaTitle) || len(i.title);
  const description = len(i.description);
  const words = bodyStats(i.body).words;
  const sections = count(i.body, /<h2\b/gi);
  const images = count(i.body, /<img\b/gi) + (len(i.cover) ? 1 : 0);
  const links = count(i.body, /<a\s/gi);

  const keyword = firstKeyword(i.keywords);
  let density: Pick<SeoMetric, 'value' | 'rate'> = { value: 'Add a keyword first.', rate: 'fix' };
  if (keyword) {
    const plain = i.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').toLowerCase();
    const raw = words ? (occurrences(plain, keyword) * keyword.split(' ').length / words) * 100 : 0;
    // rated as it is shown, to one decimal: "2.5 %" is never called too much
    const shown = Math.round(raw * 10) / 10;
    density = { value: `${shown.toLocaleString('en', { maximumFractionDigits: 1 })} %`, rate: between(shown, [0.8, 2.5], [0.3, 4]) };
  }

  const metrics: SeoMetric[] = [
    { id: 'title', label: 'Title length', value: plural(title, 'character', 'characters'), rate: between(title, [50, 60], [30, 70]), want: '50 to 60 characters' },
    { id: 'description', label: 'Meta description', value: plural(description, 'character', 'characters'), rate: between(description, [150, 160], [100, 170]), want: '150 to 160 characters' },
    { id: 'words', label: 'Word count', value: plural(words, 'word', 'words'), rate: atLeast(words, 1500, 600), want: '1,500 words or more' },
    { id: 'sections', label: 'H2 sections', value: plural(sections, 'section', 'sections'), rate: atLeast(sections, 6, 3), want: '6 sections or more' },
    { id: 'images', label: 'Images', value: plural(images, 'image', 'images'), rate: atLeast(images, 4, 1), want: '4 images or more, the cover included' },
    { id: 'links', label: 'Links', value: plural(links, 'link', 'links'), rate: atLeast(links, 5, 2), want: '5 links or more' },
    { id: 'density', label: 'Keyword density', ...density, want: '0.8 to 2.5 %' },
  ];
  const score = Math.round(metrics.reduce((sum, m) => sum + RATE_POINTS[m.rate], 0) / metrics.length);
  return { score, caption: seoCaption(score), metrics };
}
