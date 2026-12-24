import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  WILD_GROUPS, WILD_TEXT, DETAIL_RULES, SLIDE_RULES, CTA_LABEL_RULE, VIDEO_RULES, CATEGORY_RULES, SPOTLIGHT_MAX, POPULAR_MAX, LABELS_MAX, LABELS_NEW_MAX, RATING_TEXT,
  asWildSettings, asWildSaved, featuredSlugs, countOf, textProblem, webAddressOk, slideAddressOk, wildProblems, wildChanges, lengthRating, searchPreview,
  findPosts, postPath, postTitle, moved, videoSections, moveVideo, canRemoveVideo, canFeature, featureVideo, sectionName, providerName, labelSlug, labelProblem,
  type WildValues, type PostOption, type Video,
} from '../src/renderer/lib/wildSite';

const REV = 'a'.repeat(32);
const group = <V extends object>(label: string, values: V) => ({ label, values, rev: REV, stepUp: false });
const SLIDES = [
  { id: 'africa', alt: 'A made-up family of elephants walking', kicker: 'One planet', title: 'Africa', text: 'Elephants and lions, made up.', cta: { label: 'Watch the film', href: 'https://www.youtube.com/watch?v=devdevdev01' } },
  { id: 'serengeti', alt: 'Two made-up lions resting on granite', kicker: 'The lions of', title: 'Serengeti', text: 'Made-up lions rest on granite.', cta: { label: 'Discover animals', href: '/animals/' } },
  { id: 'birds', alt: 'Thousands of made-up flamingos wading', kicker: 'Avian kingdom', title: 'Birds', text: 'Flamingos and songbirds, made up.', cta: { label: 'Explore birds', href: '/birds/' } },
];
const VIDEOS: Video[] = [
  { id: 's1', title: 'Dev Hyena of the Plains', description: 'A made-up short.', featured: false },
  { id: 'd1', title: 'Dev Smart Insects', description: 'A made-up documentary.', featured: false },
  { id: 'd2', title: 'Dev Africa Wildlife', description: 'A made-up film.', featured: true },
];
const VIDEO_OPTIONS = { videos: [
  { id: 's1', provider: 'tiktok', section: 'shorts', videoId: '7000000000000000001' },
  { id: 'd1', provider: 'youtube', section: 'documentaries', videoId: 'devdevdev02' },
  { id: 'd2', provider: 'youtube', section: 'documentaries', videoId: 'devdevdev01' },
] };
const CATS = [
  { slug: 'animals', short: 'Mammals, reptiles and amphibians, each with where it lives.', seoTitle: 'Animals: Made-up Profiles for Development', seoDescription: 'Made-up profiles of mammals, reptiles and amphibians for the development server, with a range for each.', keywords: 'animals, dev', labels: [{ name: 'Mammals', slug: 'mammals' }, { name: 'Reptiles', slug: 'reptiles' }] },
  { slug: 'birds', short: 'Birds of prey and waterbirds, each with where it lives.', seoTitle: 'Birds: Made-up Profiles for Development', seoDescription: 'Made-up profiles of birds of prey and waterbirds for the development server, with a range for each one.', keywords: 'birds, dev', labels: [{ name: 'Birds of Prey', slug: 'birds-of-prey' }] },
];
const POSTS: PostOption[] = [
  { slug: 'dev-baobab', title: 'Dev Baobab (Adansonia digitata)', category: 'plants', label: 'trees' },
  { slug: 'dev-barn-owl', title: 'Dev Barn Owl (Tyto alba)', category: 'birds', label: 'birds-of-prey' },
  { slug: 'dev-lion', title: 'Dev Lion (Panthera leo)', category: 'animals', label: 'mammals' },
  { slug: 'dev-story', title: 'A Dev Story', category: 'posts', label: null },
];
const ANSWER = {
  kind: 'wildlife',
  groups: {
    details: group('Site details', { tagline: 'Made-up animals, plants and birds', description: 'A made-up website for the development server: three posts and three slides.', email: 'hello@wildlife.dev.local', byline: 'Dev Wildlife Editorial Team' }),
    social: group('Social links', { social: [{ name: 'Facebook', href: 'https://www.facebook.com/devwildlife' }, { name: 'YouTube', href: 'https://www.youtube.com/@devwildlife' }] }),
    home: group('Home page', { spotlightSpecies: ['dev-lion', 'dev-barn-owl'], popularPosts: ['dev-baobab', 'dev-lion'] }),
    slides: group('Home page slides', { slides: SLIDES }),
    videos: group('Videos', { videos: VIDEOS }),
    categories: group('Categories and labels', { categories: CATS }),
    mystery: group('Not known here', { x: 1 }),
  },
  options: {
    posts: [...POSTS, { slug: 'Bad Slug', title: 'x' }, { slug: 'no-title' }],
    videos: VIDEO_OPTIONS.videos,
    categories: [{ slug: 'animals', name: 'Animals' }, { slug: 'birds', name: 'Birds' }],
    slides: [{ id: 'africa', image: 'elephants' }, { id: 'serengeti', image: 'lions' }, { id: 'birds', image: 'flamingos' }],
    social: [{ name: 'Facebook', icon: 'facebook' }, { name: 'YouTube', icon: 'youtube' }],
  },
};
const settings = () => asWildSettings(structuredClone(ANSWER))!;
const values = <G extends keyof WildValues>(g: G): WildValues[G] => structuredClone(settings().groups[g]!.values) as WildValues[G];

