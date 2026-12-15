// The editor's live preview: the site's own Markdown code (scripts/lib/validate.mjs bodyFacts, the same call the build
// makes) inside the site's article markup (scripts/lib/render.mjs post() and hero()), styled by the site's own
// css/style.css. The result is a whole HTML page for <iframe sandbox="" srcdoc>: no scripts run in it, it has its own
// strict policy, so a post body can load pictures and media only from the live site or from data: URLs.
import { bodyFacts } from '@site/validate.mjs';
import { escapeHtml } from '@site/markdown.mjs';
import siteCss from '@sitecss/style.css?raw';

export const SITE_ORIGIN = 'https://mayobebros.com';
/** The preview frame's sandbox: its own origin only, so the editor can keep the scroll place across redraws. Never
 *  allow-scripts (with allow-same-origin it would let the page lift its own sandbox). */
export const PREVIEW_SANDBOX = 'allow-same-origin';
export const PREVIEW_CSP = `default-src 'none'; img-src data: ${SITE_ORIGIN}; style-src 'unsafe-inline'; media-src ${SITE_ORIGIN}`;

export type PreviewWidth = 'desktop' | 'phone';
/** What the preview keeps when it moves between "Side by side" and "Drawer": width, colours, scroll place, and
 * whether the new place should take the focus back to its place button. */
export type PreviewView = { width: PreviewWidth; dark: boolean; y: number; focusPlace: boolean };
export interface PreviewOptions {
  /** Draft pictures by file name (assets/posts/<name>) as data: URLs. */
  media: Map<string, string>;
  dark: boolean;
  width: PreviewWidth;
}

// Root-relative addresses inside the stylesheet (background pictures) point at the live site too.
export const CSS = siteCss.replace(/url\((['"]?)\/(?!\/)/g, `url($1${SITE_ORIGIN}/`);

// Only what the preview needs on top of the site's rules: the article column centred, no motion.
// No entrance animations: the page is drawn again after every pause in typing, and the site's hero would fade in
// each time.
export const EXTRA = `
*, *::before, *::after { animation: none !important; transition: none !important; }
body { min-height: 100vh; }
.preview-main { max-width: 46rem; margin: 0 auto; padding: 1.5rem 1.25rem 4rem; }
.hero.hero-post { min-height: 18rem; }
.hero-preview-blank { background: linear-gradient(135deg, #0b1a3a, #1e3a9e); } /* no cover yet: the site's navy in light and dark */
`;

/** A site address as the live site would serve it; a draft picture as its data: URL. */
function siteUrl(path: string, media: Map<string, string>): string {
  const rel = path.replace(/^\//, '');
  const draft = /^assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)$/.exec(rel);
  if (draft && media.has(draft[1])) return media.get(draft[1])!;
  return `${SITE_ORIGIN}/${rel}`;
}

/** Points the article's site addresses (assets/..., /...) at the live site, and draft pictures at their data: URLs. */
export function rewriteUrls(html: string, media: Map<string, string>): string {
  // the value is already escaped by the Markdown code; only a prefix (or a data: URL, which has no special characters) changes
  return html.replace(/\b(src|href|poster)="(\/(?!\/)[^"]*|assets\/[^"]*)"/g, (_m, attr: string, url: string) => `${attr}="${siteUrl(url, media)}"`);
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** The full preview page for this front matter and body. */
export function renderPreview(data: Record<string, unknown>, body: string, opts: PreviewOptions): string {
  const facts = bodyFacts(body, false);
  const html = rewriteUrls(facts.html, opts.media);
  const cover = text(data.heroImage) || text(data.image);
  const coverAlt = text(data.heroImage) ? text(data.heroImageAlt) : text(data.imageAlt);
  const img = cover && /^\/?assets\//.test(cover)
    ? `<img class="hero-img" src="${escapeHtml(siteUrl(cover, opts.media))}" alt="${escapeHtml(coverAlt)}">`
    : '';
  const title = text(data.title) || 'Untitled post';
  const sub = text(data.excerpt);
  return `<!doctype html>
<html lang="en" class="${opts.dark ? 'dark' : ''}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
<style>${EXTRA}</style>
</head>
<body data-width="${opts.width}">
<main id="main">
<article class="post">
<section class="hero hero-post${img ? '' : ' hero-preview-blank'}">
  ${img}
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="hero-inner wrap">
    <h1 class="hero-title">${escapeHtml(title)}</h1>
    ${sub ? `<p class="hero-sub">${escapeHtml(sub)}</p>` : ''}
  </div>
</section>
<div class="preview-main">
      <div class="article-content" id="article">
${html}
      </div><!--/article-content-->
</div>
</article>
</main>
</body>
</html>`;
}
