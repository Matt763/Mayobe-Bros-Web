// The editor's preview runs the site's own Markdown code: for real posts its article HTML must equal what the build
// puts inside .article-content (scripts/build.mjs: bodyFacts(body, isHtml, localizeHtml), then render.mjs post()).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFrontMatter } from '@site/frontmatter.mjs';
import { bodyFacts } from '@site/validate.mjs';
import { renderPreview, PREVIEW_CSP, PREVIEW_SANDBOX } from '../src/renderer/lib/preview';

const ROOT = fileURLToPath(new URL('../site/', import.meta.url));
const previewComponent = readFileSync(fileURLToPath(new URL('../src/renderer/components/Preview.svelte', import.meta.url)), 'utf8');
const post = (slug: string) => parseFrontMatter(readFileSync(`${ROOT}content/posts/${slug}.md`, 'utf8')) as { data: Record<string, unknown>; body: string };

/** The inner HTML of .article-content in a page (the preview's or the expected one). */
function articleOf(page: string): string {
  const m = /<div class="article-content" id="article">\n([\s\S]*?)\n {6}<\/div><!--\/article-content-->/.exec(page);
  if (!m) throw new Error('no .article-content');
  return m[1];
}

// The build's localizeHtml (scripts/build.mjs) makes a relative picture root-absolute and adds its width and height
// (it reads the file); the preview points the same addresses at the live site and cannot read sizes. Both differences
// are undone here so the rest must match character for character.
const normPreview = (h: string) => h.replace(/="https:\/\/mayobebros\.com\//g, '="/');
const normBuild = (h: string) =>
  h.replace(/<img\b([^>]*?)\ssrc="(?!https?:|\/\/|data:|\/)([^"]+)"([^>]*)>/gi, (_m, pre, src, post) => `<img${pre} src="/${src}"${post}>`);
const noDims = (h: string) => h.replace(/<img\b[^>]*>/gi, (t) => t.replace(/\s(?:width|height)="\d+"/g, ''));
const expected = (body: string) => noDims(normBuild(bodyFacts(body, false).html));
// hrefs and posters the build leaves relative (assets/...) are absolute in the preview
const relAssets = (h: string) => h.replace(/\b(href|src|poster)="assets\//g, '$1="/assets/');

const opts = { media: new Map<string, string>(), dark: false, width: 'desktop' as const };

describe('renderPreview: the same article HTML as the build', () => {
  for (const slug of ['how-to-find-an-internship-in-tanzania-real-or-fake', 'jobs-for-pcm-combination', 'gta-6-cheat-codes-list-ps5-xbox', 'combination-na-aina-ya-kazi-utakayofanya']) {
    it(slug, () => {
      const { data, body } = post(slug);
      const page = renderPreview(data, body, opts);
      expect(noDims(normPreview(articleOf(page)))).toBe(relAssets(expected(body)));
      expect(articleOf(page).length).toBeGreaterThan(2000);
    });
  }
});

describe('renderPreview: page frame', () => {
  const { data, body } = post('how-to-find-an-internship-in-tanzania-real-or-fake');

  it('inlines the site stylesheet and carries its own strict policy', () => {
    const page = renderPreview(data, body, opts);
    expect(page.startsWith('<!doctype html>')).toBe(true);
    expect(page).toContain(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`);
    expect(PREVIEW_CSP).toBe("default-src 'none'; img-src data: https://mayobebros.com; style-src 'unsafe-inline'; media-src https://mayobebros.com");
    expect(page).toContain('.article-content'); // a rule of css/style.css
    expect(page.length).toBeGreaterThan(100_000);
    expect(page).not.toMatch(/<script\b/i);
    expect(page).not.toMatch(/<link\b/i);
  });

  it('light and dark follow the site (:root.dark), widths are marked', () => {
    expect(renderPreview(data, body, { ...opts, dark: true })).toMatch(/<html lang="en" class="dark"/);
    expect(renderPreview(data, body, opts)).toMatch(/<html lang="en" class="">/);
    expect(renderPreview(data, body, { ...opts, width: 'phone' })).toContain('data-width="phone"');
  });

  it('shows the title and excerpt escaped in the hero', () => {
    const page = renderPreview({ title: 'Habari <b>za</b> leo 🎉', excerpt: 'A & B' }, 'Hello.', opts);
    expect(page).toContain('<h1 class="hero-title">Habari &lt;b&gt;za&lt;/b&gt; leo 🎉</h1>');
    expect(page).toContain('<p class="hero-sub">A &amp; B</p>');
  });

  it('draft pictures become data URLs; other site addresses point at the live site', () => {
    const media = new Map([['new-cover.webp', 'data:image/webp;base64,UklGRg==']]);
    const md = '![A desk with books](assets/posts/new-cover.webp)\n\n![Old](assets/posts/old.webp)\n\n[Read](/post/x/) and [pdf](assets/pdf/a.pdf)\n';
    const page = renderPreview({ title: 'T', image: 'assets/posts/new-cover.webp' }, md, { ...opts, media });
    const art = articleOf(page);
    expect(art).toContain('src="data:image/webp;base64,UklGRg=="');
    expect(art).toContain('src="https://mayobebros.com/assets/posts/old.webp"');
    expect(art).toContain('href="https://mayobebros.com/post/x/"');
    expect(art).toContain('href="https://mayobebros.com/assets/pdf/a.pdf"');
    // the cover is the hero picture
    expect(page).toMatch(/<img class="hero-img" src="data:image\/webp;base64,UklGRg=="/);
  });

  it('a post body cannot add scripts, frames or remote styles (the site neutralises them, the policy blocks the rest)', () => {
    const page = renderPreview({ title: 'T' }, '<script>alert(1)</script>\n\n<iframe src="https://evil.example"></iframe>\n\n<img src=x onerror=alert(1)>', opts);
    expect(articleOf(page)).not.toMatch(/<script|<iframe|onerror=/i);
  });
});

describe('the preview frame stays closed', () => {
  it('the sandbox is exactly allow-same-origin (never scripts) and the page policy still starts with default-src none', () => {
    expect(PREVIEW_SANDBOX).toBe('allow-same-origin');
    expect(PREVIEW_CSP.startsWith("default-src 'none'")).toBe(true);
    expect(PREVIEW_CSP).not.toMatch(/script-src/);
    // the component uses the constant, and nothing in it adds allow-scripts
    expect(previewComponent).toMatch(/sandbox=\{PREVIEW_SANDBOX\}/);
    expect(previewComponent).not.toMatch(/allow-scripts/);
  });
  it('the page carries that policy', () => {
    const page = renderPreview({ title: 'T' }, 'Hello', { media: new Map(), dark: false, width: 'desktop' });
    expect(page).toContain(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`);
  });
});