describe('the settings answer of a "wildlife" website', () => {
  it('reads the six groups, drops an unknown one, and keeps every value as it came', () => {
    const s = settings();
    expect(Object.keys(s.groups)).toEqual([...WILD_GROUPS]);
    for (const g of WILD_GROUPS) {
      expect(s.groups[g]!.rev).toBe(REV);
      expect(s.groups[g]!.values).toEqual(ANSWER.groups[g].values); // form <-> values: what goes back is what came
    }
    expect(s.options.posts.map((p) => p.slug)).toEqual(['dev-baobab', 'dev-barn-owl', 'dev-lion', 'dev-story', 'no-title']);
    expect(s.options.posts.at(-1)).toEqual({ slug: 'no-title', title: 'no-title', category: null, label: null });
    expect(s.options.slides[1]).toEqual({ id: 'serengeti', image: 'lions' });
  });
  it('is not the first website\'s answer, and not anything else', () => {
    for (const bad of [null, [], {}, { groups: {}, options: {} }, { kind: 'mayobe', groups: {}, options: {} }, { kind: 'wildlife', groups: {} }]) expect(asWildSettings(bad)).toBe(null);
  });
  it('a group without a revision is left out; odd values become empty ones, never a crash', () => {
    const s = asWildSettings({ kind: 'wildlife', groups: { details: { values: {}, rev: 'nope' }, slides: group('x', { slides: [{ id: 'a', cta: 'x' }, 5] }), home: group('x', { spotlightSpecies: 'x' }) }, options: {} })!;
    expect(s.groups.details).toBeUndefined();
    expect(s.groups.slides!.values.slides).toEqual([{ id: 'a', alt: '', kicker: '', title: '', text: '', cta: { label: '', href: '' } }]);
    expect(s.groups.home!.values).toEqual({ spotlightSpecies: [], popularPosts: [] });
    expect(s.options).toEqual({ posts: [], videos: [], categories: [], slides: [], social: [] });
  });
  it('reads the save answer', () => {
    expect(asWildSaved({ state: 'published', commit: 'c'.repeat(40), group: 'slides' })).toEqual({ state: 'published', commit: 'c'.repeat(40), group: 'slides' });
    expect(asWildSaved({ state: 'unchanged', group: 'categories' })).toEqual({ state: 'unchanged', group: 'categories' });
    for (const bad of [null, { state: 'published', commit: 'short', group: 'slides' }, { state: 'published', commit: 'c'.repeat(40), group: 'contact' }, { state: 'gone', group: 'home' }]) expect(asWildSaved(bad)).toBe(null);
  });
  it('the featured posts are the home page\'s "Featured species"', () => {
    expect([...featuredSlugs(structuredClone(ANSWER))!]).toEqual(['dev-lion', 'dev-barn-owl']);
    expect(featuredSlugs({ kind: 'mayobe', groups: {}, options: {} })).toBe(null);
    expect(featuredSlugs(null)).toBe(null);
  });
  it('every tab has a name', () => {
    expect(WILD_GROUPS.map((g) => WILD_TEXT.tabs[g])).toEqual(['Site details', 'Social links', 'Home page', 'Hero slides', 'Videos', 'Categories and labels']);
    expect(WILD_TEXT.changes(1)).toBe('1 change not published');
    expect(WILD_TEXT.changes(3)).toBe('3 changes not published');
    expect(WILD_TEXT.removeVideoTitle('Dev Smart Insects')).toBe('Delete "Dev Smart Insects"?');
    expect(WILD_TEXT.slidesHint).toContain('A new slide needs pictures made by the website’s tools.');
  });
});

