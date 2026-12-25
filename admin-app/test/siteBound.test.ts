// Two websites, never mixed: the rule that keeps every screen of a website tied to that website for its whole life.
//
// A screen that asks a website's own address (posts, drafts, pictures, comments, stats, pages, the site's settings) must take
// its bridge as it is made: `const cms = siteCms()` (src/renderer/lib/cms.ts). That bridge carries the turn of the website the
// screen was made on with every call, now and later, and main refuses a call made for another turn (test/siteTurn.test.ts).
// The page-wide `cms` follows whatever website is shown NOW, so an upload, a queued save or a timer of an old screen would
// reach the other website through it. This test reads every screen and module and fails when one uses the page-wide bridge
// for a website's address, so a screen added later cannot quietly reopen the hole.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES } from '../src/main/routes';
import { featureOfPath } from '../src/main/sitePaths';

const ROOT = fileURLToPath(new URL('../src/renderer', import.meta.url));
const SCOPED = new Set(Object.entries(ROUTES).filter(([, d]) => featureOfPath(d.path) !== null).map(([n]) => n));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(svelte|ts)$/.test(n) && !n.endsWith('.d.ts') ? [p] : [];
  });
}
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

/** The calls a file makes through an identifier named `cms`: every route named in the first argument (one, or the two of a
 * choice `a ? 'x' : 'y'`), else '?' when the route is worked out at run time. */
function callsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\bcms\.call\(\s*([^,)]*)/g)) {
    const named = [...m[1].matchAll(/['"`]([a-zA-Z]+\.?[a-zA-Z]*)['"`]/g)].map((x) => x[1]);
    if (named.length && !/[`$]/.test(m[1])) out.push(...named);
    else out.push('?');
  }
  return out;
}
const bound = (src: string) => /^\s*const cms = siteCms\(\);/m.test(src);
const importsLive = (src: string) => /import\s*\{[^}]*\bcms\b[^}]*\}\s*from\s*'[./]*(?:lib\/)?cms'/.test(src);

// A route worked out at run time in a file that is not a website's screen: the routes it can be, read here from the file.
const RUN_TIME: Record<string, RegExp> = {
  // its type says so: confirmRoute?: 'me.totpConfirm' | 'me.authenticatorConfirm'
  'screens/setup/PhoneStep.svelte': /confirmRoute\?: '(me\.[a-zA-Z]+)' \| '(me\.[a-zA-Z]+)';/,
};

// What follows the page on purpose, each with its reason. Anything else that asks a website's address must be bound.
const FOLLOWS_THE_PAGE: Record<string, string> = {
  'lib/postsStore.ts': 'the one shared post list: emptied before the page hears of another website (stores.ts ofOneSite), and an answer for the list before is dropped by its own counter',
};

describe('every screen of a website is tied to that website', () => {
  const all = files(ROOT).map((p) => ({ name: rel(p), src: readFileSync(p, 'utf8') }));

  it('the route table has addresses of a website and addresses of the account (the test below means something)', () => {
    for (const n of ['posts.list', 'drafts.save', 'media.put', 'comments.list', 'stats.overview', 'site', 'status', 'audience']) expect(SCOPED.has(n), n).toBe(true);
    for (const n of ['me.get', 'auth.logout', 'team.list', 'audit', 'settings.get']) expect(SCOPED.has(n), n).toBe(false);
  });

  it('a file that asks a website\'s address uses its own bridge (siteCms), never the page-wide one', () => {
    const wrong: string[] = [];
    for (const f of all) {
      let calls = callsOf(f.src);
      if (!calls.length) continue;
      const known = RUN_TIME[f.name]?.exec(f.src);
      if (known) calls = calls.flatMap((c) => (c === '?' ? known.slice(1) : [c]));
      const asksSite = calls.some((c) => c === '?' || SCOPED.has(c));
      if (!asksSite) continue;
      if (f.name in FOLLOWS_THE_PAGE) continue;
      // a module that is handed its bridge (a parameter named cms) or makes one for a run is fine; a screen takes it as it is made
      const ok = f.name.endsWith('.svelte') ? bound(f.src) && !importsLive(f.src) : !importsLive(f.src);
      if (!ok) wrong.push(`${f.name}: ${[...new Set(calls)].join(', ')}`);
    }
    expect(wrong).toEqual([]);
  });

  it('the files allowed to follow the page still exist and still ask a website\'s address (no stale entry)', () => {
    for (const name of Object.keys(FOLLOWS_THE_PAGE)) {
      const f = all.find((x) => x.name === name);
      expect(f, name).toBeTruthy();
      expect(callsOf(f!.src).some((c) => SCOPED.has(c)), name).toBe(true);
    }
  });

  it('what outlives a change of website (the shell, the sign-in, the setup) asks only addresses of the account', () => {
    for (const name of ['App.svelte', 'screens/Shell.svelte', 'screens/SignIn.svelte', 'screens/Setup.svelte', 'screens/Unlock.svelte', 'shell/TopBar.svelte', 'shell/Sidebar.svelte']) {
      const f = all.find((x) => x.name === name);
      expect(f, name).toBeTruthy();
      for (const c of callsOf(f!.src)) expect(SCOPED.has(c) || c === '?', `${name}: ${c}`).toBe(false);
      expect(bound(f!.src), `${name} must follow the page: it lives through every change of website`).toBe(false);
    }
  });

  it('the screens of a website are made again on every turn (Shell), so a bound screen never lives through one', () => {
    const shell = all.find((x) => x.name === 'screens/Shell.svelte')!.src;
    expect(shell).toMatch(/\{#key `\$\{\$siteState\.site \?\? ''\}@\$\{\$siteState\.turn\}`\}/);
    // and every screen the menu can open is inside that key block
    const block = shell.slice(shell.indexOf('{#key `${$siteState.site'), shell.indexOf('{/key}'));
    for (const tag of ['<Dashboard', '<Calendar', '<Stats', '<WildAudience', '<Quality', '<Readiness', '<Site ', '<Pages', '<Comments', '<Subscribers ', '<NectaResults ', '<Profile', '<Posts']) expect(block, tag).toContain(tag);
  });

  it('the turn is set in one place only', () => {
    const setters = all.filter((f) => /\bsetSiteTurn\(/.test(f.src) && f.name !== 'lib/cms.ts').map((f) => f.name);
    expect(setters).toEqual(['lib/stores.ts']);
  });
});
