// Which websites a person works on, as the owner chooses it on the Team screen (the server keeps and checks it:
// site/cms-worker/src/sites.js). 'all' = every website, also one added later; else the list of site ids.
import type { SiteInfo } from './sites';

export type SitesChoice = 'all' | string[];

/** The server's answer for one person, read defensively: anything unknown is "every website" only when it says so. */
export function asSitesChoice(v: unknown): SitesChoice {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  return 'all';
}

/** The choice of the form: all, or the ticked websites in the list's order. Null when nothing is ticked (not a choice). */
export function choiceFrom(all: boolean, picked: readonly string[], sites: readonly SiteInfo[]): SitesChoice | null {
  if (all) return 'all';
  const ids = sites.map((s) => s.id).filter((id) => picked.includes(id));
  return ids.length ? ids : null;
}

export function sameChoice(a: SitesChoice | null, b: SitesChoice | null): boolean {
  if (a === null || b === null) return a === b;
  if (a === 'all' || b === 'all') return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** One line for the list: "All websites", or the names. A website the app does not know by name is shown by its id. */
export function sitesLine(choice: SitesChoice, sites: readonly SiteInfo[]): string {
  if (choice === 'all') return TEAM_SITES_TEXT.all;
  if (!choice.length) return TEAM_SITES_TEXT.none;
  return choice.map((id) => sites.find((s) => s.id === id)?.name ?? id).join(', ');
}

export const TEAM_SITES_TEXT = {
  legend: 'Websites',
  all: 'All websites',
  none: 'No website',
  allHint: 'Also a website added later.',
  hint: 'They see and work on these only. Nothing shows them that other websites exist.',
  pickOne: 'Choose at least one website.',
  save: 'Save websites',
  saved: 'Websites saved. Their sessions ended.',
} as const;
