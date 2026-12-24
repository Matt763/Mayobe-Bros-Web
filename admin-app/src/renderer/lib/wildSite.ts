// The settings of a website of the "wildlife" kind (the server side is site/cms-worker/src/wildlife-site.js): the answers of
// GET site/settings and PUT site/settings/:group read defensively, the rules the forms show before anything is sent (the
// server checks again and decides), how many changes a form holds, and the small list operations of the screen (move, pick,
// remove). Pure, so the unit tests run in Node. Wording rules apply (no "Sorry", "Please", exclamation marks).
import { changeCount as keyChanges, sameValues } from './siteSettings';

export type WildGroup = 'details' | 'social' | 'home' | 'slides' | 'videos' | 'categories';
export const WILD_GROUPS: readonly WildGroup[] = ['details', 'social', 'home', 'slides', 'videos', 'categories'];

export interface Details { tagline: string; description: string; email: string; byline: string }
export interface SocialLink { name: string; href: string }
export interface Slide { id: string; alt: string; kicker: string; title: string; text: string; cta: { label: string; href: string } }
export interface Video { id: string; title: string; description: string; featured: boolean }
/** A label of a category. One the website has carries its address (`slug`); one added in the form has only its name. */
export interface Label { name: string; slug?: string }
export interface Category { slug: string; short: string; seoTitle: string; seoDescription: string; keywords: string; labels: Label[] }
export interface WildValues {
  details: Details;
  social: { social: SocialLink[] };
  home: { spotlightSpecies: string[]; popularPosts: string[] };
  slides: { slides: Slide[] };
  videos: { videos: Video[] };
  categories: { categories: Category[] };
}

export interface PostOption { slug: string; title: string; category: string | null; label: string | null }
export interface VideoOption { id: string; provider: string; section: string; videoId: string }
export interface WildOptions {
  posts: PostOption[];
  videos: VideoOption[];
  categories: { slug: string; name: string }[];
  slides: { id: string; image: string }[];
  social: { name: string; icon: string }[];
}
export interface WildGroupData<G extends WildGroup = WildGroup> { label: string; values: WildValues[G]; rev: string }
export interface WildSettings {
  groups: { [G in WildGroup]?: WildGroupData<G> };
  options: WildOptions;
}

export const SPOTLIGHT_MAX = 5;
export const POPULAR_MAX = 6;
export const LABELS_MAX = 20;
export const LABELS_NEW_MAX = 5;

export const WILD_TEXT = Object.freeze({
  title: 'Website',
  subtitle: (site: string) => `What ${site} says about itself. A save is one change on the website`,
  tabs: { details: 'Site details', social: 'Social links', home: 'Home page', slides: 'Hero slides', videos: 'Videos', categories: 'Categories and labels' } as Record<WildGroup, string>,
  save: 'Save and publish',
  saving: 'Saving…',
  discard: 'Discard changes',
  unchanged: 'Nothing changed. The website already has these values.',
  conflict: 'These settings changed on the website after you opened them. Nothing was saved.',
  useLive: 'Use the website’s values',
  loadFailed: 'The settings could not be loaded.',
  retry: 'Try again',
  noChanges: 'No changes yet',
  changes: (n: number) => `${n} change${n === 1 ? '' : 's'} not published`,
  socialHint: 'Each link is shown in the footer of the website. Give the full address, starting with https://',
  spotlight: 'Featured species',
  spotlightHint: `The species in the spotlight on the home page, in this order. 1 to ${SPOTLIGHT_MAX} posts.`,
  popular: 'Popular posts',
  popularHint: `The posts listed as popular on the home page, in this order. 1 to ${POPULAR_MAX} posts.`,
  findPost: 'Find a post by title or slug',
  noPost: 'No post matches.',
  full: (n: number) => `The list is full (${n}). Remove one to add another.`,
  slidesHint: 'The big pictures at the top of the home page, in this order. A new slide needs pictures made by the website’s tools.',
  pickPost: 'Pick a published post for the button',
  videosHint: 'The videos of the home page. A new video is added by the website’s tools; here they are ordered, renamed and removed.',
  lastOfSection: 'The last video of a section cannot be removed.',
  removeVideoTitle: (title: string) => `Delete "${title}"?`,
  removeVideoText: 'The video leaves the website when you save and publish. Until then nothing changes.',
  categoriesHint: 'What each category says about itself on its page and in search results.',
  addLabel: 'Add label',
  labelHint: 'Enter adds the label, Escape cancels. A label cannot be renamed or removed here once it is on the website.',
  preview: 'Search result preview',
  newLabel: 'New',
});

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const shown = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, max) : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REV_RE = /^[0-9a-f]{8,64}$/;

