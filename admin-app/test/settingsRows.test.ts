// The look of a connection row (Settings > Connections): one visible action, the rest in the row's menu; the menu follows the
// menu button pattern; and nothing in the settings screens shouts (no tracked capitals).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const settings = file('../src/renderer/screens/Settings.svelte');
const menu = file('../src/renderer/ui/Menu.svelte');

describe('a connection row', () => {
  it('shows one action, Set or Change, and keeps Test, Restore previous and Remove in its menu', () => {
    const rows = settings.split('<li class="row"').slice(1);
    expect(rows.length).toBe(2); // one template for the keys, one for the plain settings
    for (const row of rows) {
      const outside = row.replace(/<Menu[\s\S]*?<\/Menu>/g, '');
      expect(outside).toMatch(/'Change' : 'Set'\}<span class="visually-hidden"> \{LABEL\[n\]\}<\/span>/);
      for (const word of ['Restore previous', 'Remove']) expect(outside).not.toMatch(new RegExp(`>${word}<span class="visually-hidden">`));
    }
    // Test is outside the menu in one place only: next to the key of an AI service (its card shows it), and then it is not in the menu too
    const tests = rows.map((row) => row.replace(/<Menu[\s\S]*?<\/Menu>/g, '').match(/>Test<span class="visually-hidden">/g)?.length ?? 0);
    expect(tests).toEqual([1, 0]);
    expect(rows[0]).toMatch(/\{#if g\.provider && r\.set\}\s*<Button size="sm" variant="ghost"[^\n]{0,80}>Test</);
    expect(rows[0]).toMatch(/\{#if r\.set && !g\.provider\}\s*<button type="button" role="menuitem"[^\n]{0,90}>Test</);
    const menus = [...settings.matchAll(/<Menu[\s\S]*?<\/Menu>/g)].map((m) => m[0]).join('\n');
    for (const word of ['Test', 'Restore previous', 'Remove']) expect(menus).toContain(`${word}<span class="visually-hidden"> {LABEL[n]}</span></button>`);
    expect(menus).toContain('role="menuitem"');
    // the menu button says whose menu it is, and is only drawn when the menu holds something
    expect(settings).toContain('label="More actions for {LABEL[n]}"');
    expect(settings).toMatch(/\{#if g\.provider \? r\.canRestore \|\| r\.source === 'vault' : r\.set \|\| r\.canRestore\}\s*<Menu/);
    expect(settings).toMatch(/\{#if r\.source === 'vault'\}\s*<Menu/);
  });
  it('says the status in one word and the source in a quiet line', () => {
    expect(settings).toContain('{st.text}');
    expect(settings).toMatch(/class="meta">\{joined\(sourceText\(r\), hintText\(r\.hint\), changedText\(r\)\)\}/);
  });
  it('keeps the keys that stay on the server as one quiet note, not a card', () => {
    const from = settings.indexOf('<section class="kept"');
    const kept = settings.slice(from, settings.indexOf('</section>', from));
    expect(kept).toContain('data-testid="kept"');
    expect(kept).not.toContain('flat');
    expect(kept).not.toContain('class="card');
  });
});

describe('the row menu follows the menu button pattern', () => {
  it('opens on the button, focuses the first item, moves with the arrows and closes with Escape, Tab or a click outside', () => {
    expect(menu).toContain('aria-haspopup="menu"');
    expect(menu).toContain('aria-expanded={open}');
    expect(menu).toContain('role="menu"');
    for (const key of ['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab']) expect(menu).toContain(`'${key}'`);
    expect(menu).toContain('onpointerdown={outside}');
    expect(menu).toMatch(/items\(\)\[0\]\?\.focus/); // the first item takes the focus
    expect(menu).toMatch(/close\(refocus = true\)/); // and the button gets it back
  });
  it('is 44 px on the button and 40 px a line, with no animation under reduced motion', () => {
    expect(menu).toMatch(/\.more \{[^}]*width: 2\.75rem; height: 2\.75rem/);
    expect(menu).toMatch(/min-height: 2\.5rem/);
    expect(menu).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.list \{ animation/);
  });
});

describe('the sections', () => {
  it('are tabs: one is open, the arrows move between them, and the open one is remembered in memory only', () => {
    expect(settings).toContain('role="tablist"');
    expect(settings).toMatch(/role="tab"[^>]*aria-selected=\{section === s\.id\}/);
    expect(settings).toMatch(/tabindex=\{section === s\.id \? 0 : -1\}/);
    expect(settings).toContain('role="tabpanel"');
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) expect(settings).toContain(`'${key}'`);
    expect(settings).toMatch(/<script module lang="ts">[\s\S]*let lastSection: SectionId = 'ai';/);
    for (const bad of ['localStorage', 'sessionStorage']) expect(settings).not.toContain(bad);
  });
  it('a tab that holds a key needing a look says so in words as well as with a mark', () => {
    expect(settings).toMatch(/needsLook\(s\)\}<span class="flag"[^>]*><Icon name="circle-alert"[^>]*\/><span class="visually-hidden">\(needs attention\)<\/span>/);
  });
  it('the card of an AI service says On or Not set up with a mark and a word', () => {
    expect(settings).toMatch(/providerState\(secretOf\(g\.provider\)\)/);
    expect(settings).toMatch(/class="pstate \{ps\.tone\}"[\s\S]{0,260}\{ps\.text\}/);
  });
  it('the movement is the tab line alone, and only when motion is welcome', () => {
    const css = settings.slice(settings.indexOf('<style'));
    expect(css.match(/transition:/g)).toHaveLength(1);
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.tab::after \{ transition: transform var\(--dur-small\) var\(--spring-soft\), opacity var\(--dur-fast\) var\(--ease-move\); \}/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });
});

describe('nothing shouts', () => {
  it('no tracked capitals, gradients or glow in the settings screens, the dialog or the menu', () => {
    for (const [name, src] of [['Settings', settings], ['ConnectionDialog', file('../src/renderer/screens/ConnectionDialog.svelte')], ['Menu', menu]] as const) {
      const css = src.slice(src.indexOf('<style'));
      expect(css, name).not.toMatch(/text-transform:\s*uppercase/);
      expect(css, name).not.toMatch(/letter-spacing:\s*0\.(?:[2-9]\d*|1\d+)/);
      expect(css, name).not.toMatch(/gradient|backdrop-filter|text-shadow/);
    }
  });
});
