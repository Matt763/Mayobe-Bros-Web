import { describe, it, expect } from 'vitest';
import { commandsFor, rank, grouped, normalize, type Command, type PaletteActions } from '../src/renderer/lib/palette';
import { PAGES, BUILT, type Page } from '../src/renderer/lib/pages';
import type { Me } from '../src/renderer/lib/forms';
import type { PostRow } from '../src/renderer/lib/posts';

const setup = { password: true, totp: true, totpRequired: true, recoveryAcked: true, profile: true };
const person = (role: string, name = 'Pili Publisher'): Me => ({ id: 1, email: 'a@x.co', name, role, setup, profile: null });
const ALL = new Set<Page>(PAGES);

const row = (p: Partial<PostRow>): PostRow => ({
  slug: 's', title: 'T', url: null, status: 'live', category: null, label: null, date: null, author: null, readOnly: false, ...p,
});

const ROWS: PostRow[] = [
  row({ slug: 'eleve-guide', title: 'Eleve guide for Form Four', status: 'live' }),
  row({ slug: 'my-draft', title: 'My own draft', status: 'draft', author: 'Pili Publisher', draftId: 'd1' }),
  row({ slug: 'their-draft', title: 'Someone else draft', status: 'draft', author: 'Asha Admin', draftId: 'd2' }),
  row({ slug: 'nobody-draft', title: 'Draft with no author', status: 'draft', author: null, draftId: 'd3' }),
  row({ slug: 'necta-csee-results-2025', title: 'NECTA CSEE RESULTS 2025', status: 'live', label: 'results', readOnly: true }),
];

/** Runs every command and records what it asked for. */
function spy() {
  const log: string[] = [];
  const act: PaletteActions = {
    open: (p) => log.push(`open:${p}`),
    edit: (r) => log.push(`edit:${r.slug}`),
    newPost: () => log.push('new'),
    setTheme: (p) => log.push(`theme:${p}`),
    visitSite: () => log.push('visit'),
    signOut: () => log.push('signout'),
    shortcuts: () => log.push('shortcuts'),
  };
  return { log, act };
}
const runAll = (cmds: Command[]) => cmds.forEach((c) => c.run());

describe('commandsFor: who sees what', () => {
  it('a publisher: no command opens Team, Activity or AdSense readiness, even with every screen built', () => {
    const { log, act } = spy();
    const cmds = commandsFor(person('publisher'), ROWS, act, ALL);
    runAll(cmds);
    for (const p of ['team', 'activity', 'settings', 'readiness']) expect(log).not.toContain(`open:${p}`);
    expect(cmds.map((c) => c.label)).not.toContain('Team');
  });

  it("a publisher: every draft the server sent is listed, whatever name it carries (the server sends only their own)", () => {
    const { log, act } = spy();
    // what GET /v1/posts sends a publisher: published posts and their own drafts (filtered by author id on the server)
    const theirs = ROWS.filter((r) => r.slug !== 'their-draft');
    const renamed = theirs.map((r) => (r.slug === 'my-draft' ? { ...r, author: 'Pili Old Name' } : r));
    const cmds = commandsFor(person('publisher'), renamed, act, ALL);
    runAll(cmds);
    expect(log).toContain('edit:eleve-guide');
    expect(log).toContain('edit:my-draft');
    expect(log).toContain('edit:nobody-draft');
    expect(cmds.some((c) => c.label.includes('Someone else'))).toBe(false);
  });

  it('owner and admin: every post they may open; read-only rows are not offered (they cannot be opened)', () => {
    for (const role of ['owner', 'admin']) {
      const { log, act } = spy();
      runAll(commandsFor(person(role, 'Mclean'), ROWS, act, ALL));
      expect(log).toEqual(expect.arrayContaining(['edit:eleve-guide', 'edit:my-draft', 'edit:their-draft', 'edit:nobody-draft']));
      expect(log).not.toContain('edit:necta-csee-results-2025');
    }
  });

  it('"Go to" follows the menu: only screens that exist, and the owner gets Team', () => {
    const { log, act } = spy();
    const cmds = commandsFor(person('owner', 'Mclean'), [], act);
    runAll(cmds.filter((c) => c.group === 'Go to'));
    const opened = log.map((l) => l.replace('open:', ''));
    for (const p of opened) expect(BUILT.has(p as Page), p).toBe(true);
    expect(opened).toContain('team');
    // a page built later (Dashboard, Calendar...) appears by itself once it is in BUILT
    const later = commandsFor(person('owner', 'Mclean'), [], act, ALL).filter((c) => c.group === 'Go to').map((c) => c.label);
    expect(later).toContain('Dashboard');
  });

  it('the actions: New post, the three themes, Visit site, Keyboard shortcuts, Sign out', () => {
    const { log, act } = spy();
    const cmds = commandsFor(person('admin', 'A'), [], act);
    const actions = cmds.filter((c) => c.group === 'Actions');
    expect(actions.map((c) => c.label)).toEqual(['New post', 'Light theme', 'Dark theme', 'System theme', 'Visit site', 'Keyboard shortcuts', 'Sign out']);
    runAll(actions);
    expect(log).toEqual(['new', 'theme:light', 'theme:dark', 'theme:system', 'visit', 'shortcuts', 'signout']);
  });

  // Two websites: the palette is of the website being worked on. A screen that website does not have is not offered, and
  // nothing in it (not even a search word) names another website.
  it('on a website that only has posts and its audience: no Calendar, Quality, Comments or Pages, and no word of the other website', () => {
    const wild = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', role: 'admin' as const, features: ['posts', 'audience'] };
    const { act } = spy();
    const cmds = commandsFor(person('admin', 'A'), [], act, ALL, wild);
    const go = cmds.filter((c) => c.group === 'Go to').map((c) => c.id);
    for (const gone of ['go-calendar', 'go-quality', 'go-comments', 'go-pages', 'go-site', 'go-readiness']) expect(go, gone).not.toContain(gone);
    expect(go).toContain('go-posts');
    expect(go).toContain('go-stats');
    expect(JSON.stringify(cmds.map((c) => [c.label, c.keywords]))).not.toMatch(/mayobe/i);
    expect(cmds.find((c) => c.id === 'act-site')?.keywords).toContain('wildlifeuniverse.org');
    // with no website given (a server with one website): everything, as before
    const one = commandsFor(person('admin', 'A'), [], act, ALL);
    expect(one.filter((c) => c.group === 'Go to').map((c) => c.id)).toContain('go-calendar');
    expect(one.find((c) => c.id === 'act-site')?.keywords).toContain('mayobebros.com');
  });

  it('nobody signed in: no commands', () => {
    expect(commandsFor(null, ROWS, spy().act)).toEqual([]);
  });

  it('every id is unique (the listbox options take them)', () => {
    const cmds = commandsFor(person('owner', 'M'), [...ROWS, row({ slug: 'eleve-guide', title: 'Same slug, a draft', status: 'draft', draftId: 'd9' })], spy().act, ALL);
    expect(new Set(cmds.map((c) => c.id)).size).toBe(cmds.length);
  });
});

