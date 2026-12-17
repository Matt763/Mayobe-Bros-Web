// The checklist component rendered on the server: what a screen shows and exposes at each step of the one-by-one reveal.
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PasswordChecklist from '../src/renderer/ui/PasswordChecklist.svelte';
import NewPasswordForm from '../src/renderer/ui/NewPasswordForm.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const li = (out: string, rule: string) => new RegExp(`<li[^>]*data-rule="${rule}"[^>]*>`).exec(out)?.[0] ?? '';
const revealed = (out: string) => ['upper', 'lower', 'digit', 'symbol', 'length', 'match'].filter((r) => li(out, r).includes('data-revealed="true"'));
const REQ = 'Password needs at least 10 characters, with 2 uppercase letters, 2 lowercase letters, 3 numbers and 1 symbol.';

describe('before any input', () => {
  const out = html(PasswordChecklist, { id: 'x', password: '', confirm: '' });
  it('no rule is revealed, every row is out of the accessibility tree and the list is hidden', () => {
    expect(revealed(out)).toEqual([]);
    for (const r of ['upper', 'lower', 'digit', 'symbol', 'length', 'match']) expect(li(out, r)).toContain('aria-hidden="true"');
    expect(out).toMatch(/<ul[^>]*aria-hidden="true"/);
    expect(out).not.toContain('>done<');
    expect(out).not.toContain('>not done<');
  });
  it('the visible outline (no counts) and the visually-hidden requirement (all counts) are there from the first render', () => {
    expect(out).toContain('Use uppercase and lowercase letters, numbers, a symbol and at least 10 characters.');
    expect(out).toMatch(/id="x-requirement"[^>]*>[^<]*<\/p>/);
    expect(out).toContain(REQ);
  });
  it('the field describes itself by the requirement from the first render, before the summary', () => {
    const form = html(NewPasswordForm, { idPrefix: 'np' });
    expect(form).toContain('aria-describedby="np-rules-requirement np-rules-summary"');
    expect(form).toContain('id="np-rules-requirement"');
  });
});

describe('the reveal order', () => {
  it('"A" reveals only the first rule', () => {
    expect(revealed(html(PasswordChecklist, { id: 'x', password: 'A', used: true }))).toEqual(['upper']);
  });
  it('"AB" completes the first and reveals the second (hollow)', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'AB', used: true });
    expect(revealed(out)).toEqual(['upper', 'lower']);
    expect(li(out, 'upper')).toContain('data-drawn="true"');
    expect(li(out, 'lower')).toContain('data-drawn="false"');
  });
  it('"ABab" reveals the third; a later rule met early stays hidden until its turn', () => {
    expect(revealed(html(PasswordChecklist, { id: 'x', password: 'ABab', used: true }))).toEqual(['upper', 'lower', 'digit']);
    // numbers typed first: the third rule is met, but upper is not: nothing beyond the first is shown
    const early = html(PasswordChecklist, { id: 'x', password: '123456', used: true });
    expect(revealed(early)).toEqual(['upper']);
    expect(li(early, 'digit')).toContain('aria-hidden="true"');
  });
  it('a strong password settles on all five (the final state is the same, reached at once on the server)', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', used: true });
    expect(revealed(out)).toEqual(['upper', 'lower', 'digit', 'symbol', 'length']);
  });
  it('the match row appears only when the confirm field has input AND all five rules are met', () => {
    const f = (pw: string, c: string, cu: boolean) => revealed(html(PasswordChecklist, { id: 'x', password: pw, confirm: c, used: true, confirmUsed: cu }));
    expect(f('TesT.Pass12', 'x', true)).not.toContain('match');
    expect(f('TesT.Pass123', '', false)).not.toContain('match');
    expect(f('TesT.Pass123', 'x', true)).toContain('match');
    const ticked = html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', confirm: 'TesT.Pass123', used: true, confirmUsed: true });
    expect(li(ticked, 'match')).toContain('data-drawn="true"');
    const unequal = html(PasswordChecklist, { id: 'x', password: 'TesT.Pass123', confirm: 'TesT.Pass12', used: true, confirmUsed: true });
    expect(li(unequal, 'match')).toContain('data-drawn="false"');
  });
  it('the visible sentence after blur names only a rule that has appeared', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'ab', used: true, blurred: true });
    expect(out).toMatch(/data-testid="pw-calm"[^>]*>Add 2 uppercase letters\.</);
    expect(out).not.toMatch(/data-testid="pw-calm"[^>]*>[^<]*(number|symbol|character)/);
  });
  it('the summary behind the gated button still lists everything that is missing (visually hidden)', () => {
    expect(html(PasswordChecklist, { id: 'x', password: 'A', used: true })).toMatch(/id="x-summary"[^>]*>Add 1 more|id="x-summary"[^>]*>Add [^<]*3 numbers/);
  });
});

describe('the ring and the check', () => {
  it('each row draws a circle arc (pathLength 1) and a check path; the arc starts at 12 o\'clock', () => {
    const out = html(PasswordChecklist, { id: 'x', password: 'AB', used: true });
    expect(out.match(/<circle class="arc[^"]*"[^>]*pathLength="1"[^>]*transform="rotate\(-90 10 10\)"/g)).toHaveLength(5);
    expect(out.match(/<path class="tick[^"]*"[^>]*pathLength="1"/g)).toHaveLength(5);
  });
  it('the style sweeps the arc then draws the check, and nothing waits for an animation end', () => {
    const src = file('../src/renderer/ui/PasswordChecklist.svelte');
    const code = src.split('\n').filter((l) => !/^\s*(\/\/|<!--)/.test(l)).join('\n');
    expect(code).not.toMatch(/animationend|transitionend|onanimation|ontransition/);
    expect(src).toMatch(/\.go \.arc \{[^}]*stroke-dashoffset: 0/);
    expect(src).toMatch(/\.go \.tick \{[^}]*stroke-dashoffset: 0/);
    const css = src.slice(src.indexOf('<style>'));
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{[^}]*transition: none/);
    expect(css).toMatch(/prefers-reduced-motion: no-preference/);
  });
});

describe('motion rules of the squeeze', () => {
  const src = file('../src/renderer/ui/PasswordChecklist.svelte');
  const css = src.slice(src.indexOf('<style>'));
  it('every part that moves is switched off under reduced motion, rows included', () => {
    const reduce = /@media \(prefers-reduced-motion: reduce\) \{([^@]*)\}\s*<\/style>/.exec(css)![1];
    for (const sel of ['.row', '.row.revealed', '.clip', '.line', '.arc', '.tick']) expect(reduce, sel).toContain(sel);
    expect(reduce).toContain('transition: none');
    expect(src).toContain("matchMedia('(prefers-reduced-motion: reduce)')"); // the queue asks too
  });
  it('the rows animate a layout property only here, and say so', () => {
    expect(src).toContain('the one deliberate');
    expect(css).toMatch(/\.row \{[^}]*transition: grid-template-rows var\(--xd, 0\.25s\)/);
  });
  it('the screens that hold the checklist are anchored at the top, not centred', () => {
    expect(file('../src/renderer/forms.css')).toMatch(/\.screen\.compact \{[^}]*align-content: start/);
  });
  it('a growing list that would push the button off screen is followed by the app\'s own glide, never native smooth scrolling', () => {
    expect(src).toContain('glideBy');
    expect(file('../src/renderer/lib/glide.ts')).not.toMatch(/behavior\s*:\s*['"]smooth/);
  });
});

