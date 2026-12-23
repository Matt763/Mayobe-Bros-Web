// Phase E: the app's side of the page texts. The rules are the server's own file (reached through @cms), so this test checks that the
// editor flags what the server refuses, that a token edit is locked, the answers are read defensively, the wording rules hold, and the
// real pages of content/pages/ pass the rules unchanged.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PAGES, PAGE_SLUGS, TIER_ROLES, PAGES_TEXT, asPageList, asPage, groupPages, pageFailure, pageChecks, lockedEdit, missingTokens, highlightHtml,
  changedLineCount, pageImageHtml, splitPage, reasonLength,
} from '../src/renderer/lib/pagesApp';
import { fillTokens, pageUrls, renderPagePreview } from '../src/renderer/lib/pagePreview';
import { navFor } from '../src/renderer/shell/nav';
import { mayOpen } from '../src/renderer/lib/pages';

const dir = fileURLToPath(new URL('../site/content/pages/', import.meta.url));
const real = (slug: string) => readFileSync(dir + `${slug}.html`, 'utf8');
const me = (role: string) => ({ id: 1, name: 'X', email: 'x@example.com', role }) as never;

describe('registry', () => {
  it('has an entry for every file of content/pages/', () => {
    const onDisk = readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
    expect([...PAGE_SLUGS].sort()).toEqual(onDisk);
  });
  it('legal pages are the owner\'s, company pages the owner\'s and admins\', status pages nobody\'s', () => {
    expect(TIER_ROLES.legal).toEqual(['owner']);
    expect(TIER_ROLES.company).toEqual(['owner', 'admin']);
    expect(TIER_ROLES.status).toEqual([]);
    expect(PAGES['privacy-policy'].tier).toBe('legal');
    expect(PAGES.about.tier).toBe('company');
    expect(PAGES.manage.tier).toBe('status');
  });
  it('the menu shows Pages to the owner and admins, not to a publisher', () => {
    expect(mayOpen(me('owner'), 'pages')).toBe(true);
    expect(mayOpen(me('admin'), 'pages')).toBe(true);
    expect(mayOpen(me('publisher'), 'pages')).toBe(false);
    expect(navFor(me('admin')).flatMap((s) => s.items).map((i) => i.label)).toContain('Pages');
    expect(navFor(me('publisher')).flatMap((s) => s.items).map((i) => i.label)).not.toContain('Pages');
  });
});

describe('the rules while typing', () => {
  it('every editable real page passes against itself', () => {
    for (const slug of PAGE_SLUGS) {
      if (PAGES[slug].tier === 'status') continue;
      const body = splitPage(real(slug))!.body;
      expect(pageChecks(body, body), slug).toEqual([]);
    }
  });
  it('names a removed token, a script, a handler and a removed id', () => {
    const body = splitPage(real('privacy-policy'))!.body;
    expect(pageChecks(body, body.replace('{{stats-optout}}', '')).map((c) => c.message).join(' ')).toMatch(/\{\{stats-optout\}\}/);
    expect(pageChecks(body, `${body}<script>x</script>`).map((c) => c.rule)).toContain('tag');
    expect(pageChecks(body, `${body}<p onclick="x()">a</p>`).map((c) => c.rule)).toContain('attr');
    expect(pageChecks(body, body.replace('id="stats-opt-out"', '')).map((c) => c.message).join(' ')).toMatch(/stats-opt-out/);
  });
  it('refuses the mutation case: a closing noscript hidden in an attribute', () => {
    const body = '<p>Hello</p>';
    const bad = `${body}<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`;
    expect(pageChecks(body, bad).length).toBeGreaterThan(0);
  });
});

describe('locked tokens', () => {
  const live = '<p>Write to {{email:general}} or read {{site-name}}.</p>';
  it('refuses a change inside a token and names it', () => {
    const next = live.replace('{{email:general}}', '{{email:genera}}');
    expect(lockedEdit(live, next, live)).toMatch(/\{\{email:general\}\} is filled in by the site/);
    expect(lockedEdit(live, live.replace('{{site-name}}', '{{site-nam}}'), live)).toMatch(/\{\{site-name\}\}/);
  });
  it('allows ordinary typing beside a token, and taking a whole token out (the checks then hold Publish back)', () => {
    expect(lockedEdit(live, live.replace('Write to', 'Mail us at'), live)).toBe('');
    const gone = live.replace('{{site-name}}', '');
    expect(lockedEdit(live, gone, live)).toBe('');
    expect(missingTokens(live, gone)).toEqual(['{{site-name}}']);
    expect(pageChecks(live, gone).map((c) => c.message).join(' ')).toMatch(/\{\{site-name\}\}/);
  });
  it('refuses a token the page does not have, and a second copy', () => {
    expect(lockedEdit(live, `${live}{{email:support}}`, live)).toMatch(/not a token/);
    expect(lockedEdit(live, `${live}{{site-name}}`, live)).toMatch(/not a token/);
  });
  it('lets a whole token be cut and pasted somewhere else', () => {
    const cut = live.replace('{{site-name}}', '');
    expect(lockedEdit(live, cut, live)).toBe('');
    expect(lockedEdit(cut, `${cut}<p>{{site-name}}</p>`, live)).toBe('');
  });
});

