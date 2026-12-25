// NECTA Results: opens the private live preview in the person's browser. The window hands over the address the server gave; this
// file opens it only when it is a preview address and nothing else: https://mayobebros.com/necta-run/p/<43 characters>/..., and in a
// build that is not packaged the same path on this computer (the test server). No name, password, other port, query or fragment.
const PREVIEW = /^\/necta-run\/p\/[A-Za-z0-9_-]{43}\/[A-Za-z0-9/_.-]*$/;
/** After one opening, the next within this time is ignored (a double press). */
export const PREVIEW_GAP_MS = 1000;

export function previewAddress(link: string, packaged: boolean): string | null {
  if (/[\s\\%]/.test(link)) return null; // a parser would quietly drop or turn these
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const site = u.origin === 'https://mayobebros.com';
  const local = !packaged && u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port !== '';
  if (!(site || local) || u.username || u.password || u.search || u.hash || !PREVIEW.test(u.pathname)) return null;
  return u.href;
}

/** Answers whether the browser was asked to open it. */
export function createOpenPreview({ openExternal, packaged, now = Date.now }: { openExternal: (url: string) => Promise<void>; packaged: boolean; now?: () => number }) {
  let last = -Infinity;
  return async (link: string): Promise<boolean> => {
    const href = previewAddress(link, packaged);
    if (!href || now() - last < PREVIEW_GAP_MS) return false;
    last = now();
    try {
      await openExternal(href);
      return true;
    } catch {
      return false; // no browser on this computer
    }
  };
}