describe('the rules are the server\'s', () => {
  it('the limits (wildlife-site.js)', () => {
    const lim = (rules: readonly { key: string; min: number; max: number }[]) => Object.fromEntries(rules.map((r) => [r.key, [r.min, r.max]]));
    expect(lim(DETAIL_RULES.filter((r) => r.key !== 'email'))).toEqual({ tagline: [10, 200], description: [50, 300], byline: [2, 80] });
    expect(lim(SLIDE_RULES)).toEqual({ title: [2, 60], kicker: [0, 60], text: [10, 300], alt: [10, 300] });
    expect([CTA_LABEL_RULE.min, CTA_LABEL_RULE.max]).toEqual([2, 40]);
    expect(lim(VIDEO_RULES)).toEqual({ title: [2, 120], description: [0, 600] });
    expect(lim(CATEGORY_RULES)).toEqual({ short: [20, 220], seoTitle: [20, 90], seoDescription: [60, 220], keywords: [0, 400] });
    expect([SPOTLIGHT_MAX, POPULAR_MAX, LABELS_MAX, LABELS_NEW_MAX]).toEqual([5, 6, 20, 5]);
  });
  it('the form refuses nothing the server takes and passes nothing it refuses (the dev values, and bad ones)', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/wildlife-site.js', import.meta.url)))) as {
      checkWildlifeGroup(group: string, input: unknown, live: unknown, ctx?: unknown): { fields: Record<string, string> };
    };
    const live = {
      site: { ...ANSWER.groups.details.values, ...ANSWER.groups.social.values, ...ANSWER.groups.home.values, slides: SLIDES },
      categories: CATS,
      videos: VIDEOS.map((v) => ({ ...v, section: VIDEO_OPTIONS.videos.find((o) => o.id === v.id)!.section })),
    };
    const same = (g: keyof WildValues, edit: (v: any) => void) => {
      const saved = values(g);
      const draft = values(g);
      edit(draft);
      const ours = Object.keys(wildProblems(g, saved as never, draft as never)).sort();
      const theirs = Object.keys(mod.checkWildlifeGroup(g, draft, live, {}).fields).sort();
      expect(ours, `${g}: ${JSON.stringify(theirs)}`).toEqual(theirs);
      return ours;
    };
    expect(same('details', () => {})).toEqual([]);
    expect(same('details', (v) => { v.tagline = 'short'; v.email = 'not an address'; v.byline = 'x'.repeat(81); })).toEqual(['byline', 'email', 'tagline']);
    expect(same('details', (v) => { v.description = `${'A good long description of the website. '.repeat(2)}<b>`; })).toEqual(['description']);
    expect(same('social', (v) => { v.social[0].href = 'http://facebook.com/x'; v.social[1].href = 'https://www.youtube.com/@other'; })).toEqual(['social.0.href']);
    expect(same('social', (v) => { v.social[1].href = ''; })).toEqual(['social.1.href']);
    expect(same('home', (v) => { v.spotlightSpecies = []; v.popularPosts = ['dev-lion', 'dev-lion']; })).toEqual(['popularPosts', 'spotlightSpecies']);
    expect(same('home', (v) => { v.spotlightSpecies = ['a', 'b', 'c', 'd', 'e', 'f']; })).toEqual(['spotlightSpecies']);
    expect(same('home', (v) => { v.popularPosts = ['dev-lion', 'dev-baobab']; })).toEqual([]);
    expect(same('slides', (v) => { v.slides.reverse(); })).toEqual([]);
    expect(same('slides', (v) => { v.slides.reverse(); v.slides[0].title = 'B'; v.slides[2].cta.href = 'animals/'; v.slides[1].cta.label = ''; v.slides[1].kicker = ''; }))
      .toEqual(['slides.0.title', 'slides.1.cta.label', 'slides.2.cta.href']);
    expect(same('slides', (v) => { v.slides[0].cta.href = '/animals/mammals/dev-lion/'; v.slides[1].cta.href = '//evil.example/'; v.slides[2].cta.href = 'https://example.org/a b'; }))
      .toEqual(['slides.1.cta.href', 'slides.2.cta.href']);
    expect(same('videos', (v) => { v.videos[1].title = 'x'; v.videos[2].description = 'y'.repeat(601); v.videos[0].description = ''; })).toEqual(['videos.1.title', 'videos.2.description']);
    expect(same('categories', (v) => { v.categories[0].seoTitle = 'Too short'; v.categories[1].keywords = ''; v.categories[1].short = 'x'.repeat(221); }))
      .toEqual(['categories.0.seoTitle', 'categories.1.short']);
    expect(same('categories', (v) => { v.categories[0].labels.push({ name: 'Marine Mammals' }); })).toEqual([]);
    expect(same('categories', (v) => { for (const n of ['One A', 'Two B', 'Three C']) v.categories[0].labels.push({ name: n }); for (const n of ['Four D', 'Five E', 'Six F']) v.categories[1].labels.push({ name: n }); }))
      .toEqual(['categories.1.labels']);
  });
  it('a value that is as the website has it is never judged, whatever today\'s rules say', () => {
    const saved = values('details');
    saved.tagline = 'old';
    expect(wildProblems('details', saved, structuredClone(saved))).toEqual({});
    expect(wildProblems('details', saved, { ...saved, tagline: 'old ' })).toHaveProperty('tagline');
  });
  it('counts a text as the server does: tidied', () => {
    expect(countOf('  two   words \n')).toBe(9);
    expect(countOf('ﬁre')).toBe(4); // NFKC
    expect(countOf('🦁🦁')).toBe(2);
    expect(textProblem('Title', 'A', 2, 60)).toBe('Title needs at least 2 characters.');
    expect(textProblem('Title', '', 1, 60)).toBe('Title is required.');
    expect(textProblem('Title', 'x'.repeat(61), 2, 60)).toBe('Title can have at most 60 characters.');
    expect(textProblem('Title', 'a <b>', 2, 60)).toBe('Title cannot hold < or >.');
    expect(textProblem('Title', 'a\u200Bb', 2, 60)).toBe('Title has hidden characters.');
    expect(textProblem('Small heading', '', 0, 60)).toBe('');
  });
  it('addresses', () => {
    expect(webAddressOk('https://www.facebook.com/devwildlife', 200)).toBe(true);
    for (const bad of ['', 'http://x.org', 'https://localhost/x', 'https://user@x.org/', 'https://x.org:8443/', 'https://x.org/a b', `https://x.org/${'a'.repeat(200)}`]) expect(webAddressOk(bad, 200), bad).toBe(false);
    for (const ok of ['/', '/birds/', '/animals/mammals/dev-lion/', '/videos/#shorts', 'https://www.youtube.com/watch?v=abc']) expect(slideAddressOk(ok), ok).toBe(true);
    for (const bad of ['', 'birds/', '//evil.example/', '/a b/', '/a?b=1', `/${'a'.repeat(200)}`, 'javascript:alert(1)']) expect(slideAddressOk(bad), bad).toBe(false);
  });
});

