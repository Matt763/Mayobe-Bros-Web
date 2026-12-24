// The in-page contrast checker shared by look.spec, publish.spec, pictures.spec and screens.spec (moved out of
// look.spec in Plan 1b Task 9).
//
// Text: the computed colour of every piece of text is checked against the background it sits on, composited the way
// the browser does (each translucent layer over the next, down to the page colour; a gradient at its worst stop; an
// ancestor's opacity applied to its whole group), at its worst over the brightest mesh pool: 4.5:1 (3:1 for large
// text). Visible text inside aria-hidden is measured too (sighted people read it). Icons, colour marks and field
// edges: 3:1 the same way. Every pass must have measured some text, or it fails (a root that drew nothing passes no
// contrast test).
// Focus rings: the DRAWN ring. Each focusable thing is focused in turn (keyboard modality, so :focus-visible applies)
// and its computed outline colour is measured against what it is drawn over (the parent's background for a ring
// outside the box, its own for a ring inside). A focus shown another way is measured too: a border that changes colour
// (the editor title's bottom line) or a box-shadow against the parent, a background that changes against the one it
// replaced. A focusable thing whose focus changes nothing visible is reported.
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
export type Counts = { text: number; marks: number; controls: number; focus: number };

/** Every text, icon, mark, field edge and drawn focus indicator on screen under its minimum, and how many of each
 * were measured (runs in the page). */
