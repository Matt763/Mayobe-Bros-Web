// The website chosen last on this computer (userData/site.json). Only a hint for the next start: the server's list decides
// which sites exist (api.site.load), and a file that cannot be read or names anything odd counts as no choice.
import { readFileSync, writeFileSync } from 'node:fs';
import { SITE_ID_RE } from './sitePaths';

export function readSiteChoice(file: string): string | null {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const id = (v as { site?: unknown } | null)?.site;
    return typeof id === 'string' && SITE_ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function writeSiteChoice(file: string, site: string | null): void {
  if (!site || !SITE_ID_RE.test(site)) return;
  try {
    writeFileSync(file, `${JSON.stringify({ site })}\n`, { mode: 0o600 });
  } catch {
    /* the choice is only a convenience: the app still works on the site, it just starts on the first one next time */
  }
}
