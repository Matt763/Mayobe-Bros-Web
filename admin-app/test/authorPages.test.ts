import { describe, it, expect } from 'vitest';
import { asAuthorPages, PAGE_TEXT } from '../src/renderer/lib/authorPages';
import { asStatus, PUBLISH_TEXT } from '../src/renderer/lib/publish';
import { ROUTES } from '../src/main/routes';

describe('the owner chooses their author page', () => {
  it('reads the list, drops what is not a slug and a name, and keeps only a link that is in the list', () => {
    const r = asAuthorPages({
      linked: 'mclean-mbaga',
      authors: [
        { slug: 'mclean-mbaga', name: ' Mclean Mbaga ', taken: false },
        { slug: 'neema-joseph', name: 'Neema Joseph', taken: true },
        { slug: 'Bad Slug', name: 'No' },
        { slug: 'ok-slug', name: '   ' },
        { slug: 5, name: 'Number' },
        'text',
        null,
      ],
    });
    expect(r).toEqual({
      linked: 'mclean-mbaga',
      authors: [{ slug: 'mclean-mbaga', name: 'Mclean Mbaga', taken: false }, { slug: 'neema-joseph', name: 'Neema Joseph', taken: true }],
    });
    expect(asAuthorPages({ linked: 'not-listed', authors: [{ slug: 'a-b', name: 'A B' }] })?.linked).toBeNull();
    expect(asAuthorPages({ linked: null, authors: [] })).toEqual({ linked: null, authors: [] });
  });

  it('refuses an answer that is not the shape', () => {
    for (const v of [null, 'x', 5, [], {}, { authors: 'no' }]) expect(asAuthorPages(v)).toBeNull();
  });

  it('the routes are checked: a GET with nothing, and a PUT with exactly one string', () => {
    expect(ROUTES['me.authors'].method).toBe('GET');
    expect(ROUTES['me.authors'].path).toBe('/v1/me/authors');
    const put = ROUTES['me.authorPage'];
    expect(put.method).toBe('PUT');
    expect(put.path).toBe('/v1/me/author-page');
    const body = (put as unknown as { body: { safeParse(v: unknown): { success: boolean } } }).body;
    expect(body.safeParse({ authorSlug: 'mclean-mbaga' }).success).toBe(true);
    expect(body.safeParse({ authorSlug: 'mclean-mbaga', extra: 1 }).success).toBe(false);
    expect(body.safeParse({ authorSlug: 5 }).success).toBe(false);
    expect(body.safeParse({}).success).toBe(false);
  });

  it('every sentence follows the wording rules', () => {
    const lines = [...Object.values(PAGE_TEXT).filter((v) => typeof v === 'string'), PAGE_TEXT.using('Mclean Mbaga'), PUBLISH_TEXT.noBuild] as string[];
    for (const s of lines) {
      expect(s).not.toMatch(/sorry|please|!/i);
      expect(s).not.toMatch(/\bcodes?\b/i);
    }
    expect(PAGE_TEXT.using('Mclean Mbaga')).toContain('“Mclean Mbaga”');
  });
});

describe('a repository with no website build', () => {
  it('the status says so and keeps the flag only on a failed stage', () => {
    const s = asStatus({ stage: 'failed', etaSeconds: null, failedStep: 'No website build is set up yet', noBuild: true });
    expect(s).toEqual({ stage: 'failed', etaSeconds: null, failedStep: 'No website build is set up yet', noBuild: true });
    expect(asStatus({ stage: 'building', etaSeconds: 40, noBuild: true })?.noBuild).toBeUndefined();
    expect(asStatus({ stage: 'failed', etaSeconds: null, noBuild: 'yes' })?.noBuild).toBeUndefined();
  });

  it('the sentence names who has to act and promises nothing', () => {
    expect(PUBLISH_TEXT.noBuild).toMatch(/not on the site/);
    expect(PUBLISH_TEXT.noBuild).toMatch(/Administrator/);
  });
});
