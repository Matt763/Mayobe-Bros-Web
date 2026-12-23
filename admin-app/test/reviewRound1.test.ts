// Fix round 1 after the independent review of 76d732524 and 321db28d3 (2026-12-14). Every value is made up.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { createApi, cleanData, ERROR_TEXT_MAX } from '../src/main/api';
import { ROUTES } from '../src/main/routes';
import { registerIpc } from '../src/main/ipc';
import { CHANNELS } from '../src/shared/ipc';
import { checkPassword } from '../src/renderer/lib/passwordPolicy';
import { calmText, checklistRows, firstFieldToFix } from '../src/renderer/lib/passwordChecklist';
import { MESSAGES, signInMessage } from '../src/renderer/lib/forms';
import { TEAM_TEXT, SHOWN_MS, resetResult } from '../src/renderer/lib/team';
import { plainText } from '../src/renderer/lib/format';
import GatedButton from '../src/renderer/ui/GatedButton.svelte';

const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const u = (...cp: number[]) => String.fromCodePoint(...cp);
const KEY = 'K'.repeat(42) + 'A';
const SALT = { salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } };
const label = (() => '') as never;

function makeApi(answer: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const derive = vi.fn(async () => KEY);
  const api = createApi({ baseUrl: 'http://127.0.0.1:8790', fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'D'.repeat(42) + 'A', derive });
  return { api, calls, derive };
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

describe('1. a 128-emoji password works end to end, 129 is refused plainly', () => {
  const emoji = (n: number) => u(0x1f600).repeat(n);
  const strong128 = 'AAaa111!' + emoji(120); // 128 code points, 248 UTF-16 units
  it('the policy takes it, the API layer takes it, the IPC schema takes it', async () => {
    expect(strong128.length).toBe(248);
    expect(checkPassword(strong128).allMet).toBe(true);
    const a = makeApi((url) => (url.includes('salt') ? json(SALT) : json({ error: 'sign_in_failed' }, 401)));
    await expect(a.api.login('dev.owner', emoji(128))).resolves.toBeTruthy(); // signing in is never format-gated
    expect(a.derive).toHaveBeenCalled();
    const b = makeApi((url) => (url.includes('salt') ? json(SALT) : json({ error: 'temp_password_invalid' }, 401)));
    await expect(b.api.createPassword('dev.owner', 'Ab3!Ab3&Ab3k', strong128)).resolves.toBeTruthy();
    expect(b.derive).toHaveBeenCalled();
    // IPC boundary
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const api = { call: vi.fn(), login: vi.fn(async () => ({ ok: true, data: {} })), acceptInvite: vi.fn(), createPassword: vi.fn(async () => ({ ok: true, data: {} })), submitCodes: vi.fn(), resendCode: vi.fn(), cancelSignIn: vi.fn(), unlock: vi.fn(), changePassword: vi.fn(), state: vi.fn() };
    registerIpc({
      ipcMain: { handle: (c: string, f: never) => void handlers.set(c, f), on: vi.fn() },
      api: api as never, pickPhoto: vi.fn(), saveText: vi.fn(), copyText: vi.fn(), setThemePref: vi.fn(), themeNow: vi.fn(), isTrusted: () => true,
    } as never);
    await expect(Promise.resolve(handlers.get(CHANNELS.login)!({}, 'dev.owner', emoji(128)))).resolves.toBeTruthy();
    expect(api.login).toHaveBeenCalledTimes(1);
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.login)!({}, 'dev.owner', emoji(129)))).rejects.toThrow();
    expect(api.login).toHaveBeenCalledTimes(1);
  });
  it('129 code points is refused before any key is derived, with the checklist saying why in plain words', async () => {
    const b = makeApi((url) => (url.includes('salt') ? json(SALT) : json({ ok: true })));
    await expect(b.api.createPassword('dev.owner', 'Ab3!Ab3&Ab3k', 'AAaa111!' + emoji(121))).rejects.toThrow();
    expect(b.derive).not.toHaveBeenCalled();
    expect(calmText('AAaa111!' + emoji(121), { used: true })).toBe('Use at most 128 characters.');
  });
});

