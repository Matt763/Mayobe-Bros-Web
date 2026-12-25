// Several websites behind one sign-in: which addresses belong to a site, and how the chosen site gets into them. The server's
// side is site/cms-worker/src/sites.js (featureOfPath there must agree with the one here; test/sites.test.ts compares them for
// every route of the app). No electron import.
import { z } from 'zod';

/** A site id as the server writes it: lower-case letters, digits and hyphens, at most 40 characters. */
export const SITE_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const SITE_FEATURES = ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures', 'audience', 'subscribers', 'media', 'library', 'ai', 'ads'] as const;
export type SiteFeature = (typeof SITE_FEATURES)[number];

/** One website the signed-in person may work on (GET /v1/sites). `features`: what the server serves for it. */
export const siteInfo = z.object({
  id: z.string().regex(SITE_ID_RE),
  name: z.string().trim().min(1).max(60),
  origin: z.string().max(200).refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && u.origin === v;
    } catch {
      return false;
    }
  }),
  kind: z.string().regex(/^[a-z]{1,20}$/),
  role: z.enum(['owner', 'admin', 'publisher']),
  features: z.array(z.string().regex(/^[a-z]{1,20}$/)).max(20),
});
export type SiteInfo = z.infer<typeof siteInfo>;
export const sitesAnswer = z.object({ default: z.string().regex(SITE_ID_RE), sites: z.array(siteInfo).min(1).max(20) });

/** What the renderer may know: the chosen site (null while the server has given no list), the list, and the turn: a number
 * that goes up every time the chosen site changes. The page sends it back with every call, and main refuses a call made for
 * an earlier turn (api.ts), so nothing of one website is sent to or shown under another. */
export type SiteState = {
  site: string | null;
  sites: SiteInfo[];
  turn: number;
  /** the list could not be asked (api.ts site.load): ask again */
  pending?: true;
  /** with `pending`: the server answered that this person works on no website (403 no_site) */
  none?: true;
};

/** The feature a route's path belongs to, or null when the path is not a site's (accounts, the team, the app's own settings). */
export function featureOfPath(path: string): SiteFeature | null {
  if (!path.startsWith('/v1/')) return null;
  const [a, b] = path.slice(4).split('/');
  if (a === 'site') return b === 'settings' ? 'settings' : b === 'pictures' ? 'pictures' : b === undefined ? 'posts' : null;
  // iucn: the Red List check of the editor; media: the pictures library of a website of the "wildlife" kind; library: the first website's
  if (a === 'posts' || a === 'drafts' || a === 'status' || a === 'iucn') return 'posts';
  // ai: the editor's AI tools (cms-worker/src/ai.js): an answer is in the website's own format, so they belong to a website
  if (a === 'ai') return 'ai';
  if (a === 'pages' || a === 'comments' || a === 'stats' || a === 'readiness' || a === 'audience' || a === 'subscribers' || a === 'media' || a === 'library') return a;
  return null;
}

/** The path for one site: /v1/posts -> /v1/sites/<site>/posts. Other paths, and every path while no site is chosen, stay. */
export function withSite(path: string, site: string | null): string {
  if (!site || !SITE_ID_RE.test(site) || featureOfPath(path) === null) return path;
  return `/v1/sites/${site}/${path.slice(4)}`;
}
