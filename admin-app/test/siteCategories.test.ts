// Categories and labels of the first website (src/renderer/lib/siteCategories.ts): the answers, the form, what a save sends,
// what counts as a change, and the text rules, which must be the server's own (site/cms-worker/src/categories-schema.js).
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES_TEXT, DEFAULT_LIMITS, asCategoriesGroup, asCategoriesSaved, asValues, formOf, valuesOf, categoryChanges, changedPlaces, categoryProblems, newLabelProblems,
  newLabel, labelSlug, pathOf, addrOf, countLine, textProblem, lengthOf, slugsOf, type CategoryValues,
} from '../src/renderer/lib/siteCategories';

const REV = 'a'.repeat(32);
const D = (what: string) => `Plain guides about ${what}, checked and kept up to date.`;
const VALUES: CategoryValues = { categories: [
  { slug: 'educational', name: 'Educational', description: D('study'), labels: [
    { slug: 'study-tips', name: 'Study Tips', description: D('study tips'), sections: [] },
    { slug: 'past-papers', name: 'Examination Past Papers', short: 'Past Papers', description: D('past papers'), sections: [
      { slug: 'form-four', name: 'Form Four', short: 'Form 4', description: D('form four papers') },
      { slug: 'form-six', name: 'Form Six', description: D('form six papers') },
    ] },
  ] },
  { slug: 'world-histories', name: 'World Histories', description: D('history'), labels: [] },
] };
const answer = (more: Record<string, unknown> = {}) => ({ groups: { categories: { label: 'Categories and labels', stepUp: false, rev: REV, values: VALUES, limits: DEFAULT_LIMITS, counts: { educational: 12, 'educational/study-tips': 1 }, ...more } }, options: {} });
const theirs = () => import(fileURLToPath(new URL('../site/cms-worker/src/categories-schema.js', import.meta.url))) as Promise<{
  CATEGORY_LIMITS: typeof DEFAULT_LIMITS; labelSlug(name: string): string;
  checkCategories(input: unknown, list: unknown, ctx?: unknown): { texts: { addr: string; key: string; value: string }[]; labels: { category: string; entry: { name: string; slug: string; description: string } }[]; fields: Record<string, string> };
}>;

describe('the answers', () => {
  it('reads the group: values, revision, limits and the article counts', () => {
    const g = asCategoriesGroup(answer())!;
    expect(g.rev).toBe(REV);
    expect(g.values).toEqual(VALUES);
    expect(g.limits).toEqual(DEFAULT_LIMITS);
    expect(g.counts).toEqual({ educational: 12, 'educational/study-tips': 1 });
  });
  it('a server that does not offer the group (another role, an older server) gives none; odd parts fall back', () => {
    for (const bad of [null, {}, { groups: {} }, { groups: { categories: { values: VALUES } } }, { groups: { categories: { rev: 'nope', values: VALUES } } }, { groups: { categories: { rev: REV, values: {} } } }]) expect(asCategoriesGroup(bad)).toBe(null);
    const g = asCategoriesGroup(answer({ limits: { description: [9, 2], labelsPerCategory: -1 }, counts: { educational: 'many', '../x': 3, 'world-histories': 0, 'educational/study-tips': 4 } }))!;
    expect(g.limits).toEqual(DEFAULT_LIMITS);
    expect(g.counts).toEqual({ 'educational/study-tips': 4 });
  });
  it('an entry without an address is left out, and a short name is kept only where there is one', () => {
    const v = asValues({ categories: [{ slug: 'a', name: 'A', description: 'x', labels: [{ name: 'No slug' }, { slug: 'b', name: 'B', description: 'y', short: 'Bee', sections: [{ slug: 'Bad Slug' }, { slug: 'c' }] }] }, 'x', { name: 'none' }] })!;
    expect(v.categories).toHaveLength(1);
    expect(v.categories[0].labels).toEqual([{ slug: 'b', name: 'B', description: 'y', short: 'Bee', sections: [{ slug: 'c', name: 'c', description: '' }] }]);
    expect(asValues({ categories: 'x' })).toBe(null);
  });
  it('the save answer: unchanged, or published with the names of the new labels', () => {
    expect(asCategoriesSaved({ state: 'unchanged', group: 'categories' })).toEqual({ state: 'unchanged' });
    expect(asCategoriesSaved({ state: 'published', commit: 'c'.repeat(40), group: 'categories', added: [{ category: 'educational', slug: 'exam-tips', name: 'Exam Tips' }, 'x'] })).toEqual({ state: 'published', commit: 'c'.repeat(40), added: ['Exam Tips'] });
    for (const bad of [null, { state: 'published', group: 'categories' }, { state: 'published', commit: 'c'.repeat(40), group: 'details' }, { state: 'gone', group: 'categories' }]) expect(asCategoriesSaved(bad)).toBe(null);
  });
});

