// The Ctrl+K command palette's model (spec 5.8): the commands one person may run and the ranking of a query. Pure, so
// it is unit tested; ui/Palette.svelte draws it and Shell.svelte gives it the actions.
//
// Who sees what: "Go to" is the menu itself (shell/nav.ts navFor: the screens that exist and that this person may
// open), so a later task's page appears here by itself. Posts are the rows GET /v1/posts already returned to the
// renderer (no new fetch): published posts and, for a publisher, only their own drafts (the server already filters;
// this is the second lock). Read-only rows (results, past papers) cannot be opened, so they are not offered. Nothing
// here runs a destructive step directly: Sign out goes through the shell's own flow (save first, then the warning).
import type { Me } from './forms';
import type { PostRow } from './posts';
import { BUILT, type Page } from './pages';
import { navFor } from '../shell/nav';
import type { SiteInfo } from './sites';
import type { Pref } from '../theme/tokens';
import type { IconName } from '../ui/icons';

export type Group = 'Go to' | 'Posts' | 'Actions';

export interface Command {
  id: string;
  label: string;
  group: Group;
  /** More words that find it (a post's address). */
  keywords?: string;
  /** A short second line (a post's status). */
  hint?: string;
  icon?: IconName;
  run: () => void;
}

export interface PaletteActions {
  open(p: Page): void;
  edit(row: PostRow): void;
  newPost(): void;
  setTheme(p: Pref): void;
  visitSite(): void;
  signOut(): void;
  shortcuts(): void;
}

const STATUS: Record<PostRow['status'], string> = { draft: 'Draft', live: 'Published', 'live+draft': 'Published, with changes' };

/** Whether the row is offered. Read-only rows cannot be opened. Drafts: the server sends a publisher only their own
 * (filtered by author id), so the list is already what they may see; the draft's `author` name is not a key. */
function mayList(_m: Me, r: PostRow): boolean {
  return !r.readOnly;
}

/** Every command this person may run. `built`: the screens that exist (the app's own list unless a test passes one).
 * `site`: the website being worked on; "Go to" offers only the screens it has, and no search word names another website. */
export function commandsFor(m: Me | null, rows: PostRow[], act: PaletteActions, built: ReadonlySet<Page> = BUILT, site: SiteInfo | null = null): Command[] {
  if (!m) return [];
  let host = 'mayobebros.com';
  try {
    if (site) host = new URL(site.origin).host.replace(/^www\./, '');
  } catch {
    /* an origin that is not one: the plain words still find the command */
  }
  const go: Command[] = navFor(m, built, site).flatMap((s) =>
    s.items.map((i) => ({ id: `go-${i.id}`, label: i.label, group: 'Go to' as const, keywords: s.label, icon: i.icon, run: () => act.open(i.id) })),
  );
  const actions: Command[] = [
    { id: 'act-new', label: 'New post', group: 'Actions', icon: 'plus', keywords: 'write create article', run: () => act.newPost() },
    { id: 'act-light', label: 'Light theme', group: 'Actions', icon: 'sun', keywords: 'mode appearance', run: () => act.setTheme('light') },
    { id: 'act-dark', label: 'Dark theme', group: 'Actions', icon: 'moon', keywords: 'mode appearance night', run: () => act.setTheme('dark') },
    { id: 'act-system', label: 'System theme', group: 'Actions', icon: 'monitor', keywords: 'mode appearance auto', run: () => act.setTheme('system') },
    { id: 'act-site', label: 'Visit site', group: 'Actions', icon: 'house', keywords: `${host} open website`, run: () => act.visitSite() },
    { id: 'act-keys', label: 'Keyboard shortcuts', group: 'Actions', icon: 'keyboard', keywords: 'keys help', run: () => act.shortcuts() },
    { id: 'act-signout', label: 'Sign out', group: 'Actions', icon: 'log-out', keywords: 'log out leave', run: () => act.signOut() },
  ];
  const posts: Command[] = rows
    .filter((r) => mayList(m, r))
    .map((r, i) => ({
      id: `post-${i}`,
      label: r.title || r.slug || 'Untitled post',
      group: 'Posts' as const,
      keywords: r.slug,
      hint: STATUS[r.status],
      icon: (r.status === 'draft' ? 'file-pen' : 'file-text') as IconName,
      run: () => act.edit(r),
    }));
  return [...go, ...actions, ...posts];
}

/** Lower case, accents dropped ("Élève" -> "eleve"), so a query matches however it is typed. */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How well one query word fits a text (lower is better), or -1: 0 the text starts with it, 1 a word starts with it,
 * 2 it is inside a word. */
function fit(text: string, w: string): number {
  if (text.startsWith(w)) return 0;
  if (words(text).some((x) => x.startsWith(w))) return 1;
  return text.includes(w) ? 2 : -1;
}

/** The best `limit` commands for the query (all words must match; the label counts before the keywords). An empty
 * query gives the first commands in their order. */
export function rank(commands: Command[], query: string, limit = 8): Command[] {
  const q = normalize(query).trim();
  if (!q) return commands.slice(0, limit);
  const qw = q.split(/\s+/);
  const scored: { c: Command; s: number; i: number }[] = [];
  commands.forEach((c, i) => {
    const label = normalize(c.label);
    const keys = normalize(c.keywords ?? '');
    let total = label.startsWith(q) ? -1 : 0; // the whole query at the start of the label first
    for (const w of qw) {
      const a = fit(label, w);
      const b = keys ? fit(keys, w) : -1;
      if (a < 0 && b < 0) return;
      total += a >= 0 ? a : 3 + b;
    }
    scored.push({ c, s: total, i });
  });
  return scored.sort((x, y) => x.s - y.s || x.i - y.i).slice(0, limit).map((x) => x.c);
}

/** The ranked list under group headings: groups in the order of their best result, the rank order inside each. The
 * listbox's option order is this order (flattened), so Up and Down follow what is seen. */
export function grouped(list: Command[]): { group: Group; items: Command[] }[] {
  const out: { group: Group; items: Command[] }[] = [];
  for (const c of list) {
    let g = out.find((x) => x.group === c.group);
    if (!g) out.push((g = { group: c.group, items: [] }));
    g.items.push(c);
  }
  return out;
}