/** The values of one group in the shapes the forms use. What a string holds is never changed: it goes back as it came. */
function readValues(g: WildGroup, v: Record<string, unknown>): WildValues[WildGroup] {
  if (g === 'details') return { tagline: str(v.tagline), description: str(v.description), email: str(v.email), byline: str(v.byline) };
  if (g === 'social') return { social: list(v.social).map((x) => ({ name: str(x.name), href: str(x.href) })) };
  if (g === 'home') return { spotlightSpecies: strings(v.spotlightSpecies), popularPosts: strings(v.popularPosts) };
  if (g === 'slides') {
    return { slides: list(v.slides).map((x) => {
      const cta = isObj(x.cta) ? x.cta : {};
      return { id: str(x.id), alt: str(x.alt), kicker: str(x.kicker), title: str(x.title), text: str(x.text), cta: { label: str(cta.label), href: str(cta.href) } };
    }) };
  }
  if (g === 'videos') return { videos: list(v.videos).map((x) => ({ id: str(x.id), title: str(x.title), description: str(x.description), featured: x.featured === true })) };
  return { categories: list(v.categories).map((c) => ({
    slug: str(c.slug), short: str(c.short), seoTitle: str(c.seoTitle), seoDescription: str(c.seoDescription), keywords: str(c.keywords),
    labels: list(c.labels).map((l) => ({ name: str(l.name), slug: str(l.slug) })),
  })) };
}

/** The settings answer of a "wildlife" website, or null when it is not one. Unknown groups are dropped. */
export function asWildSettings(data: unknown): WildSettings | null {
  if (!isObj(data) || data.kind !== 'wildlife' || !isObj(data.groups) || !isObj(data.options)) return null;
  const groups: Record<string, unknown> = {};
  for (const g of WILD_GROUPS) {
    const x = data.groups[g];
    if (!isObj(x) || !isObj(x.values) || typeof x.rev !== 'string' || !REV_RE.test(x.rev)) continue;
    groups[g] = { label: shown(x.label, 60), values: readValues(g, x.values), rev: x.rev };
  }
  const o = data.options;
  const options: WildOptions = {
    posts: list(o.posts).filter((p) => typeof p.slug === 'string' && SLUG_RE.test(p.slug)).map((p) => ({
      slug: p.slug as string, title: shown(p.title, 200) || (p.slug as string),
      category: typeof p.category === 'string' && SLUG_RE.test(p.category) ? p.category : null,
      label: typeof p.label === 'string' && SLUG_RE.test(p.label) ? p.label : null,
    })),
    videos: list(o.videos).filter((x) => typeof x.id === 'string').map((x) => ({ id: x.id as string, provider: shown(x.provider, 30), section: shown(x.section, 40), videoId: shown(x.videoId, 80) })),
    categories: list(o.categories).filter((c) => typeof c.slug === 'string').map((c) => ({ slug: c.slug as string, name: shown(c.name, 80) || (c.slug as string) })),
    slides: list(o.slides).filter((x) => typeof x.id === 'string').map((x) => ({ id: x.id as string, image: shown(x.image, 80) })),
    social: list(o.social).map((x) => ({ name: shown(x.name, 40), icon: shown(x.icon, 40) })),
  };
  return { groups: groups as WildSettings['groups'], options };
}

export type WildSaved = { state: 'published'; commit: string; group: WildGroup } | { state: 'unchanged'; group: WildGroup };

/** The save answer, or null when it is not what the server sends. */
export function asWildSaved(data: unknown): WildSaved | null {
  if (!isObj(data) || typeof data.group !== 'string' || !WILD_GROUPS.includes(data.group as WildGroup)) return null;
  const group = data.group as WildGroup;
  if (data.state === 'unchanged') return { state: 'unchanged', group };
  if (data.state === 'published' && typeof data.commit === 'string' && /^[0-9a-f]{40}$/.test(data.commit)) return { state: 'published', commit: data.commit, group };
  return null;
}

