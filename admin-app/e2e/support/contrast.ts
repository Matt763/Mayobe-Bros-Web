// The in-page contrast checker shared by look.spec, publish.spec, pictures.spec and screens.spec (moved out of
// look.spec in Plan 1b Task 9).
//
// Text: the computed colour of every piece of text is checked against the background it sits on, composited the way
// the browser does (each translucent layer over the next, down to the page colour), at its worst over the brightest
// mesh pool: 4.5:1 (3:1 for large text). Icons, colour marks and field edges: 3:1 the same way.
// Focus rings: the DRAWN ring. Each focusable thing is focused in turn (keyboard modality, so :focus-visible applies)
// and its computed outline colour is measured against what it is drawn over (the parent's background for a ring
// outside the box, its own for a ring inside); a focusable thing whose focus changes nothing visible is reported too.
// Names and hit targets: every control has a name and is at least 24 x 24 px (a link inside a sentence is exempt).
// The maths is a copy of src/renderer/theme/contrast.ts (the checker runs in the page).
//
// `roles`: also measure the screen as the other roles would draw it, by writing that role's --t-* tokens on <html>
// exactly as applyTheme() does (for screens a spec reaches with one person only: the publish dialog, the build, the
// conflict view, the picture picker). The page's own theme is put back afterwards.
import { expect, type Page } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { ROLE_THEMES, TONES, type Role, type Mode } from '../../src/renderer/theme/tokens';

export type Low = { text: string; fg: string; bg: string; ratio: number; min: number };

