// Which author page of the website is mine (the owner only): GET /v1/me/authors and PUT /v1/me/author-page
// (cms-worker/src/author-link.js). The owner is not invited, so no site author matches by email; without a choice the first
// profile send made a SECOND author page and the real one never changed.

export const PAGE_TEXT = Object.freeze({
  title: 'Your page on the website',
  intro: 'Readers see you through an author page. Choose the one that is yours, so saving this profile updates it instead of making a second page.',
  field: 'Author page',
  button: 'Use this page',
  using: (name: string) => `Linked to “${name}”. Articles name this author, so the Name field below has to stay “${name}”.`,
  taken: ' (used by another account)',
  none: 'Choose a page',
  saved: 'Author page linked.',
  loadFailed: 'The author pages could not be read. Try again later.',
});

export interface AuthorPage {
  slug: string;
  name: string;
  taken: boolean;
}
export interface AuthorPages {
  linked: string | null;
  authors: AuthorPage[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** GET /v1/me/authors as a typed value; entries that are not a slug and a name are dropped, never shown. */
export function asAuthorPages(data: unknown): AuthorPages | null {
  if (!isObj(data) || !Array.isArray(data.authors)) return null;
  const authors: AuthorPage[] = [];
  for (const a of data.authors.slice(0, 200)) {
    if (!isObj(a) || typeof a.slug !== 'string' || !SLUG.test(a.slug) || typeof a.name !== 'string' || !a.name.trim()) continue;
    authors.push({ slug: a.slug, name: a.name.trim().slice(0, 200), taken: a.taken === true });
  }
  const linked = typeof data.linked === 'string' && authors.some((a) => a.slug === data.linked) ? data.linked : null;
  return { linked, authors };
}
