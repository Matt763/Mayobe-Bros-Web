// Development only (dev.mjs, DEV_SITES): a website of the "wildlife" kind (src/wildlife.js) needs its own repository behind the fake
// GitHub and its own deployed search index. This gives each such site a small made-up repository (three posts) and sends every
// request to the fake of the repository it names; everything else goes to the first website's fake as before.
// The repository also holds what the website's settings and pictures library work on (src/wildlife-site.js,
// src/wildlife-media.js): content/site.json and content/categories.json (2-space JSON), content/videos.json (one line, as
// Python writes it) and three pictures in static/media/inline. redListFake() stands in for the IUCN Red List (src/iucn.js).
// Nothing here is the real site's content, and nothing is fetched from the internet.
import { FakeGitHub } from './test/fake-github.mjs';
import { vp8l } from './test/webp-samples.mjs';
import { pyJson } from './src/wildlife-site.js';
import { adsDefaults } from '../scripts/lib/ads-config.mjs';

const category = (slug, name, labels, what) => ({
  slug, name, labels,
  short: `${what}, each with where it lives and how it is doing. Made up for development.`,
  seoTitle: `${name}: Made-up Profiles for Development`,
  seoDescription: `Made-up profiles of ${what.toLowerCase()} for the development server, with a range, a habit and a status for each one.`,
  keywords: `${name.toLowerCase()}, dev, made up`,
  description: `<p>A hand-written description of <strong>${name}</strong>. It is not edited in the app.</p>`,
});
const CATEGORIES = [
  category('animals', 'Animals', [{ name: 'Mammals', slug: 'mammals' }, { name: 'Reptiles', slug: 'reptiles' }, { name: 'Amphibians', slug: 'amphibians' }], 'Mammals, reptiles and amphibians'),
  category('birds', 'Birds', [{ name: 'Birds of Prey', slug: 'birds-of-prey' }, { name: 'Waterbirds', slug: 'waterbirds' }], 'Birds of prey and waterbirds'),
  category('plants', 'Plants', [{ name: 'Trees', slug: 'trees' }], 'Trees and other plants'),
  category('posts', 'Posts', [], 'Stories and guides'),
];

const SITE = (origin) => ({
  name: 'Dev Wildlife',
  url: origin,
  tagline: 'Made-up animals, plants and birds for development',
  description: 'A made-up website for the development server: three posts, three slides and three videos, none of them real.',
  email: 'hello@wildlife.dev.local',
  newsletter: { title: 'Field notes' },
  analytics: { cloudflare: '' },
  byline: 'Dev Wildlife Editorial Team',
  // the ads manager's setting, with everything off, as the real website's file has it
  ads: adsDefaults(),
  spotlightSpecies: ['dev-lion', 'dev-barn-owl'],
  spotlightPool: ['dev-lion', 'dev-barn-owl', 'dev-baobab'],
  popularPosts: ['dev-baobab', 'dev-lion'],
  social: [
    { name: 'Facebook', href: 'https://www.facebook.com/devwildlife', icon: 'facebook' },
    { name: 'Instagram', href: 'https://www.instagram.com/devwildlife/', icon: 'instagram' },
    { name: 'Threads', href: 'https://www.threads.com/@devwildlife', icon: 'threads' },
    { name: 'YouTube', href: 'https://www.youtube.com/@devwildlife', icon: 'youtube' },
    { name: 'TikTok', href: 'https://www.tiktok.com/@devwildlife', icon: 'tiktok' },
  ],
  slides: [
    { id: 'africa', image: 'elephants', alt: 'A made-up family of elephants walking through golden grass', kicker: 'One planet, every creature', title: 'Africa', text: 'Elephants, lions and the grasslands they share, made up for development.', cta: { label: 'Watch the film', href: 'https://www.youtube.com/watch?v=devdevdev01', video: 'devdevdev01' }, focus: 0.445, layout: 'poster' },
    { id: 'serengeti', image: 'lions', alt: 'Two made-up lions resting on a granite outcrop under a blue sky', kicker: 'The lions of', cardLabel: 'Lions of the savanna', title: 'Serengeti', text: 'Made-up lions rest on granite outcrops above the plains.', cta: { label: 'Discover animals', href: '/animals/' }, focus: 0.415, layout: 'poster' },
    { id: 'birds', image: 'flamingos', alt: 'Thousands of made-up flamingos wading in a shallow lake', kicker: 'Avian kingdom', title: 'Birds', text: 'Flamingos, waterfowl and songbirds, made up for development.', cta: { label: 'Explore birds', href: '/birds/' }, focus: 0.32, layout: 'bird', cutout: 'kingfisher' },
  ],
  categoryInfo: {},
  labelInfo: {},
  readerGlass: true,
});

