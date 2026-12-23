// Several websites behind one sign-in: which addresses belong to a site, and how the chosen site gets into them. The server's
// side is site/cms-worker/src/sites.js (featureOfPath there must agree with the one here; test/sites.test.ts compares them for
// every route of the app). No electron import.
import { z } from 'zod';

/** A site id as the server writes it: lower-case letters, digits and hyphens, at most 40 characters. */
export const SITE_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const SITE_FEATURES = ['posts', 'pages', 'comments', 'stats', 'readiness', 'settings', 'pictures'] as const;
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

/** What the renderer may know: the chosen site (null while the server has given no list) and the list. */
export type SiteState = { site: string | null; sites: SiteInfo[] };

/** The feature a route's path belongs to, or null when the path is not a site's (accounts, the team, the app's own settings). */
export function featureOfPath(path: string): SiteFeature | null {
  if (!path.startsWith('/v1/')) return null;
  const [a, b] = path.slice(4).split('/');
  if (a === 'site') return b === 'settings' ? 'settings' : b === 'pictures' ? 'pictures' : b === undefined ? 'posts' : null;
  if (a === 'posts' || a === 'drafts' || a === 'status') return 'posts';
  if (a === 'pages' || a === 'comments' || a === 'stats' || a === 'readiness') return a;
  return null;
}

/** The path for one site: /v1/posts -> /v1/sites/<site>/posts. Other paths, and every path while no site is chosen, stay. */
export function withSite(path: string, site: string | null): string {
  if (!site || !SITE_ID_RE.test(site) || featureOfPath(path) === null) return path;
  return `/v1/sites/${site}/${path.slice(4)}`;
}