/** The posts the home page features (its "Featured species"), from the settings answer; null when it cannot be read. */
export function featuredSlugs(data: unknown): Set<string> | null {
  const home = asWildSettings(data)?.groups.home;
  return home ? new Set(home.values.spotlightSpecies) : null;
}

// ---------- the rules shown while typing (wildlife-site.js: DETAILS, SLIDE_TEXT, VIDEO_TEXT, CATEGORY_TEXT) ----------

export interface TextRule { key: string; label: string; min: number; max: number; rows: number; help?: string }
export const DETAIL_RULES: readonly TextRule[] = [
  { key: 'tagline', label: 'Tagline', min: 10, max: 200, rows: 2, help: 'One sentence under the name of the website.' },
  { key: 'description', label: 'Site description', min: 50, max: 300, rows: 3, help: 'The summary of the home page in search results.' },
  { key: 'email', label: 'Contact email', min: 6, max: 120, rows: 1, help: 'Shown on the Contact page.' },
  { key: 'byline', label: 'Byline', min: 2, max: 80, rows: 1, help: 'The author line under every article.' },
];
export const SLIDE_RULES: readonly TextRule[] = [
  { key: 'title', label: 'Title', min: 2, max: 60, rows: 1 },
  { key: 'kicker', label: 'Small heading', min: 0, max: 60, rows: 1 },
  { key: 'text', label: 'Description', min: 10, max: 300, rows: 3 },
  { key: 'alt', label: 'Picture description', min: 10, max: 300, rows: 2, help: 'What the picture shows, for readers who cannot see it.' },
];
export const CTA_LABEL_RULE: TextRule = { key: 'cta.label', label: 'Button text', min: 2, max: 40, rows: 1 };
export const VIDEO_RULES: readonly TextRule[] = [
  { key: 'title', label: 'Title', min: 2, max: 120, rows: 1 },
  { key: 'description', label: 'Description', min: 0, max: 600, rows: 4 },
];
export const CATEGORY_RULES: readonly TextRule[] = [
  { key: 'short', label: 'Short description', min: 20, max: 220, rows: 2 },
  { key: 'seoTitle', label: 'SEO title', min: 20, max: 90, rows: 1 },
  { key: 'seoDescription', label: 'Meta description', min: 60, max: 220, rows: 3 },
  { key: 'keywords', label: 'Keywords', min: 0, max: 400, rows: 2 },
];