describe('addresses and counts', () => {
  it('the address a new label will get is the server\'s own rule', async () => {
    const mod = await theirs();
    for (const name of ['Exam Tips', '  Study   &  Revision ', 'Café Économie', 'A-Level (2027)', 'ＦＵＬＬ width', '!!!', '', 'Q&A']) expect(labelSlug(name), name).toBe(mod.labelSlug(name));
    expect(labelSlug('Study & Revision')).toBe('study-and-revision');
    expect(labelSlug('!!!')).toBe('');
  });
  it('the limits used before the server answers are the server\'s', async () => {
    expect(DEFAULT_LIMITS).toEqual(JSON.parse(JSON.stringify((await theirs()).CATEGORY_LIMITS)));
  });
  it('where a page is, and how many articles it has', () => {
    expect(pathOf('educational')).toBe('/category/educational/');
    expect(pathOf('educational', 'past-papers', 'form-four')).toBe('/category/educational/past-papers/form-four/');
    expect(addrOf('educational', 'study-tips')).toBe('educational/study-tips');
    const counts = { educational: 1234, 'educational/study-tips': 1 };
    expect(countLine(counts, 'educational')).toBe('1,234 articles');
    expect(countLine(counts, 'educational/study-tips')).toBe('1 article');
    expect(countLine(counts, 'world-histories')).toBe('Not shown yet: no articles');
    expect(countLine(counts, 'toString')).toBe(CATEGORIES_TEXT.notShown);
  });
});

describe('the form', () => {
  it('starts as a copy, and nothing has changed', () => {
    const form = formOf(VALUES);
    expect(form).toEqual(VALUES);
    expect(form).not.toBe(VALUES);
    expect(categoryChanges(VALUES, form)).toBe(0);
    expect(changedPlaces(VALUES, form).size).toBe(0);
    expect(categoryProblems(VALUES, form)).toEqual({});
  });
  it('counts each changed text and each new label, and names the places', () => {
    const form = formOf(VALUES);
    form.categories[0].description = D('learning');
    form.categories[0].labels[1].short = 'Papers';
    form.categories[0].labels[1].sections[0].description = D('the form four papers');
    form.categories[1].labels.push(newLabel('  Ancient   Egypt ', `  ${D('ancient Egypt')}  `));
    expect(categoryChanges(VALUES, form)).toBe(4);
    expect([...changedPlaces(VALUES, form)].sort()).toEqual(['categories.0', 'categories.0.labels.1', 'categories.0.labels.1.sections.0', 'categories.1.labels.0']);
    expect(form.categories[1].labels[0]).toEqual({ name: 'Ancient Egypt', description: D('ancient Egypt'), sections: [] });
    // typed back: no change
    form.categories[0].description = VALUES.categories[0].description;
    expect(categoryChanges(VALUES, form)).toBe(3);
  });
  it('what a save sends: every entry by its address, a short name only where there is one, a new label as name and description', () => {
    const form = formOf(VALUES);
    form.categories[1].labels.push(newLabel('Ancient Egypt', D('ancient Egypt')));
    const sent = valuesOf(form) as { categories: { slug: string; labels: Record<string, unknown>[] }[] };
    expect(sent.categories.map((c) => c.slug)).toEqual(['educational', 'world-histories']);
    expect(Object.keys(sent.categories[0])).toEqual(['slug', 'description', 'labels']); // never a name
    expect(sent.categories[0].labels[0]).toEqual({ slug: 'study-tips', description: D('study tips'), sections: [] });
    expect(sent.categories[0].labels[1]).toEqual({ slug: 'past-papers', description: D('past papers'), short: 'Past Papers', sections: [
      { slug: 'form-four', description: D('form four papers'), short: 'Form 4' }, { slug: 'form-six', description: D('form six papers') },
    ] });
    expect(sent.categories[1].labels).toEqual([{ name: 'Ancient Egypt', description: D('ancient Egypt') }]);
  });
  it('the server reads what the form sends as exactly these changes', async () => {
    const { checkCategories } = await theirs();
    const file = structuredClone(VALUES.categories).map((c) => ({ ...c, image: 'assets/img/topics/x.webp' }));
    const form = formOf(VALUES);
    expect(checkCategories(valuesOf(form), file)).toEqual({ texts: [], labels: [], fields: {} });
    form.categories[0].labels[1].sections[0].short = 'F4';
    form.categories[0].labels[0].description = D('better study tips');
    form.categories[1].labels.push(newLabel('Ancient Egypt', D('ancient Egypt')));
    const out = checkCategories(valuesOf(form), file);
    expect(out.fields).toEqual({});
    expect(out.texts).toEqual([
      { addr: 'educational/study-tips', key: 'description', value: D('better study tips') },
      { addr: 'educational/past-papers/form-four', key: 'short', value: 'F4' },
    ]);
    expect(out.labels).toEqual([{ category: 'world-histories', entry: { name: 'Ancient Egypt', slug: labelSlug('Ancient Egypt'), description: D('ancient Egypt') } }]);
    expect(out.texts.length + out.labels.length).toBe(categoryChanges(VALUES, form));
  });
});

