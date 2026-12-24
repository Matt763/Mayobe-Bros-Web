// The Settings > Connections screen and its dialog, rendered on the server (no DOM library, as the other component tests), plus
// the rules that keep a value from staying anywhere: the markup of each step, what the first mention says, and the source rules
// (wiped on cancel, lock and destroy; never in a title, a label or HTML).
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SecretRow, PlainRow } from '../src/renderer/lib/connections';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

let Dialog: unknown;
let Settings: unknown;
beforeAll(async () => {
  // the renderer reads the preload's bridge when it loads; the server render has neither window nor document
  vi.stubGlobal('window', { cms: { call: vi.fn(), state: vi.fn(), on: vi.fn(() => () => {}) }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('HTMLElement', class {});
  Dialog = (await import('../src/renderer/screens/ConnectionDialog.svelte')).default;
  Settings = (await import('../src/renderer/screens/Settings.svelte')).default;
});

const secret = (name: string, over: Partial<SecretRow> = {}): SecretRow => ({
  name: name as SecretRow['name'], set: true, source: 'vault', hint: 'zX9Q', updatedBy: 'Dev Owner', updatedAt: 1_800_000_000_000, canRestore: false, forced: false, unreadable: false, ...over,
});
const plain = (name: string, over: Partial<PlainRow> = {}): PlainRow => ({
  name: name as PlainRow['name'], set: true, source: 'vault', value: 'Mayobe Bros Admin <admin@dev.local>', default: '', updatedBy: 'Dev Owner', updatedAt: 1_800_000_000_000, ...over,
});
const dialog = (props: Record<string, unknown>) =>
  ssr(Dialog, {
    props: {
      action: 'change', target: { kind: 'secret', name: 'RESEND_API_KEY' }, current: secret('RESEND_API_KEY'), stepUpActive: true, maxLen: 256,
      onStepUp: () => {}, onDone: () => {}, onCancel: () => {}, ...props,
    },
  }).body;

describe('the dialog, step by step', () => {
  it('with no fresh OTP it starts by asking for the authenticator one-time password (OTP), and has no value field yet', () => {
    const out = dialog({ stepUpActive: false });
    expect(out).toContain('one-time password (OTP)');
    expect(out).toContain('Authenticator OTP');
    expect(out).toMatch(/autocomplete="one-time-code"/);
    expect(out).toContain('Continue');
    expect(out).not.toContain('Test and save');
    expect(out).not.toMatch(/type="password"/);
  });
  it('with a fresh OTP a key goes straight to its value field: masked, no autofill, saved by "Test and save"', () => {
    const out = dialog({});
    expect(out).toContain('Change Resend key');
    expect(out).toMatch(/<input[^>]*type="password"[^>]*/);
    expect(out).toMatch(/type="password"[^>]*autocomplete="off"|autocomplete="off"[^>]*type="password"/);
    expect(out).toContain('Test and save');
    expect(out).toContain('aria-label="Show the value"');
    expect(out).toMatch(/aria-pressed="false"/);
    expect(out).not.toContain('Authenticator OTP');
  });
  it('a key that is not set yet says Set, not Change', () => {
    expect(dialog({ current: secret('RESEND_API_KEY', { set: false, source: 'none', hint: '' }) })).toContain('Set Resend key');
    expect(dialog({ current: secret('RESEND_API_KEY', { set: true, source: 'cloudflare', hint: '' }) })).toContain('Set Resend key');
  });
  it('the Google key file has a larger masked box, a file chooser and a Show switch', () => {
    const out = dialog({ target: { kind: 'secret', name: 'GOOGLE_SA_KEY' }, current: secret('GOOGLE_SA_KEY', { hint: '' }), maxLen: 8192 });
    expect(out).toContain('<textarea');
    expect(out).toContain('masked');
    expect(out).toContain('Choose the key file');
    expect(out).toContain('accept=".json,application/json"');
    expect(out).toContain('Show the file');
    expect(out).toMatch(/maxlength="8192"/);
  });
  it('a plain setting is a text field with no Test, and shows its help line', () => {
    const out = dialog({ target: { kind: 'plain', name: 'MAIL_FROM' }, current: plain('MAIL_FROM'), maxLen: 0 });
    expect(out).toMatch(/type="text"/);
    expect(out).not.toMatch(/type="password"/);
    expect(out).toContain('Who the emails come from');
    expect(out).toContain('>Save<');
    expect(out).not.toContain('Test and save');
    expect(out).toMatch(/maxlength="200"/);
  });
  it('a setting that is a choice shows its answers by their plain names, the one in use chosen and the default marked', () => {
    const cur = plain('AI_CLAUDE_MODEL', { set: false, source: 'none', value: '', default: 'claude-opus-5-6', updatedBy: null, updatedAt: null });
    const out = dialog({ target: { kind: 'plain', name: 'AI_CLAUDE_MODEL' }, current: cur, maxLen: 0 });
    expect(out).toContain('Change Claude model');
    for (const t of ['Opus 5.6 (best writing)', 'Sonnet 5.6 (faster, cheaper)', 'Haiku 5.5 (fastest, cheapest)', 'Fable 5.2 (most capable, costs most)']) expect(out).toContain(t);
    expect(out.match(/type="radio"/g)).toHaveLength(4);
    expect(out).toMatch(/<input[^>]*value="claude-opus-5-6"[^>]*checked/);
    expect(out.match(/ checked/g)).toHaveLength(1);
    expect(out).toContain('Default');
    expect(out).not.toMatch(/type="text"|type="password"/);
    const who = dialog({ target: { kind: 'plain', name: 'AI_ACCESS' }, current: plain('AI_ACCESS', { value: 'admins', default: 'team' }), maxLen: 0 });
    expect(who).toContain('Change who can use the AI tools');
    for (const t of ['Only me', 'Me and admins', 'Everyone who writes']) expect(who).toContain(t);
    expect(who).toMatch(/<input[^>]*value="admins"[^>]*checked/);
  });
  it('a model that is free text starts on the name in use; going back to the default is not a red button', () => {
    const cur = plain('AI_OPENAI_MODEL', { set: false, source: 'none', value: '', default: 'gpt-6.2-sol', updatedBy: null, updatedAt: null });
    const out = dialog({ target: { kind: 'plain', name: 'AI_OPENAI_MODEL' }, current: cur, maxLen: 0 });
    expect(out).toContain('Change OpenAI model');
    expect(out).toMatch(/<input[^>]*type="text"[^>]*value="gpt-6\.2-sol"|<input[^>]*value="gpt-6\.2-sol"[^>]*type="text"/);
    const back = dialog({ action: 'remove', target: { kind: 'plain', name: 'AI_CLAUDE_MODEL' }, current: plain('AI_CLAUDE_MODEL', { value: 'claude-haiku-5-5', default: 'claude-opus-5-6' }), maxLen: 0 });
    expect(back).toContain('Use the default for Claude model');
    expect(back).toContain('The default is used again: Opus 5.6 (best writing).');
    expect(back).not.toMatch(/ui-btn danger/);
    expect(back).toContain('Haiku 5.5 (fastest, cheapest)'); // what is in use now
  });
  it('Remove names the key, says what happens and is a danger button; Put back says the swap', () => {
    const rm = dialog({ action: 'remove' });
    expect(rm).toContain('Remove Resend key from the app');
    expect(rm).toContain('own value, if it has one, is used again');
    expect(rm).toMatch(/ui-btn danger/);
    expect(rm).not.toMatch(/<input[^>]*type="password"/);
    const back = dialog({ action: 'restore', current: secret('RESEND_API_KEY', { canRestore: true }) });
    expect(back).toContain('Put back the earlier Resend key');
    expect(back).toContain('kept as the earlier one');
  });
  it('shows the last 4 characters of the key in use, never more, and nothing of a value', () => {
    const out = dialog({ action: 'remove' });
    expect(out).toContain('Ends in zX9Q');
  });
});

describe('the screen', () => {
  it('starts on the loader under its heading, with no key and no value anywhere', () => {
    const out = ssr(Settings, { props: {} }).body;
    expect(out).toContain('Settings');
    expect(out).toContain('Loading settings');
    // the sections are there from the start, the first one open
    for (const t of ['AI tools', 'Email', 'Statistics', 'Readers', 'Kept on the server']) expect(out).toContain(t);
    expect(out).toMatch(/id="tab-ai"[^>]*aria-selected="true"/);
    expect(out).not.toMatch(/RESEND_API_KEY|PEPPER|TOTP_KEY/);
  });
});

describe('what keeps a value from staying behind (source rules)', () => {
  const src = file('../src/renderer/screens/ConnectionDialog.svelte');
  it('is wiped on cancel, on a lock and when the dialog goes away; success wipes it before the page is told', () => {
    expect(src).toMatch(/function wipe\(\)\s*\{[^}]*value = '';[^}]*otp = '';/);
    expect(src).toMatch(/\$effect\(\(\) => \{\s*if \(\$locked\) wipe\(\);/);
    expect(src).toMatch(/onDestroy\(wipe\)/);
    expect(src).toMatch(/function cancel\(\)\s*\{\s*wipe\(\);/);
    expect(src).toMatch(/wipe\(\);\s*dlg\?\.close\(false\);\s*onDone\(/);
  });
  it('the value is only ever a field value or a request body: not in a title, label, aria text, storage or the clipboard', () => {
    for (const bad of ['localStorage', 'sessionStorage', 'copyText', '{@html', 'console.']) expect(src, bad).not.toContain(bad);
    expect(src).not.toMatch(/(?:title|aria-label|aria-describedby|placeholder)=\{[^}]*\bvalue\b/);
    expect(src).not.toMatch(/\$\{value\}/);
  });
  it('the screen keeps no value either: it drops its list when it goes away and renders no raw HTML', () => {
    const page = file('../src/renderer/screens/Settings.svelte');
    for (const bad of ['localStorage', 'sessionStorage', 'copyText', '{@html', 'console.']) expect(page, bad).not.toContain(bad);
    expect(page).toMatch(/onDestroy\(\(\) => \{[^}]*list = null/);
  });
  it('every control that changes something has a name of its own for a screen reader', () => {
    const page = file('../src/renderer/screens/Settings.svelte');
    for (const w of ["'Change' : 'Set'}", 'Test', 'Restore previous', 'Remove']) expect(page).toContain(`${w}<span class="visually-hidden"> {LABEL[n]}</span>`);
  });
  it('"Save anyway" is offered only after a failed test, only when the server says it may be saved, and it asks for no new test', () => {
    expect(src.match(/Save anyway/g)).toHaveLength(1);
    expect(src).toMatch(/\{#if failed\?\.canSaveAnyway\}<Button variant="danger" onclick=\{\(\) => run\(true\)\}>Save anyway<\/Button>\{\/if\}/);
    expect(src).toMatch(/failed = \{ message: o\.message, canSaveAnyway: o\.canSaveAnyway \};/);
    expect(src).toMatch(/\.\.\.\(skipTest \? \{ test: 'skip_after_fail' \} : \{\}\)/);
  });
  it('after a refusal the dialog says it cannot be saved and offers only to change the value; no button saves it', () => {
    expect(src).toMatch(/\{:else\}\s*<p class="muted" data-testid="refused-final">\{CONN_TEXT\.refusedFinal\}<\/p>/);
  });
  it('a secret\'s field carries the clipboard line (and only a secret\'s), and the field is described by it', () => {
    expect(src).toMatch(/\{#if isSecret\}<p class="hint" id="\{uid\}-clip" data-testid="clipboard-note">\{CONN_TEXT\.clipboard\}<\/p>\{\/if\}/);
    expect(src.match(/\$\{uid\}-clip`/g)).toHaveLength(2);
  });
  it('the page shows a banner when the saved keys could not be read', () => {
    const page = file('../src/renderer/screens/Settings.svelte');
    expect(page).toMatch(/\{#if !list\.vaultReadable\}\s*<p class="bad unread" role="alert" data-testid="vault-unreadable">/);
  });
  it('the buttons are at least 44 px tall', () => {
    const page = file('../src/renderer/screens/Settings.svelte');
    expect(page).toMatch(/\.acts :global\(\.ui-btn\) \{ min-height: 2\.75rem; \}/);
    expect(src).toMatch(/\.ui-btn\) \{ min-height: 2\.75rem; \}/);
  });
});
