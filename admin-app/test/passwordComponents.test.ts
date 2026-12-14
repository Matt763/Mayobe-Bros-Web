// The password components rendered on the server (no DOM library): the checklist's rows, states and hidden words, the
// gated button's attributes, the field's attributes (no password in a title or aria), and the motion rules of their styles.
import { describe, it, expect } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PasswordChecklist from '../src/renderer/ui/PasswordChecklist.svelte';
import GatedButton from '../src/renderer/ui/GatedButton.svelte';
import NewPasswordForm from '../src/renderer/ui/NewPasswordForm.svelte';
import PasswordField from '../src/renderer/components/PasswordField.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const label = createRawSnippet(() => ({ render: () => '<span>Create password</span>' }));
const rowOf = (out: string, rule: string) => new RegExp(`<li[^>]*data-rule="${rule}"[^>]*>`).exec(out)?.[0] ?? '';

const USED = { used: true, confirmUsed: true };
describe('PasswordChecklist', () => {
  it('draws the five rows with their words, in order; at rest none is met, none emphasised, no count, no hint', () => {
    const out = html(PasswordChecklist, { id: 'x', password: '' });
    for (const t of ['2 uppercase letters', '2 lowercase letters', '3 numbers', '1 symbol', '10 characters']) expect(out).toContain(t);
    expect(out.match(/data-met="false"/g)).toHaveLength(5);
    expect(out).not.toContain('data-met="true"');
    expect(out).not.toContain('data-emph="true"');
    expect(out).not.toContain('class="count');
    expect(out).toContain('data-on="0"');
    expect(out).not.toContain('Passwords match');
    expect(out).toContain('id="x"');
    expect(out).toMatch(/id="x-summary"[^>]*><\/p>/);
  });
  it('an untouched confirm field shows a neutral match row, even beside an empty password', () => {
    const out = html(PasswordChecklist, { id: 'x', password: '', confirm: '' });
    expect(out).toMatch(/data-rule="match"[^>]*data-met="false"/);
    expect(out).not.toContain('data-met="true"');
  });
  it('a met rule is marked met, drawn and spoken ("done") only once the field was used; an unmet one says how far it is', () => {
    expect(html(PasswordChecklist, { id: 'x', password: 'ABc' })).not.toContain('data-met="true"');
    const out = html(PasswordChecklist, { id: 'x', password: 'ABc', used: true });
    expect(rowOf(out, 'upper')).toContain('data-met="true"');
    expect(rowOf(out, 'lower')).toContain('data-met="false"');
    expect(out).toMatch(/class="count[^"]*"[^>]*>1\/2</);
    expect(out).toContain('>done<');
    expect(out).toContain('>not done<');
  });
  it('the match row appears with a confirm field and is earned only by typing in it', () => {
    expect(html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', confirm: '', ...USED })).toMatch(/data-rule="match"[^>]*data-met="false"/);
    expect(html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', confirm: 'TesT.Pass123' })).toMatch(/data-rule="match"[^>]*data-met="false"/);
    expect(html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', confirm: 'TesT.Pass123', ...USED })).toMatch(/data-rule="match"[^>]*data-met="true"/);
  });
  it('the track has five segments, as many on as rules met, and is empty at rest', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'ABcd123', used: true });
    expect(out).toContain('data-on="3"');
    expect(out.match(/class="seg[^"]*"/g)).toHaveLength(5);
    expect(out.match(/class="seg[^"]*on[^"]*"/g)).toHaveLength(3);
    expect(html(PasswordChecklist, { id: 'x', password: 'ABcd123' })).toContain('data-on="0"');
  });
  it('after blur, unmet rows are emphasised in words only: no cross icon exists', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'AB', used: true, blurred: true });
    expect(rowOf(out, 'lower')).toContain('data-emph="true"');
    expect(rowOf(out, 'digit')).toContain('data-emph="false"'); // only the first unmet row
    expect(rowOf(out, 'upper')).toContain('data-emph="false"');
    expect(html(PasswordChecklist, { id: 'x', password: 'AB', used: true })).not.toContain('data-emph="true"');
    expect(out.match(/<path /g)).toHaveLength(5);
    expect(out).not.toMatch(/<line|<circle|cross/);
  });
  it('the summary says what to add once used; the live region starts empty and polite (nothing is announced on mount)', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'ABcd123', used: true });
    expect(out).toContain('Add 1 symbol, 10 characters.');
    expect(out).toMatch(/role="status"[^>]*aria-live="polite"/);
    expect(out).toMatch(/data-testid="pw-live"[^>]*><\/p>/);
    expect(html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', used: true })).toMatch(/data-testid="pw-live"[^>]*><\/p>/);
  });
  it('the rows are readable without colour: no state is carried by a class alone', () => {
    const out = html(PasswordChecklist, { id: 'x', password: '' });
    expect(out).toContain('not done');
    expect(out).toMatch(/<path class="tick[^"]*"/);
  });
});