export function lowContrast(win: Page, root: string): Promise<{ low: Low[]; counts: Counts }> {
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

    /** The nodes under `el`, nearest first (its own included), up to the body: each with the colours its background can
     * show (the background colour, or every gradient stop over it) and its opacity. */
    type Node = { bgs: RGBA[]; op: number };
    const COLOUR = /rgba?\([^)]*\)|color\(srgb[^)]*\)|#[0-9a-f]{6}\b/gi;
    function chain(el: Element | null): Node[] {
      const out: Node[] = [];
      for (let n: Element | null = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        const s = getComputedStyle(n);
        const base = parse(s.backgroundColor);
        const stops = s.backgroundImage.includes('gradient(') ? (s.backgroundImage.match(COLOUR) ?? []).map(parse) : [];
        const bgs = stops.length ? stops.slice(0, 6).map((g) => over(g, base)) : [base];
        const op = Number(s.opacity);
        if (bgs.some((c) => c[3] > 0) || op < 1) out.push({ bgs, op });
      }
      return out;
    }
    /** The opacity the element is really drawn with (every ancestor's multiplied). */
    const opacityOf = (el: Element) => {
      let o = 1;
      for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      return o;
    };
    /** Every way the chain can be drawn: one pick of a gradient stop per node (at most 64 ways; first and last stop
     * only when there are more). */
    function picks(ch: Node[]): RGBA[][] {
      let lists = ch.map((n) => n.bgs);
      if (lists.reduce((k, l) => k * l.length, 1) > 64) lists = lists.map((l) => (l.length > 2 ? [l[0], l[l.length - 1]] : l));
      let out: RGBA[][] = [[]];
      for (const l of lists) out = out.flatMap((p) => l.map((c) => [...p, c])).slice(0, 64);
      return out;
    }
    /** The colour a pixel ends up with: `top` drawn into the nearest node, each node's group faded by its opacity, down
     * to the base (the page, or the page under a mesh pool). */
    function drawn(top: RGBA, ch: Node[], pick: RGBA[], base: RGBA): RGBA {
      let c = top;
      ch.forEach((n, i) => {
        c = over(c, pick[i]);
        if (n.op < 1) c = [c[0], c[1], c[2], c[3] * n.op];
      });
      return over(c, base);
    }
    /** The worst ratio of `fg` drawn at the top of `ch` against the same place without it. */
    function worstOf(fg: RGBA, ch: Node[]): [number, RGBA] {
      let w = Infinity;
      let wb: RGBA = page;
      for (const base of bases) {
        for (const pick of picks(ch)) {
          const bg = drawn([0, 0, 0, 0], ch, pick, base);
          const q = ratio(drawn(fg, ch, pick, base), bg);
          if (q < w) [w, wb] = [q, bg];
        }
      }
      return [w, wb];
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.visibility === 'hidden' || s.display === 'none') return false;
        if (n.classList.contains('visually-hidden')) return false;
        if ((n as HTMLButtonElement).disabled) return false;
      }
      return opacityOf(el) >= 0.05; // faded right out: not drawn (anything in between is measured as drawn)
    };
    const counts = { text: 0, marks: 0, controls: 0, focus: 0 };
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
        counts.text++;
        const [worst, worstBg] = worstOf(fg, chain(el));
        if (worst < min) low.push({ text: el.textContent!.trim().slice(0, 60), fg: css(fg), bg: css(worstBg), ratio: +worst.toFixed(2), min });
      }
    }

    // Non-text (WCAG 1.4.11, 3:1): icons (an svg draws with currentColor), colour marks, field edges, focus rings.
    const worstOver = (fg: RGBA, under: Element | null): [number, RGBA] => worstOf(fg, chain(under));
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (st.visibility === 'hidden' || st.display === 'none') return false;
        if (n.classList.contains('visually-hidden')) return false;
        if ((n as HTMLButtonElement).disabled || n.getAttribute('aria-disabled') === 'true') return false;
      }
      return opacityOf(el) >= 0.05;
    };
    const label = (el: Element) => (el.getAttribute('aria-label') || el.textContent || (el.id ? `#${el.id}` : '') || el.tagName).trim().slice(0, 50);
    const push = (what: string, el: Element, fg: RGBA, under: Element | null) => {
      counts.marks++;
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
      // the edge of a mark drawn as a box outline (the strip calendar's squares, a legend swatch): its border, 3:1
      for (const d of r.querySelectorAll('[data-mark-edge]')) {
        if (!shown(d)) continue;
        push(`mark edge ${d.className}`, d, parse(getComputedStyle(d).borderTopColor), d.parentElement);
      }
      for (const f of r.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea')) {
        if (!shown(f)) continue;
        push('field edge', f, parse(getComputedStyle(f).borderTopColor), f.parentElement);
      }
      // Chart marks (WCAG 1.4.11, 3:1): every line, dotted or dashed segment, previous-period line, dot, column,
      // diamond and legend key drawn in an svg, in the colour (and with the opacity) it is really painted. Grid lines,
      // the cursor line, bands and hatching are decoration: the figures are in the text and the table beside them.
      for (const el of r.querySelectorAll<SVGGraphicsElement>('svg path, svg line, svg circle, svg rect, svg polygon')) {
        const svg = el.ownerSVGElement;
        if (!svg || !svg.parentElement || el.closest('defs, pattern, clipPath, mask, symbol')) continue;
        // an inactive control is exempt (WCAG 1.4.11): the Publish button while the post has errors is drawn faded on purpose;
        // its own state is checked by the control rules. Every other icon is measured, with its opacity.
        if (svg.closest('button:disabled, [aria-disabled=true], fieldset:disabled')) continue;
        if (el.matches('.grid, .crosshair, .marker-band, .marker-edge, .est-band, .ring, .hatch')) continue;
        const box = el.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        let alive = true;
        let alpha = 1;
        for (let n: Element | null = el; n && n !== svg.parentElement; n = n.parentElement) {
          const st = getComputedStyle(n);
          if (st.visibility === 'hidden' || st.display === 'none') alive = false;
          alpha *= Number(st.opacity);
        }
        if (!alive || alpha < 0.05) continue;
        const st = getComputedStyle(el);
        const painted = (v: string) => v !== 'none' && !v.startsWith('url(');
        const withAlpha = (c: RGBA, o: number): RGBA => [c[0], c[1], c[2], c[3] * o * alpha];
        const strokeOn = painted(st.stroke) && parseFloat(st.strokeWidth) > 0;
        const strokeC = strokeOn ? withAlpha(parse(st.stroke), Number(st.strokeOpacity)) : null;
        const fillC = painted(st.fill) ? withAlpha(parse(st.fill), Number(st.fillOpacity)) : null;
        let c: RGBA | null = null;
        if (fillC && fillC[3] >= 0.5) {
          // a fill that is the page's own colour is a hollow mark: its outline is the mark
          const [qf] = worstOver(fillC, svg.parentElement);
          c = qf < 1.5 && strokeC ? strokeC : fillC;
        } else c = strokeC;
        if (!c) continue;
        const host = svg.closest('button, a, [role=button], [aria-label]') as HTMLElement | null;
        const who = host ? `${host.tagName.toLowerCase()} "${(host.getAttribute('aria-label') || host.textContent || '').trim().slice(0, 40)}" disabled=${host.hasAttribute('disabled') || host.getAttribute('aria-disabled')} opacity=${alpha}` : 'no host';
        push(`chart mark ${el.tagName} ${el.getAttribute('class') ?? ''} in svg.${svg.getAttribute('class') ?? ''} (${who})`, el, c, svg.parentElement);
      }
    }

    // Names and hit targets (web interface guidelines, WCAG 4.1.2 and 2.5.8): every control on screen has a name, and
    // every button, field and stand-alone link is at least 24 x 24 px (a link inside a sentence is exempt).
    for (const r of roots) {
      for (const f of r.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=option]')) {
        if (!shown(f) || f.closest('.cm-editor')) continue;
        counts.controls++;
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
      counts.focus++;
      const s = getComputedStyle(f);
      if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) {
        const inside = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth) <= 0;
        push('focus ring', f, parse(s.outlineColor), inside ? f : f.parentElement);
        continue;
      }
      if (look(f) === rest) {
        low.push({ text: `no focus indicator: ${label(f)}`, fg: '', bg: '', ratio: 0, min: 3 });
        continue;
      }
      // shown another way: measure what changed (WCAG 1.4.11, 3:1)
      const [, , , shadow0, top0, bottom0, bg0] = rest.split('|');
      if (s.borderBottomColor !== bottom0 && parseFloat(s.borderBottomWidth) >= 1) push('focus edge', f, parse(s.borderBottomColor), f.parentElement);
      else if (s.borderTopColor !== top0 && parseFloat(s.borderTopWidth) >= 1) push('focus edge', f, parse(s.borderTopColor), f.parentElement);
      if (s.boxShadow !== shadow0 && s.boxShadow !== 'none') {
        const c = s.boxShadow.match(COLOUR)?.[0];
        if (c) push('focus shadow', f, parse(c), f.parentElement);
      }
      if (s.backgroundColor !== bg0) {
        // the new fill against the old one (both drawn over what lies under the element)
        const ch = chain(f.parentElement);
        let w = Infinity;
        for (const base of bases) for (const pick of picks(ch)) {
          const under = drawn([0, 0, 0, 0], ch, pick, base);
          w = Math.min(w, ratio(over(parse(s.backgroundColor), under), over(parse(bg0), under)));
        }
        counts.marks++;
        if (w < 3) low.push({ text: `focus fill: ${label(f)}`, fg: s.backgroundColor, bg: bg0, ratio: +w.toFixed(2), min: 3 });
      }
    }
    if (before && before.isConnected) before.focus({ preventScroll: true });
    else (document.activeElement as HTMLElement | null)?.blur();
    for (const [n, t, l] of scroll) {
      n.scrollTop = t;
      n.scrollLeft = l;
    }
    return { low, counts };
  }, root);
}

