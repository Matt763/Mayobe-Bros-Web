import { describe, it, expect } from 'vitest';
import { asReactions, reactionsOff, REACTION_KINDS, REACTION_TEXT } from '../src/renderer/lib/wildReactions';
import { asRedList, redListLine, redListFailure } from '../src/renderer/lib/wildlife';

const f = (n: number) => ({ comments: n, like: n + 1, amazed: n + 2, sad: n + 3, angry: n + 4 });

describe('readers\' reactions', () => {
  it('reads the totals and the posts in the order given', () => {
    const r = asReactions({ totals: f(10), posts: [{ slug: 'dev-lion', title: 'Dev Lion', url: 'https://www.wildlifeuniverse.org/animals/mammals/dev-lion/', ...f(3) }, { slug: 'b-post', title: '', url: null, ...f(0) }] });
    expect(r?.totals).toEqual(f(10));
    expect(r?.posts.map((p) => p.slug)).toEqual(['dev-lion', 'b-post']);
    expect(r?.posts[0]).toMatchObject({ title: 'Dev Lion', url: 'https://www.wildlifeuniverse.org/animals/mammals/dev-lion/', like: 4, angry: 7 });
    expect(r?.posts[1]).toMatchObject({ title: 'b-post', url: null }); // a post with no title shows under its slug
  });
  it('an address that is not https is not a link, and hidden characters leave a title', () => {
    const r = asReactions({ totals: f(0), posts: [{ slug: 'a', title: 'A\u202Etitle\u0007', url: 'javascript:alert(1)', ...f(0) }] });
    expect(r?.posts[0].url).toBe(null);
    expect(r?.posts[0].title).toBe('A title');
  });
  it('refuses anything that is not the agreed answer', () => {
    for (const bad of [null, [], {}, { totals: f(1) }, { totals: {}, posts: [] }, { totals: { ...f(1), like: -1 }, posts: [] }, { totals: { ...f(1), sad: 1.5 }, posts: [] },
      { totals: f(1), posts: [{ slug: 'A B', ...f(1) }] }, { totals: f(1), posts: [{ slug: 'a', ...f(1), comments: '3' }] }, { totals: f(1), posts: ['x'] }]) {
      expect(asReactions(bad), JSON.stringify(bad)).toBe(null);
    }
  });
  it('a website without a comments server is "off", any other trouble is not', () => {
    expect(reactionsOff({ ok: false, status: 503, error: 'comments_off' })).toBe(true);
    expect(reactionsOff({ ok: false, status: 502, error: 'bad_upstream' })).toBe(false);
    expect(reactionsOff({ ok: false, status: 0, error: 'network' })).toBe(false);
  });
  it('names the four reactions and the comments', () => {
    expect(REACTION_KINDS.map((k) => REACTION_TEXT.names[k])).toEqual(['Like', 'Amazed', 'Sad', 'Angry']);
    expect(REACTION_TEXT.names.comments).toBe('Comments');
  });
});

describe('the Red List check of the editor', () => {
  it('reads the answer and says it with the status name and the year', () => {
    const r = asRedList({ status: 'VU', year: 2023, url: 'https://www.iucnredlist.org/species/15951/231696234', scientific: 'Panthera leo' });
    expect(r).toEqual({ status: 'VU', year: 2023, url: 'https://www.iucnredlist.org/species/15951/231696234', scientific: 'Panthera leo' });
    expect(redListLine(r!)).toBe('Checked against the IUCN Red List: Vulnerable (2023).');
    expect(redListLine({ status: 'NE', year: null })).toBe('Checked against the IUCN Red List: Not Evaluated.');
  });
  it('a status the website does not write, or an address elsewhere, is not taken', () => {
    for (const bad of [null, {}, { status: '' }, { status: 'XX' }, { status: 5 }, { status: 'toString' }]) expect(asRedList(bad)).toBe(null);
    expect(asRedList({ status: 'LC', year: '2019', url: 'https://example.org/x', scientific: 3 })).toEqual({ status: 'LC', year: null, url: null, scientific: '' });
  });
  it('each refusal has its own sentence; an invalid name shows the server\'s message', () => {
    expect(redListFailure({ status: 404, error: 'not_found' })).toBe('The Red List has no species with this name.');
    expect(redListFailure({ status: 503, error: 'not_set_up' })).toBe('The Red List check is not set up on the server yet.');
    expect(redListFailure({ status: 422, error: 'invalid', fields: { scientific: 'Write the scientific name as Genus species.' } })).toBe('Write the scientific name as Genus species.');
    expect(redListFailure({ status: 422, error: 'invalid' })).toMatch(/Genus species/);
    expect(redListFailure({ status: 502, error: 'bad_upstream' })).toMatch(/could not be reached/);
    expect(redListFailure({ status: 429, error: 'rate_limited' })).toMatch(/Too many/);
  });
});