describe('how many changes a form holds', () => {
  it('none when nothing changed, in every group', () => {
    for (const g of WILD_GROUPS) expect(wildChanges(g, values(g) as never, values(g) as never), g).toBe(0);
  });
  it('details and home: one per value', () => {
    const d = values('details');
    expect(wildChanges('details', values('details'), { ...d, tagline: 'Another tagline for it', byline: 'Someone' })).toBe(2);
    const h = values('home');
    expect(wildChanges('home', values('home'), { ...h, spotlightSpecies: ['dev-barn-owl', 'dev-lion'] })).toBe(1);
  });
  it('social: one per link', () => {
    const s = values('social');
    s.social[1].href = 'https://www.youtube.com/@other';
    expect(wildChanges('social', values('social'), s)).toBe(1);
  });
  it('slides: one per changed text, one for a new order', () => {
    const s = values('slides');
    s.slides = moved(s.slides, 0, 1);
    expect(wildChanges('slides', values('slides'), s)).toBe(1);
    s.slides[0].title = 'Savanna';
    s.slides[0].cta.href = '/birds/';
    s.slides[2].alt = 'Another description of the picture';
    expect(wildChanges('slides', values('slides'), s)).toBe(4);
  });
  it('videos: a text, the featured mark, a video taken off, a new order', () => {
    let v = values('videos');
    v.videos = featureVideo(v.videos, 'd1', true); // d2 loses the mark, d1 gains it
    expect(wildChanges('videos', values('videos'), v)).toBe(2);
    v = values('videos');
    v.videos = v.videos.filter((x) => x.id !== 'd1');
    expect(wildChanges('videos', values('videos'), v)).toBe(1); // taken off; the others kept their order
    v = values('videos');
    v.videos = moveVideo(v.videos, 'd2', -1, VIDEO_OPTIONS);
    v.videos[0].title = 'Dev Hyena';
    expect(wildChanges('videos', values('videos'), v)).toBe(2);
  });
  it('categories: one per text and one per new label', () => {
    const c = values('categories');
    c.categories[0].seoTitle = 'Animals: Profiles of Mammals and Reptiles';
    c.categories[1].labels.push({ name: 'Waterbirds' }, { name: 'Songbirds' });
    expect(wildChanges('categories', values('categories'), c)).toBe(3);
  });
});