/** Writes `role`'s tokens for `mode` on <html> the way applyTheme() does. Returns nothing; restore with the saved style. */
export async function wear(win: Page, role: Role, mode: Mode) {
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

/** The same measure under forced colours (Windows high contrast): the page's own two system colours must still hold
 * 4.5:1. Light and dark computers both. */
export async function checkForced(win: Page, root: string, what: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme, forcedColors: 'active' });
    await win.waitForTimeout(300);
    await settle(win);
    await expect(win.locator(root).first()).toBeVisible();
    const r = await lowContrast(win, root);
    report(`${what} (forced colours, ${scheme})`, r.low, r.counts);
  }
  await win.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
}

/** The app's loaders as they sit in the screens (ui/Loader.svelte's markup, drawn): md and lg on the page (Posts,
 * the boot wait), md in a card (Dashboard, Team, Activity), sm inline beside text (Calendar, Readiness, the opening
 * post), and inside a primary button (busy buttons). Every label the app uses is there once. Returns the root selector;
 * remove it with `#mb-loaders`. */
export async function loaderGallery(win: Page, host = 'main.page'): Promise<string> {
  await win.evaluate((hostSel) => {
    const logo = '<span class="mbl" aria-hidden="true"><i class="mbl-half mbl-blue"></i><i class="mbl-half mbl-green"></i></span>';
    const block = (size: string, label: string) => `<div class="mbl-loader ${size} is-shown" role="status">${logo}<span class="mbl-label">${label}</span></div>`;
    const inline = (label: string) => `<span class="mbl-loader sm inline is-shown">${logo}<span class="mbl-label">${label}</span></span>`;
    const g = document.createElement('div');
    g.id = 'mb-loaders';
    g.innerHTML =
      block('lg', 'Loading…') +
      block('md', 'Loading posts') +
      `<section class="card">${block('md', 'Opening the draft')}<p>${inline('Checking the site files')}</p><p>${inline('Making the picture')}</p></section>` +
      `<p>${inline('Loading posts')} ${inline('Checking')}</p>` +
      `<button class="btn btn-primary" type="button">${inline('Checking…')}</button> ` +
      `<button class="btn btn-secondary" type="button">${inline('Loading…')}</button>`;
    document.querySelector(hostSel)?.prepend(g);
  }, host);
  return '#mb-loaders';
}