/** Every text, icon, mark, field edge and drawn focus ring on screen under its minimum (runs in the page). */
export function lowContrast(win: Page, root: string): Promise<Low[]> {
  return win.evaluate((rootSel) => {
    type RGBA = [number, number, number, number];
    const parse = (c: string): RGBA => {
      const s = c.trim().toLowerCase();
      let m = /^#([0-9a-f]{6})$/.exec(s);
      if (m) {
        const n = parseInt(m[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
      }
      m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(s);
      if (m) {
        const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
        return [Number(m[1]), Number(m[2]), Number(m[3]), a];
      }
      // color-mix() results: color(srgb r g b / a), channels 0-1
      m = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)\s*(?:\/\s*([\d.]+%?))?\)$/.exec(s);
      if (m) {
        const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
        return [Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255, a];
      }
      if (s === 'transparent') return [0, 0, 0, 0];
      throw new Error(`not a colour: ${c}`);
    };
    const over = (top: RGBA, under: RGBA): RGBA => {
      const a = top[3] + under[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const mix = (x: number, y: number) => (x * top[3] + y * under[3] * (1 - top[3])) / a;
      return [mix(top[0], under[0]), mix(top[1], under[1]), mix(top[2], under[2]), a];
    };
    const lum = (c: RGBA) => {
      const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    };
    const ratio = (fg: RGBA, bg: RGBA) => {
      const f = lum(fg[3] < 1 ? over(fg, bg) : fg);
      const b = lum(bg);
      return (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05);
    };
    const css = (c: RGBA) => `rgba(${c.map((v, i) => (i < 3 ? Math.round(v) : +v.toFixed(3))).join(',')})`;

    const rootStyle = getComputedStyle(document.documentElement);
    const page = parse(getComputedStyle(document.body).backgroundColor);
    const pools = [1, 2, 3].map((i) => rootStyle.getPropertyValue(`--t-mesh-${i}`).trim()).filter(Boolean).map(parse);
    const bases = [page, ...pools.map((p) => over(p, page))];

    /** The layers under `el`, nearest first (its own background included), up to the body. */
    function layers(el: Element): RGBA[] {
      const out: RGBA[] = [];
      for (let n: Element | null = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c[3] > 0) out.push(c);
      }
      return out;
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) < 0.99) return false;
        if (n.classList.contains('visually-hidden') || n.getAttribute('aria-hidden') === 'true') return false;
        if ((n as HTMLButtonElement).disabled) return false;
      }
      return true;
    };
    const roots = [...document.querySelectorAll(rootSel)];
    const low: Low[] = [];
    const seen = new Set<Element>();
    for (const r of roots) {
      const all = [r, ...r.querySelectorAll('*')];
      for (const el of all) {
        if (seen.has(el) || el instanceof SVGElement) continue;
        seen.add(el);
        const own = [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim().length > 0);
        if (!own || !visible(el)) continue;
        const s = getComputedStyle(el);
        const fg = parse(s.color);
        const px = parseFloat(s.fontSize);
        const bold = Number(s.fontWeight) >= 700;
        const min = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
        const ls = layers(el);
        let worst = Infinity;
        let worstBg: RGBA = page;
        for (const base of bases) {
          let bg = base;
          for (let i = ls.length - 1; i >= 0; i--) bg = over(ls[i], bg);
          const q = ratio(fg, bg);
          if (q < worst) {
            worst = q;
            worstBg = bg;
          }
        }
        if (worst < min) low.push({ text: el.textContent!.trim().slice(0, 60), fg: css(fg), bg: css(worstBg), ratio: +worst.toFixed(2), min });
      }
    }

    // Non-text (WCAG 1.4.11, 3:1): icons (an svg draws with currentColor), colour marks, field edges, focus rings.
    const worstOver = (fg: RGBA, under: Element | null): [number, RGBA] => {
      const ls = under ? layers(under) : [];
      let w = Infinity;
      let wb: RGBA = page;
      for (const base of bases) {
        let bg = base;
        for (let i = ls.length - 1; i >= 0; i--) bg = over(ls[i], bg);
        const q = ratio(fg, bg);
        if (q < w) [w, wb] = [q, bg];
      }
      return [w, wb];
    };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) < 0.99) return false;
        if (n.classList.contains('visually-hidden')) return false;
        if ((n as HTMLButtonElement).disabled || n.getAttribute('aria-disabled') === 'true') return false;
      }
      return true;
    };
    const label = (el: Element) => (el.getAttribute('aria-label') || el.textContent || (el.id ? `#${el.id}` : '') || el.tagName).trim().slice(0, 50);
    const push = (what: string, el: Element, fg: RGBA, under: Element | null) => {
      const [q, bg] = worstOver(fg, under);
      if (q < 3) low.push({ text: `${what}: ${label(el)}`, fg: css(fg), bg: css(bg), ratio: +q.toFixed(2), min: 3 });
    };
    for (const r of roots) {
      for (const svg of r.querySelectorAll('svg')) {
        if (!shown(svg) || svg.closest('.qr, [data-qr]')) continue;
        push('icon', svg.parentElement ?? svg, parse(getComputedStyle(svg).color), svg.parentElement);
      }
      // colour marks that carry meaning (the Dashboard's mini-calendar dots and their legend): their fill, 3:1
      for (const d of r.querySelectorAll('[data-mark]')) {
        if (!shown(d)) continue;
        push(`mark ${d.className}`, d, parse(getComputedStyle(d).backgroundColor), d.parentElement);
      }
      for (const f of r.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea')) {
        if (!shown(f)) continue;
        push('field edge', f, parse(getComputedStyle(f).borderTopColor), f.parentElement);
      }
    }

    // Names and hit targets (web interface guidelines, WCAG 4.1.2 and 2.5.8): every control on screen has a name, and
    // every button, field and stand-alone link is at least 24 x 24 px (a link inside a sentence is exempt).
    for (const r of roots) {
      for (const f of r.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=option]')) {
        if (!shown(f) || f.closest('.cm-editor')) continue;
        const labelled = f.getAttribute('aria-label') || f.getAttribute('aria-labelledby') || f.getAttribute('title') || (f.textContent ?? '').trim()
          || ((f as HTMLInputElement).labels?.length ?? 0) > 0 || f.getAttribute('placeholder');
        if (!labelled) low.push({ text: `no name: ${f.outerHTML.slice(0, 80)}`, fg: '', bg: '', ratio: 0, min: 0 });
        const inline = f.tagName === 'A' && getComputedStyle(f).display === 'inline' && /\S/.test((f.parentElement?.textContent ?? '').replace(f.textContent ?? '', ''));
        const box = f.getBoundingClientRect();
        const t = (f as HTMLInputElement).type;
        if (!inline && t !== 'checkbox' && t !== 'radio' && (box.width < 23.5 || box.height < 23.5)) {
          low.push({ text: `target under 24 px (${Math.round(box.width)} x ${Math.round(box.height)}): ${label(f)}`, fg: '', bg: '', ratio: 0, min: 0 });
        }
      }
    }

    // The drawn focus ring of every focusable thing. The caller pressed a key first, so script focus matches
    // :focus-visible (Chromium keeps the keyboard modality for focus() after a key press).
    const before = document.activeElement as HTMLElement | null;
    const scroll = [...document.querySelectorAll('*')].filter((n) => n.scrollTop || n.scrollLeft).map((n) => [n, n.scrollTop, n.scrollLeft] as const);
    const look = (el: Element) => {
      const s = getComputedStyle(el);
      return [s.outlineStyle, s.outlineColor, s.outlineWidth, s.boxShadow, s.borderTopColor, s.borderBottomColor, s.backgroundColor, s.color, s.textDecorationLine].join('|');
    };
    const focusables = new Set<HTMLElement>();
    for (const r of roots) {
      for (const f of r.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [tabindex="0"]')) {
        if (f.closest('.cm-editor')) continue; // the text editor's own caret and selection
        if (shown(f)) focusables.add(f);
      }
    }
    for (const f of focusables) {
      const rest = look(f);
      f.focus({ preventScroll: true });
      if (document.activeElement !== f) continue; // inert (behind a dialog) or not focusable after all
      if (!f.matches(':focus-visible')) {
        low.push({ text: `focus not shown (no keyboard modality): ${label(f)}`, fg: '', bg: '', ratio: 0, min: 3 });
        continue;
      }
      const s = getComputedStyle(f);
      if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) {
        const inside = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth) <= 0;
        push('focus ring', f, parse(s.outlineColor), inside ? f : f.parentElement);
      } else if (look(f) === rest) {
        low.push({ text: `no focus indicator: ${label(f)}`, fg: '', bg: '', ratio: 0, min: 3 });
      }
    }
    if (before && before.isConnected) before.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement | null)?.blur();
    for (const [n, t, l] of scroll) {
      n.scrollTop = t;
      n.scrollLeft = l;
    }
    return low;
  }, root);
}