const VIDEOS = [
  { id: 'v_dev_short_1', provider: 'tiktok', section: 'shorts', title: 'Dev Hyena of the Plains', description: 'A made-up short: "the most misunderstood predator" of the development plains.', videoId: '7000000000000000001', handle: 'devwildlife', src: '/media/shorts/dev-hyena.mp4', still: '/media/shorts/dev-hyena.webp', seconds: 162.2, width: 576, height: 1024 },
  { id: 'v_dev_doc_1', provider: 'youtube', section: 'documentaries', title: 'Dev Smart Insects', description: 'A made-up documentary about clever bees.', videoId: 'devdevdev02', handle: '', channel: 'Dev Documentary', seconds: 2546, uploadDate: '2024-09-18', topic: 'insects', thumbs: ['sd', 'maxres'] },
  { id: 'v_dev_doc_2', provider: 'youtube', section: 'documentaries', title: 'Dev Africa Wildlife', description: 'A made-up film about a made-up wilderness.', videoId: 'devdevdev01', handle: '', channel: 'Dev Wildlife', seconds: 2812, uploadDate: '2021-04-04', featured: true, thumbs: [], topic: 'africa' },
];
const PICTURES = { 'dev-lion-1.webp': vp8l(1200, 800), 'dev-barn-owl-1.webp': vp8l(1200, 900), 'dev-baobab-1.webp': vp8l(800, 1200) };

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

function seed(origin) {
  const files = new Map([
    ['content/categories.json', `${JSON.stringify(CATEGORIES, null, 2)}\n`],
    ['content/site.json', `${JSON.stringify(SITE(origin), null, 2)}\n`],
    ['content/videos.json', `${pyJson(VIDEOS)}\n`], // one line, as the site's Python tools write it
    ['content/posts.json', JSON.stringify(POSTS)], // one line, as the real file
  ]);
  for (const [name, bytes] of Object.entries(PICTURES)) files.set(`static/media/inline/${name}`, bytes);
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
    const { files, index } = seed(s.origin);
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

/**
 * Development only: a stand-in for Cloudflare (env.CLOUDFLARE) that answers the two questions of src/audience.js with made-up
 * figures: the account's Web Analytics sites (one per website given, by its host name) and the audience query. Nothing leaves
 * this computer. The figures are steady for a day, so a screen test can read them.
 */
export function audienceFake(sites) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const tagOf = (i) => (i + 1).toString(16).padStart(32, 'a');
  const group = (key, views, visits) => ({ count: views, sum: { visits }, dimensions: { key } });
  return {
    async fetch(url, init = {}) {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/rum/site_info/list')) {
        return reply(200, { success: true, result: sites.map((s, i) => ({ site_tag: tagOf(i), ruleset: { zone_name: new URL(s.origin).hostname.replace(/^www\./, '') } })) });
      }
      if (!u.pathname.endsWith('/graphql')) return reply(404, { success: false });
      const v = JSON.parse(init.body ?? '{}').variables ?? {};
      const start = Date.parse(v.start);
      const end = Date.parse(v.end);
      const days = [];
      for (let t = start, i = 0; t < end; t += 86_400_000, i++) {
        const visits = 40 + ((i * 7) % 23);
        days.push({ count: visits * 2 + (i % 5), sum: { visits }, dimensions: { date: new Date(t).toISOString().slice(0, 10) } });
      }
      return reply(200, { data: { viewer: { accounts: [{
        days,
        pages: [group('/animals/mammals/lion/', 310, 140), group('/', 220, 180), group('/birds/birds-of-prey/barn-owl/', 96, 51)],
        referrers: [group('google.com', 340, 170), group('', 180, 120), group('duckduckgo.com', 44, 21)],
        countries: [group('Tanzania', 260, 130), group('Kenya', 150, 80), group('United Kingdom', 90, 50)],
        devices: [group('mobile', 420, 220), group('desktop', 190, 90), group('tablet', 16, 9)],
        browsers: [group('Chrome', 380, 190), group('Safari', 170, 90), group('Firefox', 76, 40)],
      }] } } });
    },
  };
}

/**
 * Development only: a stand-in for the IUCN Red List API (env.IUCN, src/iucn.js). It knows the species of the made-up posts
 * ("Panthera leo" is VU) and answers 404 for every other name. Nothing leaves this computer.
 */
export function redListFake() {
  const KNOWN = { 'Panthera leo': ['VU', 15951, 231696234, '2023'], 'Tyto alba': ['LC', 22688504, 155542941, '2019'] };
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const asked = [];
  return {
    asked,
    async fetch(url) {
      const u = new URL(String(url));
      const name = `${u.searchParams.get('genus_name')} ${u.searchParams.get('species_name')}`;
      asked.push(name);
      const hit = KNOWN[name];
      if (!hit) return reply(404, { error: 'Not found' });
      const [code, taxon, assessment, year] = hit;
      return reply(200, {
        taxon: { sis_id: taxon, scientific_name: name },
        assessments: [{ year_published: year, latest: true, sis_taxon_id: taxon, assessment_id: assessment, url: `https://www.iucnredlist.org/species/${taxon}/${assessment}`, red_list_category_code: code, scopes: [{ code: '1', description: { en: 'Global' } }] }],
      });
    },
  };
}