/** A copy of the launch splash as built (out/renderer/index.html), put over the page with its intro played to the
 * end (the words fully in), for measuring. Remove it with `#splash`. */
export async function splashCopy(win: Page, html: string): Promise<string> {
  await win.evaluate((markup) => {
    document.getElementById('splash')?.remove();
    document.body.insertAdjacentHTML('afterbegin', markup);
    const s = document.getElementById('splash')!;
    s.classList.add('is-playing');
    for (const a of s.getAnimations({ subtree: true })) if (a.effect?.getComputedTiming().iterations !== Infinity) a.finish();
  }, html);
  return '#splash';
}

/** Waits for every finite animation and transition on the page to end (a staggered rise-in can run past 450 ms), so
 * what is measured is the settled screen; anything that stays faded after that is measured as drawn. */
async function settle(win: Page) {
  await win.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 5_000)),
  ]));
}

/** LOOK_SOFT=<file>: one pass that lists everything. Every finding is also written to that file and the test goes on
 * to the next screen, but it still FAILS at the end (a soft expectation), so the setting can never turn a spec green. */
function report(what: string, low: Low[], counts: Counts) {
  expect(counts.text, `${what}: no text was measured (the root drew nothing, or all of it was hidden)`).toBeGreaterThan(0);
  if (process.env.LOOK_SOFT) {
    if (low.length) appendFileSync(process.env.LOOK_SOFT, low.map((l) => `${what}\t${JSON.stringify(l)}\n`).join(''));
    expect.soft(low, `${what}: ${JSON.stringify(low, null, 1)}`).toEqual([]);
    return;
  }
  expect(low, `${what}: ${JSON.stringify(low, null, 1)}`).toEqual([]);
}

/** The H1 (or a dialog's h2) must be there, and nothing under its minimum, in light and in dark (and, with `roles`, as
 * each of those roles would draw it). */
export async function checkContrast(win: Page, root: string, what: string, opts: { roles?: Role[]; heading?: boolean } = {}) {
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await expect(win.locator('html')).toHaveAttribute('data-mode', scheme);
    await win.waitForTimeout(450); // transitions and the rise-in settle
    await settle(win);
    if (opts.heading !== false) await expect(win.locator(`${root} :is(h1, h2)`).first()).toBeVisible(); // a dialog has an h2
    else await expect(win.locator(root).first()).toBeVisible();
    await win.keyboard.press('Shift'); // keyboard modality, so the focus rings are the ones a keyboard user sees
    // Measured still: the check moves the focus from one control to the next, and a colour that is fading back on the one
    // it left (0.18 s) would be read half way (Chromium gives such a value as oklab(), which is no colour to compare).
    await win.evaluate(() => {
      const st = document.createElement('style');
      st.id = 'look-rest';
      st.textContent = '*, *::before, *::after { transition: none !important; }';
      document.head.append(st);
    });
    const own = await lowContrast(win, root).finally(() => win.evaluate(() => document.getElementById('look-rest')?.remove()).catch(() => {}));
    report(`${what} (${scheme})`, own.low, own.counts);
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
      const worn = await lowContrast(win, root);
      await win.evaluate(([style, r]) => {
        document.documentElement.setAttribute('style', style ?? '');
        document.documentElement.dataset.role = r ?? '';
        document.getElementById('look-still')?.remove();
      }, saved);
      report(`${what} (${role}, ${scheme})`, worn.low, worn.counts);
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