describe('the answers', () => {
  it('reads the list and one page, and drops what is malformed', () => {
    const list = asPageList({ pages: [{ slug: 'about', title: 'About us', kind: 'wide', tier: 'company', canEdit: true, rev: 'a'.repeat(40) }, { slug: 'manage', title: 'Manage', kind: 'status', tier: 'status', canEdit: false, why: 'Because.', rev: 'b'.repeat(40) }] });
    expect(list?.length).toBe(2);
    expect(groupPages(list!).map((g) => g.tier)).toEqual(['company', 'status']);
    expect(asPageList({ pages: [{ slug: 'x' }] })).toBeNull();
    expect(asPageList(null)).toBeNull();
    expect(asPage({ slug: 'about', title: 'About', tier: 'company', canEdit: true, head: '---\n---\n', body: '<p>x</p>', rev: 'c'.repeat(40) })?.body).toBe('<p>x</p>');
    expect(asPage({ slug: 'about', tier: 'nope', head: '', body: '', rev: '' })).toBeNull();
  });
  it('turns every refusal into one plain sentence', () => {
    const f = (status: number, error: string, extra: Record<string, unknown> = {}) => pageFailure({ ok: false, status, error, ...extra });
    expect(f(409, 'live_changed', { live: { body: 'x', rev: 'r' } }).kind).toBe('conflict');
    expect(f(422, 'invalid', { errors: ['The token {{a}} was removed.'] })).toMatchObject({ kind: 'invalid', errors: ['The token {{a}} was removed.'] });
    expect(f(422, 'reason_needed').message).toMatch(/at least 10 characters/);
    expect(f(403, 'forbidden').message).toMatch(/role/);
    expect(f(403, 'not_editable').message).toMatch(/made by the site/);
    expect(f(503, 'catalog_unavailable').message).toMatch(/could not be reached/);
  });
});

describe('small helpers', () => {
  it('highlights tokens and escapes the rest', () => {
    expect(highlightHtml('<p>{{base}}</p> & more')).toBe('&lt;p&gt;<mark class="tok">{{base}}</mark>&lt;/p&gt; &amp; more');
    expect(highlightHtml('a\n').endsWith(' ')).toBe(true);
  });
  it('counts changed lines and reason length', () => {
    expect(changedLineCount('a\nb\nc', 'a\nB\nc')).toBe(1);
    expect(changedLineCount('a', 'a')).toBe(0);
    expect(reasonLength('  two   words ')).toBe(9);
  });
  it('writes a picture tag with an escaped alt', () => {
    expect(pageImageHtml('about-12345678.webp', 'A "team" <here>', 1600, 900)).toBe('<p><img src="/assets/img/pages/about-12345678.webp" alt="A &quot;team&quot; &lt;here&gt;" width="1600" height="900" loading="lazy"></p>\n');
  });
});

describe('the preview', () => {
  it('fills tokens the way the build would and points addresses at the live site', () => {
    const html = fillTokens('<a href="{{base}}/contact/">c</a>{{#newsletter}}<p>N</p>{{/newsletter}}{{^newsletter}}<p>OFF</p>{{/newsletter}}{{email:general}}{{contact-form}}');
    expect(html).toContain('href="https://mayobebros.com/contact/"');
    expect(html).toContain('<p>N</p>');
    expect(html).not.toContain('OFF');
    expect(html).toContain('general@example.com');
    expect(html).toContain('The contact form');
    expect(html).not.toMatch(/\{\{/);
    const media = new Map([['a-1.webp', 'data:image/webp;base64,AAAA']]);
    expect(pageUrls('<img src="/assets/img/pages/a-1.webp"><img src="/assets/x.png">', media)).toBe('<img src="data:image/webp;base64,AAAA"><img src="https://mayobebros.com/assets/x.png">');
  });
  it('is a whole page with its own strict policy and no script', () => {
    const doc = renderPagePreview('About us', '<p>x</p>', { media: new Map(), dark: false, width: 'desktop' });
    expect(doc).toContain("default-src 'none'");
    expect(doc).not.toMatch(/<script/i);
    expect(doc).toContain('<h1 class="hero-title">About us</h1>');
  });
  it('every real editable page fills to markup with no token left', () => {
    for (const slug of PAGE_SLUGS) {
      if (PAGES[slug].tier === 'status') continue;
      expect(fillTokens(splitPage(real(slug))!.body), slug).not.toMatch(/\{\{/);
    }
  });
});

describe('wording', () => {
  it('has no Sorry, Please, exclamation marks or the word code', () => {
    const all: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'string') all.push(v);
      else if (typeof v === 'function') all.push(String((v as (n: number) => string)(1)), String((v as (n: number) => string)(2)));
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(PAGES_TEXT);
    for (const s of all) {
      expect(s, s).not.toMatch(/\bsorry\b/i);
      expect(s, s).not.toMatch(/\bplease\b/i);
      expect(s, s).not.toMatch(/!/);
      expect(s, s).not.toMatch(/\bcode\b/i);
    }
  });
});