describe('length ratings of the search fields', () => {
  it('SEO title: short under 30, good to 60, long to 70, then too long', () => {
    expect([0, 29, 30, 60, 61, 70, 71].map((n) => lengthRating('seoTitle', n))).toEqual(['short', 'short', 'good', 'good', 'long', 'long', 'over']);
  });
  it('meta description: under 120, to 160, to 180', () => {
    expect([119, 120, 160, 161, 180, 181].map((n) => lengthRating('seoDescription', n))).toEqual(['short', 'good', 'good', 'long', 'long', 'over']);
  });
  it('short description: under 40, to 160, to 180', () => {
    expect([39, 40, 160, 161, 180, 181].map((n) => lengthRating('short', n))).toEqual(['short', 'good', 'good', 'long', 'long', 'over']);
  });
  it('every rating is a word', () => {
    expect(RATING_TEXT).toEqual({ short: 'Short', good: 'Good', long: 'Long', over: 'Too long' });
  });
  it('the search preview: the title, the address without https, the description, each cut where a result is cut', () => {
    expect(searchPreview(CATS[0], 'https://www.wildlifeuniverse.org')).toEqual({ title: CATS[0].seoTitle, address: 'www.wildlifeuniverse.org/animals/', description: CATS[0].seoDescription });
    const long = searchPreview({ slug: 'birds', seoTitle: 'T'.repeat(90), seoDescription: 'D'.repeat(220) }, 'https://www.wildlifeuniverse.org');
    expect([...long.title]).toHaveLength(70);
    expect(long.title.endsWith('…')).toBe(true);
    expect([...long.description]).toHaveLength(180);
    expect(searchPreview({ slug: 'x', seoTitle: ' ', seoDescription: '' }, 'not an address')).toEqual({ title: 'No title yet', address: 'not an address/x/', description: 'No description yet.' });
  });
});