describe('GatedButton', () => {
  it('off: disabled, aria-disabled, dimmed class, pointing at the summary', () => {
    const out = html(GatedButton, { enabled: false, describedBy: 'x-summary', children: label });
    expect(out).toMatch(/<button[^>]*\bdisabled\b/);
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('aria-describedby="x-summary"');
    expect(out).toContain('is-off');
    expect(out).toContain('data-gated="off"');
    expect(out).toContain('Create password');
  });
  it('on: clickable, no aria-disabled, no dimmed class', () => {
    const out = html(GatedButton, { enabled: true, describedBy: 'x-summary', children: label });
    expect(out).not.toMatch(/<button[^>]*\bdisabled\b/);
    expect(out).not.toContain('aria-disabled');
    expect(out).not.toContain('is-off');
    expect(out).toContain('data-gated="on"');
  });
  it('busy: not clickable, but not dimmed', () => {
    const out = html(GatedButton, { enabled: true, busy: true, children: label });
    expect(out).toMatch(/<button[^>]*\bdisabled\b/);
    expect(out).not.toContain('is-off');
  });
});

describe('PasswordField and NewPasswordForm', () => {
  it('a new-password field says new-password; a sign-in field says current-password', () => {
    expect(html(NewPasswordForm, { idPrefix: 'np' }).match(/autocomplete="new-password"/g)).toHaveLength(2);
    expect(html(PasswordField, { id: 'p', label: 'Password', autocomplete: 'current-password' })).toContain('autocomplete="current-password"');
  });
  it('the typed password is never in a title or an aria attribute; the toggle has a fixed name and a pressed state', () => {
    const out = html(PasswordField, { id: 'p', label: 'Password', autocomplete: 'current-password', value: 'Secret.Pass123' });
    expect(out).not.toMatch(/(title|aria-[a-z]+|alt)="[^"]*Secret\.Pass123/);
    expect(out).toContain('aria-label="Show password"');
    expect(out).toContain('aria-pressed="false"');
    expect(out).not.toContain('type="text"');
  });
  it('the form shows both fields, the checklist between them and a mismatch under the confirm field', () => {
    const out = html(NewPasswordForm, { idPrefix: 'np', password: 'TesT.Pass123', again: 'TesT.Pass124' });
    expect(out.indexOf('id="np-new"')).toBeLessThan(out.indexOf('data-testid="pw-checklist"'));
    expect(out.indexOf('data-testid="pw-checklist"')).toBeLessThan(out.indexOf('id="np-again"'));
    expect(out).toContain('Passwords do not match.');
    expect(out).toContain('aria-describedby="np-rules-summary"');
    expect(html(NewPasswordForm, { idPrefix: 'np', password: 'TesT.Pass123', again: 'TesT.Pass123' })).not.toContain('Passwords do not match.');
  });
  it('the paste is allowed: nothing blocks it', () => {
    const src = file('../src/renderer/components/PasswordField.svelte') + file('../src/renderer/ui/NewPasswordForm.svelte');
    expect(src).not.toMatch(/onpaste|on:paste|preventDefault\(\)[^;]*paste/i);
  });
});

describe('motion rules of the new styles', () => {
  const css = [file('../src/renderer/ui/PasswordChecklist.svelte'), file('../src/renderer/ui/GatedButton.svelte')].map((s) => /<style>([\s\S]*)<\/style>/.exec(s)![1]).join('\n');
  /** The text of every @keyframes block (brace matching). */
  const blocks = (() => {
    const out: { name: string; text: string }[] = [];
    for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      const start = i;
      while (i < css.length && depth) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}') depth--;
        i++;
      }
      out.push({ name: m[1], text: css.slice(start, i - 1) });
    }
    return out;
  })();
  it('every keyframe is named pw-* and the names are unique across the app', () => {
    const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThanOrEqual(3);
    for (const n of names) expect(n).toMatch(/^pw-/);
    expect(new Set(names).size).toBe(names.length);
  });
  it('keyframes animate only transform and opacity', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    for (const b of blocks) {
      // inside each keyframe's braces: the declarations
      const decls = [...b.text.matchAll(/\{([^}]*)\}/g)].flatMap((m) => m[1].split(';')).map((d) => d.split(':')[0].trim()).filter(Boolean);
      expect(decls.length, b.name).toBeGreaterThan(0);
      for (const p of decls) expect(['transform', 'opacity'], `${b.name}: ${p}`).toContain(p);
    }
    expect(css).not.toMatch(/transition:[^;]*\b(width|height|margin|padding|top|left)\b/);
  });
  it('everything is off under reduced motion', () => {
    expect(css).toMatch(/prefers-reduced-motion:\s*no-preference/); // the animations only run when motion is welcome
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[^}]*transition:\s*none/);
  });
  it('rows that flip together cascade 30 ms apart; the tick draws in 220 ms and undraws in 140 ms', () => {
    expect(css).toMatch(/--cascade/);
    expect(css).toMatch(/\.row\.met \.tick \{[^}]*0\.22s ease-out/);
    expect(css).toMatch(/\.tick \{[^}]*0\.14s/);
  });
  it('the emphasis is colour on the words only: no icon, no cross, no shake', () => {
    expect(css).toMatch(/\.row\.emph \{ color: color-mix\(in srgb, var\(--err\) 60%, var\(--text-2\)\); \}/);
    expect(css).not.toMatch(/emph[^}]*(animation|content:|transform)/);
  });
});