describe('the rules shown before a save', () => {
  it('a text: its length as the server counts it, no < or >, no hidden characters', () => {
    expect(lengthOf('  two   words ')).toBe(9);
    expect(textProblem('description', 'Too short')).toBe('Description needs at least 20 characters.');
    expect(textProblem('description', 'x'.repeat(201))).toBe('Description can have at most 200 characters.');
    expect(textProblem('description', `${D('study')} <b>`)).toBe('Description cannot hold < or >.');
    expect(textProblem('description', `${D('study')}\u200b`)).toBe('Description has hidden characters.');
    expect(textProblem('short', 'A')).toBe('Short name needs at least 2 characters.');
    expect(textProblem('name', 'x'.repeat(41))).toBe('Name can have at most 40 characters.');
    expect(textProblem('description', D('study'))).toBe('');
  });
  it('the app and the server refuse the same texts, at the same places', async () => {
    const { checkCategories } = await theirs();
    const form = formOf(VALUES);
    form.categories[0].description = 'Short';
    form.categories[0].labels[1].short = 'x'.repeat(25);
    form.categories[0].labels[1].sections[1].description = `${D('six')} <i>`;
    const mine = categoryProblems(VALUES, form);
    expect(mine).toEqual(checkCategories(valuesOf(form), VALUES.categories).fields);
    expect(Object.keys(mine).sort()).toEqual(['categories.0.description', 'categories.0.labels.1.sections.1.description', 'categories.0.labels.1.short']);
  });
  it('a text that is as the website has it is never judged, however short', () => {
    const odd: CategoryValues = { categories: [{ slug: 'a', name: 'A', description: 'tiny', labels: [] }] };
    expect(categoryProblems(odd, formOf(odd))).toEqual({});
  });
  it('a new label: name, description, an address of its own, and the limits', () => {
    const form = formOf(VALUES);
    const ok = D('exam tips');
    expect(newLabelProblems('Exam Tips', ok, form, 0)).toEqual({});
    expect(newLabelProblems('E', 'short', form, 0)).toEqual({ name: 'Name needs at least 2 characters.', description: 'Description needs at least 20 characters.' });
    expect(newLabelProblems('!!!', ok, form, 0).name).toBe('Name needs letters or numbers.');
    expect(newLabelProblems('study tips', ok, form, 0).name).toBe('This category already has a label with that name.');
    expect(newLabelProblems('Form Four', ok, form, 1).name).toBe('That name is already used on the site.'); // a section elsewhere has the address
    expect(newLabelProblems('Educational', ok, form, 1).name).toBe('That name is already used on the site.');
    expect(newLabelProblems('Page', ok, form, 1).name).toBe('That name cannot be used: the site keeps its address for itself.');
    // a label already waiting in the form holds its address too
    form.categories[1].labels.push(newLabel('Ancient Egypt', ok));
    expect(newLabelProblems('Ancient  Egypt', ok, form, 1).name).toBe('This category already has a label with that name.');
    expect(newLabelProblems('Ancient-Egypt', ok, form, 0).name).toBe('That name is already used on the site.');
    expect(slugsOf(form).has('ancient-egypt')).toBe(true);
  });
  it('at most five new labels a save and twelve labels a category', () => {
    const form = formOf(VALUES);
    for (let n = 1; n <= 5; n++) {
      expect(newLabelProblems(`Topic ${n}`, D(`topic ${n}`), form, 1)).toEqual({});
      form.categories[1].labels.push(newLabel(`Topic ${n}`, D(`topic ${n}`)));
    }
    expect(newLabelProblems('Topic 6', D('topic 6'), form, 1).name).toBe('Add at most 5 labels at a time. Save these first.');
    expect(categoryProblems(VALUES, form)).toEqual({});
    form.categories[1].labels.push(newLabel('Topic 6', D('topic 6')));
    expect(categoryProblems(VALUES, form).categories).toBe('Add at most 5 labels at a time.');
    const full: CategoryValues = { categories: [{ slug: 'a', name: 'A', description: D('a'), labels: Array.from({ length: 12 }, (_x, n) => ({ slug: `l-${n}`, name: `L ${n}`, description: D(`l ${n}`), sections: [] })) }] };
    expect(newLabelProblems('One More', D('one more'), formOf(full), 0).name).toBe('A category can have at most 12 labels.');
  });
  it('the sentences', () => {
    expect(CATEGORIES_TEXT.changes(1)).toBe('1 change not published');
    expect(CATEGORIES_TEXT.changes(3)).toBe('3 changes not published');
    expect(CATEGORIES_TEXT.willBe('/category/a/b/')).toBe('Its address will be /category/a/b/');
    expect(CATEGORIES_TEXT.added(['Exam Tips'])).toBe('The label Exam Tips was added.');
    expect(CATEGORIES_TEXT.added(['A', 'B'])).toBe('2 labels were added: A, B.');
  });
});