/** Writes `role`'s tokens for `mode` on <html> the way applyTheme() does. Returns nothing; restore with the saved style. */
async function wear(win: Page, role: Role, mode: Mode) {
  const t = ROLE_THEMES[role][mode];
  const vars: [string, string][] = [];
  for (const [k, v] of Object.entries(t)) {
    if (k === 'mesh') (v as string[]).forEach((c, i) => vars.push([`--t-mesh-${i + 1}`, c]));
    else vars.push([`--t-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v as string]);
  }
  for (const [k, v] of Object.entries(TONES[mode])) vars.push([`--t-tone-${k}`, v]);
  await win.evaluate(([list, r]) => {
    const root = document.documentElement;
    for (const [k, v] of list) root.style.setProperty(k, v);
    root.dataset.role = r;
  }, [vars, role] as const);
}

/** LOOK_SOFT=<file>: every finding is written to that file instead of failing (one pass that lists everything). */
function report(what: string, low: Low[]) {
  if (process.env.LOOK_SOFT) {
    if (low.length) appendFileSync(process.env.LOOK_SOFT, low.map((l) => `${what}	${JSON.stringify(l)}
`).join(''));
    return;
  }
  expect(low, `${what}: ${JSON.stringify(low, null, 1)}`).toEqual([]);
}

/** The H1 (or a dialog's h2) must be there, and nothing under its minimum, in light and in dark (and, with `roles`, as
 * each of those roles would draw it). */
export async function checkContrast(win: Page, root: string, what: string, opts: { roles?: Role[] } = {}) {
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await expect(win.locator('html')).toHaveAttribute('data-mode', scheme);
    await win.waitForTimeout(450); // transitions and the rise-in settle
    await expect(win.locator(`${root} :is(h1, h2)`).first()).toBeVisible(); // a dialog has an h2
    await win.keyboard.press('Shift'); // keyboard modality, so the focus rings are the ones a keyboard user sees
    const low = await lowContrast(win, root);
    report(`${what} (${scheme})`, low);
    for (const role of opts.roles ?? []) {
      const saved = await win.evaluate(() => [document.documentElement.getAttribute('style'), document.documentElement.dataset.role] as const);
      // the tokens change at once, but a button's colour transition (0.18 s) would be measured half way: freeze them
      await win.evaluate(() => {
        const st = document.createElement('style');
        st.id = 'look-still';
        st.textContent = '*, *::before, *::after { transition: none !important; }';
        document.head.append(st);
      });
      await wear(win, role, scheme);
      await win.waitForTimeout(100);
      const l = await lowContrast(win, root);
      await win.evaluate(([style, r]) => {
        document.documentElement.setAttribute('style', style ?? '');
        document.documentElement.dataset.role = r ?? '';
        document.getElementById('look-still')?.remove();
      }, saved);
      report(`${what} (${role}, ${scheme})`, l);
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
