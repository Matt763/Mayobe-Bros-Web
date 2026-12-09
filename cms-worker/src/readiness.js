// AdSense readiness facts (GET /v1/readiness), for the app's checklist. Owner and admin only (403 forbidden otherwise).
// Every fact is read from the repository at the branch head, never assumed:
//   - site.config.json: showEmptyTopics (absent = shown, as scripts/build.mjs reads it), adsense.autoAds, and
//     adsense.approved when the owner has recorded it (null when the file says nothing: the app shows "Not recorded");
//   - each policy page in content/pages/ (<slug>.html or .md): whether it exists at that address, and whether the site's
//     footer lists it. The footer rule is scripts/lib/render.mjs footer(): every page of kind "legal" (the build's
//     default kind) under "Legal and trust", plus the fixed company links About, Contact and Work with us. A test
//     (scripts/tests/cms-readiness.test.mjs) fails if that footer code changes;
//   - ads.txt at the root: present and not blank;
//   - the authors in site.config.json: a bio, and a real photo (without one the site shows the silhouette).
// Cost: one GraphQL query (every file in it) plus at most one token call: 2 subrequests.
import { json, error } from './http.js';
import { requireSession } from './session.js';
import { graphql } from './github.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';

export const POLICY_PAGES = Object.freeze([
  'privacy-policy', 'terms-of-service', 'cookie-policy', 'editorial-policy', 'comment-policy', 'fact-checking-policy',
  'ai-use-terms', 'about', 'contact',
]);
// render.mjs footer(): const company = [['About us', '/about/'], ['Contact', '/contact/'], ['Work with us', '/advertise/'], ...]
const FOOTER_COMPANY = new Set(['about', 'contact', 'advertise']);

/** Whether the site's footer lists a page with this address and kind. */
export function footerLists(slug, kind) {
  return kind === 'legal' || FOOTER_COMPANY.has(slug);
}

// Named "Blobs" like catalog.js's many-files query: fields f0, f1, ... for the expressions e0, e1, ...
function query(n) {
  const vars = Array.from({ length: n }, (_, i) => `, $e${i}: String!`).join('');
  const fields = Array.from({ length: n }, (_, i) => `f${i}: object(expression: $e${i}) { ... on Blob { oid text } }`).join(' ');
  return `query Blobs($owner: String!, $name: String!${vars}) { repository(owner: $owner, name: $name) { ${fields} } }`;
}

const text = (o) => (o && typeof o.text === 'string' ? o.text : null);

export async function readinessRoute(request, _m, env) {
  await requireSession(env, request, { roles: ['owner', 'admin'] });
  const b = env.GH_BRANCH;
  const paths = ['site.config.json', 'ads.txt', ...POLICY_PAGES.flatMap((s) => [`content/pages/${s}.html`, `content/pages/${s}.md`])];
  const vars = { owner: env.GH_OWNER, name: env.GH_REPO };
  paths.forEach((p, i) => { vars[`e${i}`] = `${b}:${p}`; });
  let repo;
  try {
    repo = (await graphql(env, query(paths.length), vars))?.repository;
  } catch {
    return error(503, 'catalog_unavailable');
  }
  if (!repo) return error(503, 'catalog_unavailable');
  const cfgText = text(repo.f0);
  let config;
  try {
    config = cfgText === null ? null : JSON.parse(cfgText);
  } catch {
    config = null;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return error(503, 'catalog_unavailable');
  const ads = config.adsense && typeof config.adsense === 'object' ? config.adsense : {};

  const policyPages = POLICY_PAGES.map((slug, i) => {
    const file = text(repo[`f${2 + i * 2}`]) ?? text(repo[`f${3 + i * 2}`]);
    if (file === null) return { slug, exists: false, inFooter: false };
    const { data } = parseFrontMatter(file);
    // a page may set its own address (scripts/build.mjs: data.slug || the file name): then it is not at this one
    if (data.slug !== undefined && String(data.slug) !== slug) return { slug, exists: false, inFooter: false };
    const kind = data.kind ? String(data.kind) : 'legal';
    return { slug, exists: true, inFooter: footerLists(slug, kind) };
  });

  const adsTxt = text(repo.f1);
  const authors = (Array.isArray(config.authors) ? config.authors : []).filter((a) => a && typeof a === 'object').map((a) => ({
    name: typeof a.name === 'string' ? a.name : '',
    bio: typeof a.bio === 'string' && a.bio.trim() !== '',
    photo: typeof a.photo === 'string' && a.photo.trim() !== '',
  }));

  return json({
    config: {
      showEmptyTopics: config.showEmptyTopics !== false,
      autoAds: Boolean(ads.autoAds), // truthy, as render.mjs reads it
      adsApproved: typeof ads.approved === 'boolean' ? ads.approved : null,
    },
    policyPages,
    adsTxt: adsTxt !== null && adsTxt.trim() !== '',
    authors,
  });
}
