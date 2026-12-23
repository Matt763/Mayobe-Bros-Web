// Development only (dev.mjs, DEV_SITES): a website of the "wildlife" kind (src/wildlife.js) needs its own repository behind the fake
// GitHub and its own deployed search index. This gives each such site a small made-up repository (three posts) and sends every
// request to the fake of the repository it names; everything else goes to the first website's fake as before.
// Nothing here is the real site's content, and nothing is fetched from the internet.
import { FakeGitHub } from './test/fake-github.mjs';

const CATEGORIES = [
  { slug: 'animals', name: 'Animals', labels: [{ name: 'Mammals', slug: 'mammals' }, { name: 'Reptiles', slug: 'reptiles' }, { name: 'Amphibians', slug: 'amphibians' }] },
  { slug: 'birds', name: 'Birds', labels: [{ name: 'Birds of Prey', slug: 'birds-of-prey' }, { name: 'Waterbirds', slug: 'waterbirds' }] },
  { slug: 'plants', name: 'Plants', labels: [{ name: 'Trees', slug: 'trees' }] },
  { slug: 'posts', name: 'Posts', labels: [] },
];

const post = (slug, title, category, label, scientific, iucn, excerpt) => ({
  slug, title, category, label, excerpt, description: `${excerpt} A made-up post for development.`, metaTitle: title, keywords: `${scientific}, dev`,
  tags: [scientific.toLowerCase(), label.toLowerCase()], cover: `https://upload.wikimedia.org/wikipedia/commons/dev/${slug}.jpg`,
  coverCaption: 'Dev Photographer, CC BY-SA 4.0, via Wikimedia Commons', palette: ['#0c4a1a', '#3aa15a'], iucn, scientific,
  published: '2026-05-30T14:09:19.752Z', updated: '2026-07-04T09:27:00.537Z', minutes: 1,
  faq: [{ q: `Where does the ${title.split(' (')[0].toLowerCase()} live?`, a: 'In the made-up places of the development server.' }], related: [], faqOk: true,
});
const POSTS = [
  post('dev-lion', 'Dev Lion (Panthera leo)', 'animals', 'Mammals', 'Panthera leo', 'VU', 'A made-up lion that lives in prides on the development plains.'),
  post('dev-barn-owl', 'Dev Barn Owl (Tyto alba)', 'birds', 'Birds of Prey', 'Tyto alba', 'LC', 'A made-up owl that hunts over quiet fields at night.'),
  post('dev-baobab', 'Dev Baobab (Adansonia digitata)', 'plants', 'Trees', 'Adansonia digitata', '', 'A made-up tree that stores water in its wide trunk.'),
];
const body = (p) => `<h2>Introduction</h2>
<p>${p.excerpt} <em>${p.scientific}</em> is used here only to try the editor.</p>
<blockquote class="wu-funfact"><p>This fact box is part of the development data.</p></blockquote>
<h2>Quick facts</h2>
<div class="table-wrap"><table class="wu-table">
<thead><tr><th>Fact</th><th>Value</th></tr></thead>
<tbody>
<tr><td>Scientific name</td><td><em>${p.scientific}</em></td></tr>
<tr><td>Category</td><td>${p.label}</td></tr>
</tbody>
</table></div>
<h2>Sources</h2>
<ul>
<li><a href="https://www.iucnredlist.org/" target="_blank" rel="noopener">IUCN Red List</a></li>
</ul>
`;
const labelSlug = (l) => l.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');

function seed() {
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['content/posts.json', JSON.stringify(POSTS)], // one line, as the real file
  ]);
  for (const p of POSTS) files.set(`content/posts/${p.slug}.html`, body(p));
  const index = POSTS.map((p) => [p.title, p.scientific, `${p.category} · ${p.label}`, `/${p.category}/${labelSlug(p.label)}/${p.slug}/`, p.iucn, p.keywords, `/img/covers/${p.slug}-480.webp`]);
  return { files, index: JSON.stringify(index) };
}

/** A GitHub for dev.mjs that also holds the repositories of the "wildlife" sites in `sites` (the SITES list). `inner` answers the rest;
 * `first` is the first website's fake: one GitHub App, so the installation tokens it hands out are good for every repository. */
export function wildlifeHub(inner, sites, first) {
  const fakes = new Map(); // site id -> { fake, repo, origin, index }
  for (const s of Array.isArray(sites) ? sites : []) {
    if (!s || s.kind !== 'wildlife' || typeof s.id !== 'string') continue;
    const { files, index } = seed();
    const fake = new FakeGitHub({ files, branch: s.ghBranch || 'main' });
    if (first) Object.assign(fake, { tokens: first.tokens, tokenExpiry: first.tokenExpiry });
    fake.noWorkflow = true; // as the real repository today: no deploy workflow, so a publish is saved on GitHub and nothing builds it
    fakes.set(s.id, { fake, repo: `${s.ghOwner}/${s.ghRepo}`, origin: s.origin, index });
  }
  const all = [...fakes.values()];
  return {
    fakes,
    fetch(url, init = {}) {
      const u = new URL(url);
      const site = all.find((x) => x.origin === u.origin);
      if (site) {
        // the deployed site: only its search index is ever asked for (it has no build.json: nothing builds it yet)
        return Promise.resolve(u.pathname === '/search-index.json'
          ? new Response(site.index, { headers: { 'content-type': 'application/json' } })
          : new Response('Not found', { status: 404 }));
      }
      if (u.hostname === 'api.github.com' && all.length) {
        let v = {};
        try {
          v = typeof init.body === 'string' ? (JSON.parse(init.body).variables ?? {}) : {};
        } catch { /* not JSON: not a request that names a repository in its body */ }
        const named = v.input?.branch?.repositoryNameWithOwner ?? (v.owner && v.name ? `${v.owner}/${v.name}` : /^\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1]);
        const hit = all.find((x) => x.repo === named);
        if (hit) return hit.fake.fetch(url, init);
      }
      return inner.fetch(url, init);
    },
  };
}