const tidy = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
/** How many characters a text counts as (the server counts it tidied: one space between words, none around). */
export const countOf = (value: string): number => [...tidy(value)].length;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** The server's rule for one text (settings-schema.js plainText), as the message shown while typing ('' when fine). */
export function textProblem(label: string, value: string, min: number, max: number): string {
  const n = countOf(value);
  if (HIDDEN.test(value.replace(/[\n\t]/g, ' '))) return `${label} has hidden characters.`;
  if (/[<>]/.test(value)) return `${label} cannot hold < or >.`;
  if (n < min) return min === 1 ? `${label} is required.` : `${label} needs at least ${min} characters.`;
  if (n > max) return `${label} can have at most ${max} characters.`;
  return '';
}

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const SITE_PATH = /^\/[A-Za-z0-9/_#-]*$/;

/** A full https address of at most `max` characters, as the server takes it. */
export function webAddressOk(value: string, max: number): boolean {
  const s = value.trim();
  if (!s.startsWith('https://') || [...s].length > max || /[\s<>"'\\`]/.test(s) || HIDDEN.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}
/** Where a slide's button may lead: a page of the website ("/birds/") or a full https address. */
export function slideAddressOk(value: string): boolean {
  const s = value.trim();
  if (s.startsWith('/')) return [...s].length <= 200 && SITE_PATH.test(s) && !s.includes('//');
  return webAddressOk(s, 300);
}

const picksProblem = (now: string[], max: number): string =>
  now.length < 1 || now.length > max ? `Choose 1 to ${max} articles.` : new Set(now).size !== now.length ? 'An article is chosen twice.' : '';

/**
 * What the server would refuse in this form, by the server's own field names (`tagline`, `social.0.href`, `slides.1.cta.href`,
 * `videos.0.title`, `categories.2.seoTitle`, `categories.2.labels`). A value that is as the website has it is never judged:
 * the server keeps it whatever the rules say today.
 */
export function wildProblems<G extends WildGroup>(g: G, saved: WildValues[G], draft: WildValues[G]): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, msg: string) => {
    if (msg) out[key] = msg;
  };
  const texts = (rules: readonly TextRule[], was: Record<string, unknown> | undefined, now: Record<string, unknown>, at: string) => {
    for (const r of rules) if (now[r.key] !== was?.[r.key]) put(`${at}${r.key}`, textProblem(r.label, str(now[r.key]), r.min, r.max));
  };
  if (g === 'details') {
    const was = saved as Details;
    const now = draft as Details;
    texts(DETAIL_RULES.filter((r) => r.key !== 'email'), was as unknown as Record<string, unknown>, now as unknown as Record<string, unknown>, '');
    if (now.email !== was.email && (!EMAIL.test(now.email.trim()) || [...now.email.trim()].length > 120)) out.email = 'Email address looks incorrect.';
  } else if (g === 'social') {
    const was = (saved as WildValues['social']).social;
    (draft as WildValues['social']).social.forEach((s, i) => {
      if (s.href !== was[i]?.href && !webAddressOk(s.href, 200)) out[`social.${i}.href`] = 'Give the full address, starting with https://';
    });
  } else if (g === 'home') {
    const was = saved as WildValues['home'];
    const now = draft as WildValues['home'];
    if (!sameValues(now.spotlightSpecies, was.spotlightSpecies)) put('spotlightSpecies', picksProblem(now.spotlightSpecies, SPOTLIGHT_MAX));
    if (!sameValues(now.popularPosts, was.popularPosts)) put('popularPosts', picksProblem(now.popularPosts, POPULAR_MAX));
  } else if (g === 'slides') {
    const was = (saved as WildValues['slides']).slides;
    (draft as WildValues['slides']).slides.forEach((s, i) => {
      const cur = was.find((x) => x.id === s.id);
      texts(SLIDE_RULES, cur as unknown as Record<string, unknown>, s as unknown as Record<string, unknown>, `slides.${i}.`);
      if (s.cta.label !== cur?.cta.label) put(`slides.${i}.cta.label`, textProblem(CTA_LABEL_RULE.label, s.cta.label, CTA_LABEL_RULE.min, CTA_LABEL_RULE.max));
      if (s.cta.href !== cur?.cta.href && !slideAddressOk(s.cta.href)) out[`slides.${i}.cta.href`] = 'Give a page of this website starting with /, or a full address starting with https://';
    });
  } else if (g === 'videos') {
    const was = (saved as WildValues['videos']).videos;
    (draft as WildValues['videos']).videos.forEach((v, i) => {
      texts(VIDEO_RULES, was.find((x) => x.id === v.id) as unknown as Record<string, unknown>, v as unknown as Record<string, unknown>, `videos.${i}.`);
    });
  } else {
    const was = (saved as WildValues['categories']).categories;
    let added = 0;
    (draft as WildValues['categories']).categories.forEach((c, i) => {
      texts(CATEGORY_RULES, was[i] as unknown as Record<string, unknown>, c as unknown as Record<string, unknown>, `categories.${i}.`);
      const fresh = c.labels.filter((l) => !l.slug).length;
      added += fresh;
      if (fresh && c.labels.length > LABELS_MAX) out[`categories.${i}.labels`] = `A category can have at most ${LABELS_MAX} labels.`;
      else if (fresh && added > LABELS_NEW_MAX) out[`categories.${i}.labels`] = `Add at most ${LABELS_NEW_MAX} new labels in one save.`;
    });
  }
  return out;
}

/** How many things differ between what the website has and the form: fields, picks, a new order, a video taken off, a new label. */
export function wildChanges<G extends WildGroup>(g: G, saved: WildValues[G], draft: WildValues[G]): number {
  const fields = (was: Record<string, unknown> | undefined, now: Record<string, unknown>, keys: readonly string[]): number =>
    keys.reduce((n, k) => n + (sameValues(was?.[k], now[k]) ? 0 : 1), 0);
  const moved = (was: string[], now: string[]): number => (sameValues(was.filter((x) => now.includes(x)), now.filter((x) => was.includes(x))) ? 0 : 1);
  if (g === 'details' || g === 'home') return keyChanges(saved as unknown as Record<string, unknown>, draft as unknown as Record<string, unknown>);
  if (g === 'social') {
    const was = (saved as WildValues['social']).social;
    return (draft as WildValues['social']).social.reduce((n, s, i) => n + (s.href === was[i]?.href ? 0 : 1), 0);
  }
  if (g === 'slides') {
    const was = (saved as WildValues['slides']).slides;
    const now = (draft as WildValues['slides']).slides;
    return now.reduce((n, s) => n + fields(was.find((x) => x.id === s.id) as unknown as Record<string, unknown>, s as unknown as Record<string, unknown>, ['alt', 'kicker', 'title', 'text', 'cta']), 0)
      + moved(was.map((x) => x.id), now.map((x) => x.id));
  }
  if (g === 'videos') {
    const was = (saved as WildValues['videos']).videos;
    const now = (draft as WildValues['videos']).videos;
    return now.reduce((n, v) => n + fields(was.find((x) => x.id === v.id) as unknown as Record<string, unknown>, v as unknown as Record<string, unknown>, ['title', 'description', 'featured']), 0)
      + was.filter((x) => !now.some((v) => v.id === x.id)).length + moved(was.map((x) => x.id), now.map((x) => x.id));
  }
  const was = (saved as WildValues['categories']).categories;
  return (draft as WildValues['categories']).categories.reduce((n, c, i) =>
    n + fields(was[i] as unknown as Record<string, unknown>, c as unknown as Record<string, unknown>, ['short', 'seoTitle', 'seoDescription', 'keywords']) + c.labels.filter((l) => !l.slug).length, 0);
}

// ---------- length ratings of the search fields (the old panel's dots, here always a word) ----------

export type Rating = 'short' | 'good' | 'long' | 'over';
export type RatedField = 'seoTitle' | 'seoDescription' | 'short';
/** Under the first: short. Up to the second: good. Up to the third: long. Above: too long. */
export const RATING_LIMITS: Record<RatedField, readonly [number, number, number]> = { seoTitle: [30, 60, 70], seoDescription: [120, 160, 180], short: [40, 160, 180] };
export const RATING_TEXT: Record<Rating, string> = { short: 'Short', good: 'Good', long: 'Long', over: 'Too long' };
export function lengthRating(field: RatedField, n: number): Rating {
  const [short, long, over] = RATING_LIMITS[field];
  return n < short ? 'short' : n <= long ? 'good' : n <= over ? 'long' : 'over';
}

/** A category as a search engine would list it: the title, the address without https://, the description. */
export function searchPreview(c: Pick<Category, 'slug' | 'seoTitle' | 'seoDescription'>, origin: string): { title: string; address: string; description: string } {
  let host = origin;
  try {
    host = new URL(origin).host;
  } catch {
    /* shown as given */
  }
  const cut = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join('').trimEnd()}…` : s);
  return { title: cut(tidy(c.seoTitle), 70) || 'No title yet', address: `${host}/${c.slug}/`, description: cut(tidy(c.seoDescription), 180) || 'No description yet.' };
}

// ---------- posts: the picker and the address ----------

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/** The posts that match what was typed (every word, in the title or the slug), without the ones already chosen. */
export function findPosts(posts: readonly PostOption[], q: string, chosen: readonly string[] = [], limit = 8): PostOption[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  const out: PostOption[] = [];
  for (const p of posts) {
    if (chosen.includes(p.slug)) continue;
    const hay = `${fold(p.title)} ${p.slug}`;
    if (!words.every((w) => hay.includes(w))) continue;
    out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}

/** The post's address on the website: /<category>/<label>/<slug>/ or /<category>/<slug>/; null while its category is not known. */
export function postPath(p: Pick<PostOption, 'slug' | 'category' | 'label'>): string | null {
  if (!p.category) return null;
  return p.label ? `/${p.category}/${p.label}/${p.slug}/` : `/${p.category}/${p.slug}/`;
}

export const postTitle = (posts: readonly PostOption[], slug: string): string => posts.find((p) => p.slug === slug)?.title ?? slug;

// ---------- lists ----------

/** The list with the item at `i` one place up (-1) or down (1); the same list when it cannot move. */
export function moved<T>(items: readonly T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  const out = [...items];
  if (i < 0 || j < 0 || i >= out.length || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

const SECTION_ORDER = ['shorts', 'documentaries'];
const sectionOf = (options: Pick<WildOptions, 'videos'>, id: string): string => options.videos.find((v) => v.id === id)?.section ?? '';
export const sectionName = (s: string): string => (s === 'shorts' ? 'Shorts' : s === 'documentaries' ? 'Documentaries' : s ? s[0].toUpperCase() + s.slice(1) : 'Other videos');
export const providerName = (p: string): string => (p === 'youtube' ? 'YouTube' : p === 'tiktok' ? 'TikTok' : p === 'vimeo' ? 'Vimeo' : p || 'Video');

/** The videos of the form under their sections (Shorts, Documentaries, then any other), each in the form's order. */
export function videoSections(videos: readonly Video[], options: Pick<WildOptions, 'videos'>): { section: string; name: string; videos: Video[] }[] {
  const names = [...new Set(videos.map((v) => sectionOf(options, v.id)))].sort((a, b) => {
    const [x, y] = [SECTION_ORDER.indexOf(a), SECTION_ORDER.indexOf(b)];
    return (x < 0 ? 99 : x) - (y < 0 ? 99 : y) || a.localeCompare(b);
  });
  return names.map((section) => ({ section, name: sectionName(section), videos: videos.filter((v) => sectionOf(options, v.id) === section) }));
}

/** The list with this video one place up or down among the videos of ITS section (the other sections keep their places). */
export function moveVideo(videos: readonly Video[], id: string, dir: -1 | 1, options: Pick<WildOptions, 'videos'>): Video[] {
  const out = [...videos];
  const section = sectionOf(options, id);
  const mine = out.map((v, i) => ({ v, i })).filter((x) => sectionOf(options, x.v.id) === section);
  const at = mine.findIndex((x) => x.v.id === id);
  const to = at + dir;
  if (at < 0 || to < 0 || to >= mine.length) return out;
  [out[mine[at].i], out[mine[to].i]] = [out[mine[to].i], out[mine[at].i]];
  return out;
}

/** A section may not be emptied: its last video stays. */
export function canRemoveVideo(videos: readonly Video[], id: string, options: Pick<WildOptions, 'videos'>): boolean {
  const section = sectionOf(options, id);
  return videos.filter((v) => sectionOf(options, v.id) === section).length > 1;
}

/** Only a documentary can be featured. */
export const canFeature = (id: string, options: Pick<WildOptions, 'videos'>): boolean => sectionOf(options, id) === 'documentaries';

/** One featured video at a time: turning one on turns the others off. */
export function featureVideo(videos: readonly Video[], id: string, on: boolean): Video[] {
  return videos.map((v) => (v.id === id ? { ...v, featured: on } : on && v.featured ? { ...v, featured: false } : v));
}

// ---------- labels ----------

/** The label's address as the website's build makes it from its name (wildlife.js labelSlugOf). */
export const labelSlug = (name: string): string => name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
export const tidyLabel = tidy;
const LABEL_NAME = /^[A-Za-z0-9 &'-]+$/;

/** Why this name cannot be added as a label of the category ('' when it can). `addedElsewhere`: new labels of the other categories. */
export function labelProblem(name: string, labels: readonly Label[], addedElsewhere = 0): string {
  const n = tidy(name);
  if ([...n].length < 2 || [...n].length > 40 || !LABEL_NAME.test(n)) return "A label name has 2 to 40 letters, numbers, spaces, & ' or -.";
  const slug = labelSlug(n);
  if (!SLUG_RE.test(slug)) return 'That name cannot be made into a web address. Use words of letters or numbers with one space between them.';
  if (labels.some((l) => (l.slug || labelSlug(tidy(l.name))) === slug)) return 'This category already has a label with that address.';
  if (labels.length >= LABELS_MAX) return `A category can have at most ${LABELS_MAX} labels.`;
  if (labels.filter((l) => !l.slug).length + addedElsewhere >= LABELS_NEW_MAX) return `Add at most ${LABELS_NEW_MAX} new labels in one save.`;
  return '';
}
