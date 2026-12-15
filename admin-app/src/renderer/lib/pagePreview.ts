// The Pages editor's live preview: the page text inside the site's own page markup, styled by the site's own css/style.css, as a whole
// HTML document for <iframe sandbox srcdoc> (no scripts run; its own strict policy). The site's {{tokens}} are filled the way the build
// would: addresses become the live site's, email addresses and names are shown as they would read, blocks that exist only while a
// feature is on are shown, and the forms (contact, sign-up, counter switch) are a quiet grey box saying where they appear.
import { escapeHtml } from '@site/markdown.mjs';
import { SITE_ORIGIN, PREVIEW_CSP, CSS, EXTRA, type PreviewWidth } from './preview';

const NOTE = (what: string) => `<div class="page-preview-slot">(${escapeHtml(what)} appears here)</div>`;

/** The body with tokens filled for the preview. Exported for tests. */
export function fillTokens(body: string): string {
  return body
    .replace(/\{\{\^[a-z-]+\}\}[\s\S]*?\{\{\/[a-z-]+\}\}/g, '') // shown only while a feature is OFF: left out
    .replace(/\{\{[#/][a-z-]+\}\}/g, '')
    .replace(/\{\{base\}\}/g, SITE_ORIGIN)
    .replace(/\{\{contact-form\}\}/g, NOTE('The contact form'))
    .replace(/\{\{signup-form\}\}/g, NOTE('The newsletter sign-up'))
    .replace(/\{\{stats-optout\}\}/g, NOTE('The button to stop counting visits'))
    .replace(/\{\{email:(general|support|executive)\}\}/g, (_m, k: string) => `<a href="mailto:${k}@example.com">${k}@example.com</a>`)
    .replace(/\{\{mail:(general|support|executive)\}\}/g, (_m, k: string) => `${k}@example.com`)
    .replace(/\{\{site-name\}\}/g, 'Mayobe Bros')
    .replace(/\{\{site-url\}\}/g, SITE_ORIGIN)
    .replace(/\{\{updated\}\}/g, 'the date of the last update')
    .replace(/\{\{[^{}\n]{1,60}\}\}/g, '');
}

/** Site-relative addresses (root-absolute and assets/...) point at the live site; a new picture of this page is a data: URL. */
export function pageUrls(html: string, media: Map<string, string>): string {
  return html.replace(/\b(src|href)="(\/(?!\/)[^"]*|assets\/[^"]*)"/g, (_m, attr: string, url: string) => {
    const rel = url.replace(/^\//, '');
    const pic = /^assets\/img\/pages\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/.exec(rel);
    return `${attr}="${pic && media.has(pic[1]) ? media.get(pic[1]) : `${SITE_ORIGIN}/${rel}`}"`;
  });
}

export function renderPagePreview(title: string, body: string, opts: { media: Map<string, string>; dark: boolean; width: PreviewWidth }): string {
  const html = pageUrls(fillTokens(body), opts.media);
  return `<!doctype html>
<html lang="en" class="${opts.dark ? 'dark' : ''}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
<style>${EXTRA}
.page-preview-slot { margin: 1rem 0; padding: 1rem; border: 1px dashed currentColor; border-radius: 8px; opacity: 0.7; text-align: center; }
.hero.hero-post { min-height: 10rem; }
</style>
</head>
<body data-width="${opts.width}">
<main id="main">
<section class="hero hero-post hero-preview-blank">
  <div class="hero-inner wrap"><h1 class="hero-title">${escapeHtml(title)}</h1></div>
</section>
<div class="preview-main"><div class="article-content page-content">
${html}
</div></div>
</main>
</body>
</html>`;
}