describe('posts: the picker and the address', () => {
  it('finds by title or slug, every word, without the chosen ones', () => {
    expect(findPosts(POSTS, '').map((p) => p.slug)).toEqual(['dev-baobab', 'dev-barn-owl', 'dev-lion', 'dev-story']);
    expect(findPosts(POSTS, 'LION').map((p) => p.slug)).toEqual(['dev-lion']);
    expect(findPosts(POSTS, 'tyto').map((p) => p.slug)).toEqual(['dev-barn-owl']);
    expect(findPosts(POSTS, 'dev owl').map((p) => p.slug)).toEqual(['dev-barn-owl']);
    expect(findPosts(POSTS, 'barn-owl').map((p) => p.slug)).toEqual(['dev-barn-owl']);
    expect(findPosts(POSTS, 'dev', ['dev-lion', 'dev-baobab']).map((p) => p.slug)).toEqual(['dev-barn-owl', 'dev-story']);
    expect(findPosts(POSTS, 'dev', [], 2)).toHaveLength(2);
    expect(findPosts(POSTS, 'zebra')).toEqual([]);
  });
  it('the path of a post: with its label, without one, and none without a category', () => {
    expect(postPath(POSTS[2])).toBe('/animals/mammals/dev-lion/');
    expect(postPath(POSTS[3])).toBe('/posts/dev-story/');
    expect(postPath({ slug: 'x', category: null, label: 'y' })).toBe(null);
    for (const p of POSTS) expect(slideAddressOk(postPath(p)!), p.slug).toBe(true); // what the picker fills is an address a slide takes
    expect(postTitle(POSTS, 'dev-lion')).toBe('Dev Lion (Panthera leo)');
    expect(postTitle(POSTS, 'gone-post')).toBe('gone-post');
  });
});