describe('rank', () => {
  const cmds = () => commandsFor(person('owner', 'M'), ROWS, spy().act);

  it('a word that starts with the query beats one that holds it inside: "pos" puts Posts before New post', () => {
    const got = rank(cmds(), 'pos').map((c) => c.label);
    expect(got.indexOf('Posts')).toBeGreaterThanOrEqual(0);
    expect(got.indexOf('Posts')).toBeLessThan(got.indexOf('New post'));
  });

  it('case and accents are ignored: "élève" finds "Eleve guide"', () => {
    expect(rank(cmds(), 'élève').map((c) => c.label)).toContain('Eleve guide for Form Four');
    expect(rank(cmds(), 'ELEVE').map((c) => c.label)).toContain('Eleve guide for Form Four');
  });

  it('every word of the query must match; at most 8 results; nothing for a query that matches nothing', () => {
    expect(rank(cmds(), 'own draft').map((c) => c.label)).toEqual(['My own draft']);
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, label: `Post number ${i}`, group: 'Posts' as const, run: () => {} }));
    expect(rank(many, 'post')).toHaveLength(8);
    expect(rank(many, 'post', 3)).toHaveLength(3);
    expect(rank(cmds(), 'zzzqqq')).toEqual([]);
  });

  it('the slug is a keyword: a post is found by its address', () => {
    expect(rank(cmds(), 'my-draft').map((c) => c.label)).toContain('My own draft');
  });

  it('an empty query: the first commands in their order (Go to first)', () => {
    const got = rank(cmds(), '  ');
    expect(got.length).toBeLessThanOrEqual(8);
    expect(got[0].group).toBe('Go to');
  });

  it('normalize drops accents and case', () => {
    expect(normalize('Élève ÇA')).toBe('eleve ca');
  });
});

describe('grouped: what the listbox shows', () => {
  it('results under their group headings; the order inside a group is the rank order; groups in order of their best result', () => {
    const list = rank(commandsFor(person('owner', 'M'), ROWS, spy().act), 'pos');
    const g = grouped(list);
    expect(g.flatMap((x) => x.items)).toHaveLength(list.length);
    expect(g[0].items[0]).toBe(list[0]);
    expect(new Set(g.map((x) => x.group)).size).toBe(g.length);
  });
});