describe('2. the gated button is aria-disabled and focusable; every activation is refused in script', () => {
  const off = ssr(GatedButton, { props: { enabled: false, describedBy: 'x-summary', children: label } }).body;
  it('markup: aria-disabled="true" and NO disabled attribute while gated; disabled only while busy', () => {
    const tag = /<button[^>]*>/.exec(off)![0];
    expect(tag).toContain('aria-disabled="true"');
    expect(tag).not.toMatch(/\sdisabled(\s|=|>)/);
    expect(tag).not.toContain('tabindex');
    const busy = /<button[^>]*>/.exec(ssr(GatedButton, { props: { enabled: true, busy: true, children: label } }).body)![0];
    expect(busy).toMatch(/\sdisabled(\s|=|>)/);
  });
  it('script: a click while gated is prevented and stopped, the summary is spoken, onblocked is called', () => {
    const src = file('../src/renderer/ui/GatedButton.svelte');
    expect(src).toMatch(/function activate\(e: MouseEvent\) \{\s+if \(!enabled\) \{[^}]*?e\.preventDefault\(\);\s+e\.stopPropagation\(\);/);
    expect(src).toContain('onclick={activate}');
    expect(src).toContain('role="status"');
    expect(src).toContain('textContent');
    expect(src).toContain('onblocked?.()');
  });
  it('every form that submits re-checks its own rules (Enter in a field, form submit)', () => {
    const si = file('../src/renderer/screens/SignIn.svelte');
    expect(si).toContain('if (busy || !createReady) return;');
    expect(si).toContain('if (busy || !signinReady) return;');
  });
});

describe('3. focus and one sentence when the button is pressed too early', () => {
  it('goes to the first field that needs attention', () => {
    const ids = { password: 'a-new', again: 'a-again' };
    expect(firstFieldToFix('abc', 'abc', ids)).toBe('a-new');
    expect(firstFieldToFix('AAaa111!ab', 'x', ids)).toBe('a-again');
  });
  it('a mismatch is said once: the confirm field says it, the summary says the same words, the match row stays calm', () => {
    expect(MESSAGES.mismatch).toBe('Passwords do not match.');
    const rows = checklistRows('AAaa111!ab', 'x', { used: true, confirmUsed: true, blurred: true, confirmBlurred: true });
    expect(rows.find((r) => r.id === 'match')!.emph).toBe(false);
    const si = file('../src/renderer/screens/SignIn.svelte');
    expect(si).toContain("if (id === 'si-again' && again.length > 0 && again !== password) return false;");
    expect(file('../src/renderer/ui/GatedButton.svelte')).toContain('moved === false');
  });
});

describe('4. a timed-out step says so', () => {
  it('flow_gone maps to the timeout sentence, and "Send it again" sets it after the sign-in window clears its notice', () => {
    expect(MESSAGES.stepTimedOut).toBe('That step timed out. Sign in again.');
    expect(signInMessage({ ok: false, status: 0, error: 'flow_gone' })).toBe('That step timed out. Sign in again.');
    const si = file('../src/renderer/screens/SignIn.svelte');
    expect(si).toMatch(/await toSignIn\(\);[^\n]*\n\s+notice\.set\(MESSAGES\.stepTimedOut\);/);
    expect(si).not.toContain("MESSAGES.wrong : signInMessage(r)");
  });
});

describe('5. a wrong temporary password costs nothing already typed', () => {
  it('the new password and its copy and the temporary password stay; the sentence is the generic one with the wait', () => {
    const si = file('../src/renderer/screens/SignIn.svelte');
    const block = si.slice(si.indexOf("r.error === 'temp_password_invalid'"), si.indexOf('formError = createMessage(r);'));
    expect(block).not.toMatch(/\btemp = ''/);
    expect(block).not.toMatch(/\bpassword = ''|\bagain = ''/);
    expect(si).toContain("await goto('create', 'si-new', true)");
    expect(MESSAGES.tempWrong).toBe('Temporary password is incorrect or has expired. If you are sure it is right, wait 5 minutes and try again.');
  });
});

describe('6. a shown temporary password goes away', () => {
  it('after 60 s, on lock, on leaving the page, and the DOM text is removed (shown = null)', () => {
    expect(SHOWN_MS).toBe(60_000);
    const t = file('../src/renderer/screens/Team.svelte');
    expect(t).toContain('hideTimer = setTimeout(hideShown, SHOWN_MS)');
    expect(t).toMatch(/\$effect\(\(\) => \{\s+if \(\$locked\) hideShown\(\);/);
    expect(t).toContain('onDestroy(hideShown)');
    expect(t).toMatch(/function hideShown\(\) \{[^}]*shown = null;/);
  });
  it('a reset answer without `temp` is an error, not "give them the temporary password"', () => {
    expect(resetResult({ emailed: true })).toBeNull();
    expect(TEAM_TEXT.resetNoTemp).toBe('The password was reset but could not be shown. Reset it again.');
    expect(file('../src/renderer/screens/Team.svelte')).toContain('actError = TEAM_TEXT.resetNoTemp');
  });
  it('the copy line says the clipboard clears', () => {
    expect(TEAM_TEXT.copied).toBe('Copied. Clipboard clears in 60 seconds.');
  });
});

describe('7. a password field forgets: Show resets on blur, the text goes when the app locks', () => {
  it('source', () => {
    const f = file('../src/renderer/components/PasswordField.svelte');
    expect(f).toMatch(/\$effect\(\(\) => \{\s+if \(\$locked\) \{\s+value = '';\s+shown = false;/);
    expect(f).toContain('onfocusout={leaving}');
    expect(f).toContain('shown = false');
    expect(file('../src/renderer/lib/stores.ts')).toContain("from './lockState'");
  });
});

describe('8. the clipboard guard also flushes when a session ends', () => {
  it('every event the API raises flushes first', () => {
    expect(file('../src/main/index.ts')).toMatch(/emit: \(event\) => \{\s+clipboardGuard\.flush\(\);\s+emit\(event\);/);
  });
  it('CLAUDE.md says Windows clipboard history and cloud sync cannot be cleared by the app', () => {
    expect(file('../site/CLAUDE.md')).toMatch(/clipboard history/i);
  });
});

describe('9. social hosts compare exactly; hidden characters in the raw text are refused', () => {
  const profile = ROUTES['me.profile'].body!;
  const ok = (v: string) => profile.safeParse({ social: { facebook: v } }).success;
  it('refuses look-alike hosts and control characters', () => {
    expect(ok('https://facebook.com/a')).toBe(true);
    expect(ok('https://WWW.Facebook.com/a')).toBe(true);
    expect(ok('https://evilfacebook.com/a')).toBe(false);
    expect(ok('https://facebook.com.evil.example/a')).toBe(false);
    expect(ok('https://www.www.facebook.com/a')).toBe(false);
    expect(ok('https://face\nbook.com/a')).toBe(false);
    expect(ok('https://face%0abook.com/a')).toBe(false);
    expect(ok('https://facebook.com/a\tb')).toBe(false);
    expect(ok('https://facebook.com/a' + u(0x2028))).toBe(false);
    expect(ok(' https://facebook.com/a')).toBe(false);
  });
  it('reserved names: com0, lpt0 and the superscript forms', async () => {
    const { isReservedName } = await import('../src/shared/reserved');
    for (const n of ['com0', 'LPT0', 'com¹', 'lpt².txt', 'COM³ ']) expect(isReservedName(n), n).toBe(true);
    expect(isReservedName('com10')).toBe(false);
  });
});

describe('9. server text is cleaned deeply, by code points, with the longer invisible set', () => {
  it('nested arrays and objects, the extra invisible characters and an unsplit surrogate pair', async () => {
    const dirty = 'a' + u(0xe0041) + u(0xfe0f) + u(0x34f) + u(0x180b) + u(0x3164) + u(0xffa0) + u(0x115f) + 'b';
    expect(plainText(dirty)).toBe('ab');
    expect(plainText('x' + u(0xe0100) + 'y')).toBe('xy');
    const emoji = u(0x1f600);
    const long = 'z'.repeat(ERROR_TEXT_MAX - 1) + emoji + 'tail';
    const a = makeApi(() => json({ error: 'invalid', list: ['q' + u(0x202e), { deep: 'k' + u(0x200b) + 'l', n: 3 }], fields: { f: long } }, 422));
    const r = (await a.api.call('site')) as Record<string, any>;
    // an unauthenticated call is 423/401-style; use the sign-in path which returns the same cleaned shape
    void r;
    const b = makeApi((url) => (url.includes('salt') ? json(SALT) : json({ error: 'sign_in_failed', list: ['q' + u(0x202e) + 'r', { deep: 'k' + u(0x200b) + 'l', n: 3 }], note: long }, 401)));
    const out = (await b.api.login('dev.owner', 'pw')) as Record<string, any>;
    expect(out.list[0]).toBe('qr');
    expect(out.list[1]).toEqual({ deep: 'kl', n: 3 });
    expect([...out.note].length).toBeLessThanOrEqual(ERROR_TEXT_MAX);
    expect(out.note.endsWith(u(0xd83d))).toBe(false); // no half of a pair
    expect(out.note.endsWith(emoji)).toBe(true);
  });
  it('a success answer loses direction overrides and tag characters but keeps line breaks, tabs and joiners', async () => {
    const body = 'line one\nline\ttwo ' + u(0x200d) + 'x' + u(0x202e) + 'evil' + u(0xe0041) + u(0x2067);
    const r = cleanData({ items: [{ body }, 'p' + u(0x2066)], n: 1, ok: true }) as { items: [{ body: string }, string]; n: number };
    expect(r.items[0].body).toBe('line one\nline\ttwo ' + u(0x200d) + 'x' + 'evil');
    expect(r.items[1]).toBe('p');
    expect(r.n).toBe(1);
    expect(file('../src/main/api.ts')).toContain('data: cleanData(data)');
  });
});

describe('10. identifiers go as typed, trimmed only', () => {
  it('"Mclean.Mbaga" is not lower-cased; padding spaces go; nothing else changes', async () => {
    const a = makeApi((url) => (url.includes('salt') ? json(SALT) : json({ error: 'sign_in_failed' }, 401)));
    await a.api.login('  Mclean.Mbaga  ', 'pw');
    const bodies = a.calls.map((c) => JSON.parse(String(c.init.body)));
    expect(bodies[0]).toEqual({ identifier: 'Mclean.Mbaga' });
    expect(bodies[1]).toMatchObject({ identifier: 'Mclean.Mbaga' });
  });
  it('the 1 MB editor cap lets a longer draft be shortened', () => {
    const e = file('../src/renderer/screens/Editor.svelte');
    expect(e).toContain('tr.newDoc.length < tr.startState.doc.length');
  });
});

describe('11. wording: a person to contact is the Administrator', () => {
  it('no "ask / contact / tell the owner" and no "the owner sent / gave you" left in shipped text', () => {
    const files = ['lib/forms.ts', 'lib/otp.ts', 'lib/team.ts', 'screens/SignIn.svelte', 'screens/Account.svelte', 'screens/Unlock.svelte', 'screens/Team.svelte'];
    for (const f of files) {
      for (const [i, line] of file(`../src/renderer/${f}`).split('\n').entries()) {
        const t = line.trim();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
        expect(/(ask|contact|tell|email|message)\s+the\s+owner|the\s+owner\s+(sent|gave)/i.test(line), `${f}:${i + 1}`).toBe(false);
      }
    }
  });
});

describe('13. polish: motion rules of the checklist and the button', () => {
  const styleOf = (f: string) => { const t = file(f); return t.slice(t.indexOf('<style>')); };
  const css = styleOf('../src/renderer/ui/PasswordChecklist.svelte') + styleOf('../src/renderer/ui/GatedButton.svelte');
  it('only transform and opacity animate, plus the one stroke-dashoffset the comment justifies', () => {
    expect(css).not.toMatch(/(?:transition:|,)\s*(color|border-color|background(?:-color)?|fill|stroke(?!-dashoffset)|width|height|margin|padding|top|left|box-shadow|filter)\b/);
    expect(css).toMatch(/transition: stroke-dashoffset/);
    expect(file('../src/renderer/ui/PasswordChecklist.svelte')).toContain('stroke-dashoffset on two tiny SVG strokes');
  });
  it('the emphasis is the first unmet row only, softer than the error colour', () => {
    const rows = checklistRows('', undefined, { used: true, blurred: true });
    expect(rows.filter((r) => r.emph).map((r) => r.id)).toEqual(['upper']);
    expect(file('../src/renderer/ui/PasswordChecklist.svelte')).toContain('color-mix(in srgb, var(--err) 60%, var(--text-2))');
  });
  it('a calm sentence under the list says what to add, only after the field was left', () => {
    expect(calmText('AB', { used: true })).toBe('');
    expect(calmText('AB', { used: true, blurred: true })).toBe('Add 2 lowercase letters.'); // the NEXT unmet rule only
    expect(calmText('AAaa111!ab', { used: true, blurred: true })).toBe('');
    expect(calmText('AAaa111!ab' + u(0x200b), { used: true })).toBe('No hidden or line-break characters.');
  });
});

describe('12. cleanups', () => {
  it('the dev server no longer prints the made-up initial password, and the phone-shaped value is gone from the repository files', () => {
    const dev = file('../site/cms-worker/dev.mjs');
    expect(dev).not.toMatch(/the initial password is /);
    for (const f of ['../site/CLAUDE.md', '../e2e/first-run.spec.ts', '../test/firstRun.test.ts', '../site/cms-worker/dev.mjs']) expect(file(f)).not.toContain('0700000000');
    expect(file('../e2e/password-look.spec.ts')).not.toContain("console.log('EMPH'");
  });
});