describe('lists', () => {
  it('moves one place up or down and stops at the ends', () => {
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moved(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
    const list = ['a', 'b'];
    expect(moved(list, 0, 1)).not.toBe(list);
    expect(list).toEqual(['a', 'b']);
  });
  it('videos sit under Shorts, then Documentaries, in the form\'s order', () => {
    const sec = videoSections(VIDEOS, VIDEO_OPTIONS);
    expect(sec.map((s) => [s.name, s.videos.map((v) => v.id)])).toEqual([['Shorts', ['s1']], ['Documentaries', ['d1', 'd2']]]);
    expect(videoSections([VIDEOS[2], VIDEOS[0]], { videos: [...VIDEO_OPTIONS.videos, { id: 'x', provider: 'vimeo', section: 'clips', videoId: '1' }] }).map((s) => s.name)).toEqual(['Shorts', 'Documentaries']);
    expect(sectionName('clips')).toBe('Clips');
    expect(sectionName('')).toBe('Other videos');
    expect(['youtube', 'tiktok', 'vimeo', 'other', ''].map(providerName)).toEqual(['YouTube', 'TikTok', 'Vimeo', 'other', 'Video']);
  });
  it('a video moves among the videos of its section only', () => {
    expect(moveVideo(VIDEOS, 'd2', -1, VIDEO_OPTIONS).map((v) => v.id)).toEqual(['s1', 'd2', 'd1']);
    expect(moveVideo(VIDEOS, 'd1', -1, VIDEO_OPTIONS).map((v) => v.id)).toEqual(['s1', 'd1', 'd2']); // first of its section: stays
    expect(moveVideo(VIDEOS, 's1', 1, VIDEO_OPTIONS).map((v) => v.id)).toEqual(['s1', 'd1', 'd2']); // alone in its section
    const mixed = [VIDEOS[1], VIDEOS[0], VIDEOS[2]];
    expect(moveVideo(mixed, 'd1', 1, VIDEO_OPTIONS).map((v) => v.id)).toEqual(['d2', 's1', 'd1']); // the short keeps its place
  });
  it('the last video of a section cannot be removed', () => {
    expect(canRemoveVideo(VIDEOS, 's1', VIDEO_OPTIONS)).toBe(false);
    expect(canRemoveVideo(VIDEOS, 'd1', VIDEO_OPTIONS)).toBe(true);
    expect(canRemoveVideo(VIDEOS.filter((v) => v.id !== 'd2'), 'd1', VIDEO_OPTIONS)).toBe(false);
  });
  it('only a documentary can be featured, and only one at a time', () => {
    expect(canFeature('d1', VIDEO_OPTIONS)).toBe(true);
    expect(canFeature('s1', VIDEO_OPTIONS)).toBe(false);
    expect(featureVideo(VIDEOS, 'd1', true).filter((v) => v.featured).map((v) => v.id)).toEqual(['d1']);
    expect(featureVideo(VIDEOS, 'd2', false).filter((v) => v.featured)).toEqual([]);
    expect(featureVideo(VIDEOS, 'd1', false).filter((v) => v.featured).map((v) => v.id)).toEqual(['d2']); // turning one off leaves the other
  });
});

describe('labels', () => {
  it('the address of a label is made as the website makes it', async () => {
    const mod = (await import(fileURLToPath(new URL('../site/cms-worker/src/wildlife.js', import.meta.url)))) as { labelSlugOf(name: string): string };
    for (const n of ['Birds of Prey', 'Marine Mammals', "Darwin's Finches", 'Big & Small', 'IUCN Red List', 'A  B']) expect(labelSlug(n), n).toBe(mod.labelSlugOf(n));
  });
  it('says why a name cannot be added', () => {
    const labels = CATS[0].labels;
    expect(labelProblem('Marine Mammals', labels)).toBe('');
    expect(labelProblem('  Marine   Mammals ', labels)).toBe('');
    expect(labelProblem('M', labels)).toMatch(/2 to 40/);
    expect(labelProblem('x'.repeat(41), labels)).toMatch(/2 to 40/);
    expect(labelProblem('Fish!', labels)).toMatch(/2 to 40/);
    expect(labelProblem('mammals', labels)).toMatch(/already has a label/);
    expect(labelProblem('MAMMALS', labels)).toMatch(/already has a label/);
    expect(labelProblem("''", labels)).toMatch(/web address/);
    expect(labelProblem('Fish', [...labels, { name: 'Fish' }])).toMatch(/already has a label/);
    expect(labelProblem('New One', Array.from({ length: 20 }, (_, i) => ({ name: `L ${i}`, slug: `l-${i}` })))).toMatch(/at most 20/);
    expect(labelProblem('Sixth', [...labels, ...['One A', 'Two B', 'Three C', 'Four D', 'Five E'].map((name) => ({ name }))])).toMatch(/at most 5 new/);
    expect(labelProblem('Sixth', labels, 5)).toMatch(/at most 5 new/);
    expect(labelProblem('Fifth', labels, 4)).toBe('');
  });
});
