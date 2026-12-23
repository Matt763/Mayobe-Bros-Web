/* Mayobe Bros: the past-papers search bar under the hero of "Examination Past Papers" (the label page and its exam sections).
   scripts/lib/papers-search.mjs writes the form; this script makes it live: Level | Subject | Year narrow each other (counts beside every option),
   the best five matches appear just below the bar as you type. Every match is one retyped paper, our own solution to it, or both, with a View paper and a
   View solution button for what it has; they open the in-site reader (js/papers-reader.js, fetched on the first touch of a button, so the first press opens at once)
   with every file of the same subject and year (Paper 1 | Paper 1 solution | Paper 2), and an "Open page" link leads to the page of that subject and year
   (/past-papers/<exam>/<subject>/<year>/, the page the QR code on the paper and on its solution opens). Nothing reloads: the list morphs in place.
   "With solutions" beside the count (state.sol) keeps only the rows that have one; it is offered when the matches are mixed and is off again whenever the search is empty.
   The search data (data/papers-index.json, about 37 KB compressed) is fetched the first time the bar is touched; nothing is stored in the browser
   and no cookie is written. Logic shared with the build and the tests: js/papers-core.js. Motion: opacity and transform, and the height of the results
   panel (Web Animations); all of it is skipped when the reader of the page asks for reduced motion.
   Focus (2026-11-12): while a list of the bar is open the bar steps forward: the page dims behind it (a scrim in <body>), the bar rises above the scrim, the results under the
   list dim, and the page glides so the field sits just under the header; every list is as tall as the room that is really on screen (the keyboard and the cookie notice
   take their share), so a list is never cut off or hidden.
   Clear (2026-11-12): there is no Search button (the search is live and Enter sends it). A Clear button takes its place; it opens only while the bar is in use
   (.is-dirty: something typed or chosen, or a list open) and puts Level, Year and Subject back to "all". */
import * as C from './papers-core.js';

const SVG = {
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  empty: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8.5 8.5l5 5M13.5 8.5l-5 5"/>',
};
function icon(name, cls = 'pps-ico') {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${SVG[name]}</svg>`;
  return t.content.firstChild;
}
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v); // never an inline handler attribute (the page's policy blocks it)
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const debounce = (fn, ms) => { let t = 0; const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; f.cancel = () => clearTimeout(t); return f; };

function start(pps) {
  const $ = (sel) => pps.querySelector(sel);
  // phones: the hero's label buttons are one swipeable row; start it with the current one in view
  const heroChips = document.querySelector('.hero-listing .hero-chips');
  const here = heroChips && heroChips.querySelector('[aria-current], .is-active, .chip-current');
  if (here && heroChips.scrollWidth > heroChips.clientWidth) heroChips.scrollLeft = Math.max(0, here.offsetLeft - 24);
  const form = $('[data-pps-form]');
  const input = $('[data-pps-subject]'), clearBtn = $('[data-pps-clear]'), listbox = $('[data-pps-options]');
  const out = $('[data-pps-out]'), countEl = $('[data-pps-count]'), listEl = $('[data-pps-results]');
  const emptyEl = $('[data-pps-empty]'), errorEl = $('[data-pps-error]'), moreBtn = $('[data-pps-more]');
  const solBtn = $('[data-pps-sol]'), solN = $('[data-pps-sol-n]');
  const clearAllBtn = $('[data-pps-clearall]'), liveEl = $('[data-pps-live]');
  const LIMIT = 5, EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = (n) => Number(n).toLocaleString('en-US');
  const base = (pps.dataset.pdfBase || '/pdf').replace(/\/$/, '');
  const viewBase = (pps.dataset.viewBase || base.replace(/\/pdf$/, '/view')).replace(/\/$/, ''); // where the view patches (/view/<hash>.mbv) are served
  const pageTpl = pps.dataset.page || ''; // "/past-papers/{exam}/{slug}/{year}/" with this site's base path in front; the three words in braces are filled in here
  const trust = (pps.dataset.trust || '').split(' ').filter(Boolean);
  const pageOf = (r) => (pageTpl ? pageTpl.replace('{exam}', r.level).replace('{slug}', r.slug).replace('{year}', r.year) : r.path);
  const canAnimate = () => !reduced.matches && typeof out.animate === 'function';

  /* ------------------------------------- focus: the bar steps forward while one of its lists is open, and the page makes room for the list */
  const scrim = h('div', { class: 'pps-scrim', 'aria-hidden': 'true' });
  document.body.append(scrim);
  const subjectWrap = $('.pps-field--subject');
  let waiting = false; // the first tap is waiting for the search data, the list is about to open
  const anyOpen = () => !listbox.hidden || dropdowns.some((d) => d.isOpen());
  function syncFocus() {
    const on = anyOpen() || waiting;
    pps.classList.toggle('is-focus', on);
    scrim.classList.toggle('is-on', on);
    pps.classList.toggle('is-dirty', hasQuery() || anyOpen()); // Clear shows from the first letter or choice, and while a list is open, and goes when there is nothing to clear
  }
  // the part of the screen a list can use: under the header, above the on-screen keyboard and above the cookie notice while it is showing
  function visibleArea() {
    const M = window.MBMotion, vv = window.visualViewport;
    const top = Math.max(M ? M.headerBottom() : 0, vv ? vv.offsetTop : 0);
    let bottom = vv ? vv.offsetTop + vv.height : innerHeight;
    const ck = document.querySelector('.cookie-card');
    if (ck) { const r = ck.getBoundingClientRect(); if (r.height && r.top < bottom && r.bottom > top) bottom = Math.max(top + 200, r.top - 8); }
    return { top, bottom };
  }
  // Gives `list` the room under its field (as a CSS length for its max-height) and, when it would not fit, glides the page so the field sits just under the header.
  function fit(wrap, list, cap) {
    const M = window.MBMotion, v = visibleArea(), r = wrap.getBoundingClientRect();
    const want = Math.min(cap, (list.hidden ? cap : list.scrollHeight + 12));
    let room = v.bottom - r.bottom - 14;
    if (room < want || r.top < v.top) {
      room = Math.max(room, v.bottom - (v.top + 12 + r.height) - 14); // the room there will be once the field is under the header
      if (M) { const to = M.topOf(wrap, 12); if (Math.abs(to - (window.scrollY || 0)) > 2) M.glide(to, { keepOnKeys: true }); }
    }
    list.style.setProperty('--pps-room', `${Math.max(0, Math.round(room))}px`);
  }
  scrim.addEventListener('click', () => { closeList(); dropdowns.forEach((d) => d.close()); });
  window.addEventListener('pageshow', syncFocus); // a page restored from the browser's memory never keeps the scrim
  // the keyboard opening or closing, or the phone turning, changes the room: the open list is fitted again
  const refit = debounce(() => { if (!listbox.hidden) fit(subjectWrap, listbox, 18 * 16); dropdowns.forEach((d) => d.refit()); }, 80);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', refit);
  window.addEventListener('resize', refit);

  /* ------------------------------------- Level and Year: the site's own lists (a button that opens a listbox; a heading in the Level list is a choice too) */
  const dropdowns = [];
  function dropdown(root, onPick) {
    const btn = root.querySelector('[data-pps-sel-btn]'), nameEl = root.querySelector('[data-pps-sel-name]'), list = root.querySelector('[data-pps-sel-list]');
    const wrap = root.closest('.pps-field') || root, CAP = 30 * 16;
    let active = -1, typedText = '', typedAt = 0;
    const els = () => [...list.querySelectorAll('[role="option"]')];
    const isOpen = () => !list.hidden;
    const selectedIndex = () => els().findIndex((li) => li.getAttribute('aria-selected') === 'true');
    function paint() { // the button says what is chosen, with its count
      const on = els()[selectedIndex()]; if (!on) return;
      const c = on.querySelector('small');
      nameEl.textContent = on.querySelector('span').textContent + (c ? ` (${c.textContent})` : '');
    }
    function setActive(i) {
      const a = els(); if (!a.length) return;
      active = Math.max(0, Math.min(a.length - 1, i));
      a.forEach((el, k) => el.classList.toggle('is-active', k === active));
      btn.setAttribute('aria-activedescendant', a[active].id);
      a[active].scrollIntoView({ block: 'nearest' });
    }
    function open() {
      dropdowns.forEach((d) => d !== api && d.close()); closeList();
      list.hidden = false; btn.setAttribute('aria-expanded', 'true');
      fit(wrap, list, CAP); // room for the list, and the field under the header when the list would not fit (the site's own glide, never native smooth scrolling)
      setActive(Math.max(0, selectedIndex()));
      syncFocus();
    }
    function close() { if (list.hidden) return; list.hidden = true; active = -1; btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-activedescendant'); syncFocus(); }
    function choose(i) { const el = els()[i]; if (!el) return; close(); onPick(el.dataset.v); }
    function setItems(items, current) {
      list.replaceChildren(...items.map((it, i) => h('li', { id: `${list.id}-${i}`, role: 'option', class: `pps-option pps-lv pps-lv--${it.cls || 'item'}`, 'aria-selected': String(it.value === current), 'data-v': it.value },
        h('span', null, it.label), it.count == null ? null : h('small', null, fmt(it.count)))));
      paint();
      if (isOpen()) setActive(Math.max(0, selectedIndex()));
    }
    function select(current) { els().forEach((li) => li.setAttribute('aria-selected', String(li.dataset.v === current))); paint(); }
    // a mouse or finger toggles; a click with no pointer (Enter, Space, a screen reader) on an open list chooses the highlighted choice
    btn.addEventListener('click', (e) => { if (isOpen()) { if (e.detail === 0 && active >= 0) choose(active); else close(); } else open(); });
    btn.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); if (!isOpen()) open(); else setActive(active + (k === 'ArrowDown' ? 1 : -1)); }
      else if ((k === 'Home' || k === 'End') && isOpen()) { e.preventDefault(); setActive(k === 'Home' ? 0 : 1e9); }
      else if (k === 'Escape' && isOpen()) { e.preventDefault(); e.stopPropagation(); close(); }
      else if (k === 'Tab') close();
      else if (k.length === 1 && k !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { // type a letter to jump to a choice
        const now = Date.now(); typedText = now - typedAt > 700 ? k.toLowerCase() : typedText + k.toLowerCase(); typedAt = now;
        const a = els(), from = isOpen() ? active + 1 : 0, order = [...a.slice(from), ...a.slice(0, from)];
        const hit = order.find((li) => li.querySelector('span').textContent.toLowerCase().startsWith(typedText));
        if (hit) { if (!isOpen()) open(); setActive(a.indexOf(hit)); }
      }
    });
    btn.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== btn) close(); }, 0));
    list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus on the button
    list.addEventListener('click', (e) => { const li = e.target.closest('[role="option"]'); if (li) choose(els().indexOf(li)); });
    document.addEventListener('click', (e) => { if (!root.contains(e.target)) close(); });
    const api = { setItems, select, close, isOpen, refit: () => { if (isOpen()) fit(wrap, list, CAP); } };
    dropdowns.push(api);
    return api;
  }
  const levelDd = dropdown($('[data-pps-select="level"]'), (v) => { state.level = v; syncControls(); update({ follow: true }); });
  const yearDd = dropdown($('[data-pps-select="year"]'), (v) => { state.year = v; syncControls(); update({ follow: true }); });

  let recs = [], levels = [], groups = {}, ready = false, loading = null;
  let state = { level: '', subject: '', year: '', q: '', sol: false }; // sol: only the rows that have a solution
  let solutions = { with: 0, without: 0 }; // the current matches, before that filter
  let results = [], shown = LIMIT, seq = 0, active = -1, options = [];
  const byId = new Map(), siblings = new Map(); // siblings: page address -> every row of that subject and year

  pps.classList.add('is-intro', 'is-ready');
  setTimeout(() => pps.classList.remove('is-intro'), 1100);

  /* ------------------------------------------------------------- data */
  function loadData() {
    if (ready) return Promise.resolve();
    loading ||= fetch(pps.dataset.index, { credentials: 'same-origin' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((ix) => { const d = C.decodeIndex(ix); recs = d.records; levels = d.levels; groups = d.groups; recs.forEach((r) => byId.set(String(r.i), r)); C.papersByPage(recs).forEach((l, k) => siblings.set(k, l)); ready = true; })
      .catch((err) => { loading = null; throw err; });
    return loading;
  }
  // the first touch of the bar fetches the data (a pointer merely resting on it only does so when Save-Data is off)
  const warm = (force) => (e) => { if (ready || loading) return; if (force || !navigator.connection?.saveData) loadData().then(() => refreshFacets()).catch(() => {}); void e; };
  pps.addEventListener('pointerenter', warm(false), { passive: true });
  pps.addEventListener('touchstart', warm(false), { passive: true });
  pps.addEventListener('focusin', warm(true));
  // on a phone the index arrives while the page is idle, so the first tap finds the counts already there (not with Save-Data or a 2G link)
  const slow = navigator.connection && (navigator.connection.saveData || /(^|-)2g$/.test(navigator.connection.effectiveType || ''));
  if (!slow) (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => warm(false)(), { timeout: 4000 });

  /* --------------------------------------------------------- facets */
  const hasQuery = () => !!(state.level || state.subject !== '' || state.year || state.q);
  function yearChoices(f, current) {
    const items = [{ value: '', label: 'All years', cls: 'all', count: f.years.reduce((a, b) => a + b.count, 0) }, ...f.years.map((y) => ({ value: String(y.year), label: String(y.year), cls: 'item', count: y.count }))];
    if (current && !items.some((i) => i.value === current)) items.push({ value: current, label: current, cls: 'item', count: 0 });
    return items;
  }
  const levelLabel = (id) => levels.find((l) => l.id === id)?.name || groups[id] || id;
  function refreshFacets() {
    if (!ready) return;
    const f = C.facets(recs, state);
    solutions = f.solutions;
    levelDd.setItems(C.levelChoices(levels, groups, f, state.level), state.level);
    yearDd.setItems(yearChoices(f, state.year), state.year);
  }
  const subjectName = (id) => (ready ? recs.find((r) => r.subject === Number(id))?.subjectName : '') || '';
  function syncControls() {
    input.value = state.subject !== '' ? subjectName(state.subject) : state.q;
    clearBtn.hidden = !input.value;
    levelDd.select(state.level); yearDd.select(state.year);
    syncFocus();
  }

  /* ------------------------------------- subject combobox (APG: editable, list autocomplete) */
  const isOpen = () => !listbox.hidden;
  const toks = () => C.fold(state.q).split(' ').filter(Boolean);
  function openList() {
    dropdowns.forEach((d) => d.close());
    if (!ready) return;
    const text = state.subject !== '' ? '' : input.value;
    options = C.filterSubjects(C.facets(recs, { ...state, subject: '', q: '' }).subjects, text).slice(0, 60);
    active = -1;
    const t = C.fold(text).split(' ').filter(Boolean);
    listbox.replaceChildren(...(options.length
      ? options.map((s, i) => h('li', { id: `pps-opt-${i}`, role: 'option', class: 'pps-option', 'aria-selected': String(String(s.id) === state.subject), 'data-i': i }, h('span', null, hl(s.name, t)), h('small', null, fmt(s.count))))
      : [h('li', { class: 'pps-option pps-option--none', role: 'option', 'aria-disabled': 'true' }, 'No subject matches. The search uses your words instead.')]));
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
    fit(subjectWrap, listbox, 18 * 16);
    syncFocus();
  }
  function closeList() {
    if (listbox.hidden) return;
    listbox.hidden = true; active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    syncFocus();
  }
  function setActive(i) {
    const els = [...listbox.querySelectorAll('[data-i]')]; if (!els.length) return;
    active = (i + els.length) % els.length;
    els.forEach((el, k) => el.classList.toggle('is-active', k === active));
    input.setAttribute('aria-activedescendant', els[active].id);
    els[active].scrollIntoView({ block: 'nearest' });
  }
  // on a phone the on-screen keyboard covers the results: a choice or a search puts it away
  const touchOnly = window.matchMedia ? window.matchMedia('(pointer: coarse)') : { matches: false };
  function dismissKeyboard() { if (touchOnly.matches && document.activeElement === input) input.blur(); }
  function pick(i) {
    const s = options[i]; if (!s) return;
    state.subject = String(s.id); state.q = '';
    syncControls(); closeList(); dismissKeyboard(); update({ follow: true });
  }
  const typed = debounce(() => update({ follow: true }), 110);
  input.addEventListener('input', () => {
    state.subject = ''; state.q = input.value.slice(0, 80);
    clearBtn.hidden = !input.value;
    openList(); typed();
    syncFocus();
  });
  // the first tap also fetches the data: the list opens as soon as it has arrived
  let quiet = false; // focus put back by the script itself (after Clear) must not open the list
  const openWhenReady = () => {
    if (quiet) return;
    if (ready) { if (!isOpen()) openList(); return; }
    waiting = true; syncFocus(); fit(subjectWrap, listbox, 18 * 16); // the bar steps forward at once; the list fills in when the data has arrived
    loadData().then(() => { waiting = false; if (document.activeElement === input && !isOpen()) openList(); else syncFocus(); }).catch(() => { waiting = false; syncFocus(); });
  };
  input.addEventListener('focus', openWhenReady);
  input.addEventListener('click', openWhenReady);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) openList();
      setActive(active < 0 ? (e.key === 'ArrowDown' ? 0 : -1) : active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter' && isOpen() && active >= 0) { e.preventDefault(); pick(active); }
    else if (e.key === 'Enter') { e.preventDefault(); submitSearch(); } // there is no Search button: Enter (the keyboard's search key on a phone) sends it
    else if (e.key === 'Escape') {
      if (isOpen()) { e.preventDefault(); e.stopPropagation(); closeList(); }
      else if (input.value) { e.preventDefault(); clearSubject(); }
    } else if (e.key === 'Tab') closeList();
  });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) closeList(); }, 0));
  listbox.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
  listbox.addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) pick(Number(li.dataset.i)); });
  document.addEventListener('click', (e) => { if (!e.target.closest || !e.target.closest('.pps-combo, [data-pps-options]')) closeList(); });
  function clearSubject() { state.subject = ''; state.q = ''; typed.cancel(); syncControls(); update({}); input.focus(); }
  clearBtn.addEventListener('click', clearSubject);
  function submitSearch() { closeList(); typed.cancel(); dismissKeyboard(); update({ follow: true, focusFirst: true }); }
  form.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
  // Clear: Level, Year and Subject back to "all"; the results close; focus stays in the bar (the field on a computer, Level on a phone, so no keyboard pops up)
  function resetAll() {
    state = { level: '', subject: '', year: '', q: '', sol: false };
    typed.cancel(); closeList(); dropdowns.forEach((d) => d.close());
    syncControls();
    update({});
    liveEl.textContent = ''; setTimeout(() => { liveEl.textContent = 'Search cleared.'; }, 30);
    quiet = true; (touchOnly.matches ? $('#pps-level') : input).focus({ preventScroll: true }); quiet = false;
  }
  clearAllBtn.addEventListener('click', resetAll);
  solBtn?.addEventListener('click', () => { state.sol = !state.sol; update({ follow: true }); });

  /* ----------------------------------------------------------- results */
  function hl(text, tokens) {
    if (!tokens.length) return text;
    const lower = text.toLowerCase(), marks = [];
    for (const t of tokens) { let i = lower.indexOf(t); while (i >= 0) { marks.push([i, i + t.length]); i = lower.indexOf(t, i + t.length); } }
    if (!marks.length) return text;
    marks.sort((a, b) => a[0] - b[0]);
    const merged = [marks[0].slice()];
    for (const m of marks.slice(1)) { const last = merged[merged.length - 1]; if (m[0] <= last[1]) last[1] = Math.max(last[1], m[1]); else merged.push(m.slice()); }
    const nodes = []; let at = 0;
    for (const [a, b] of merged) { if (a > at) nodes.push(text.slice(at, a)); nodes.push(h('mark', null, text.slice(a, b))); at = b; }
    if (at < text.length) nodes.push(text.slice(at));
    return nodes;
  }
  const plural = (n, a, b) => (n === 1 ? a : b);
  const pagesOf = (n) => (n ? `${n} ${plural(n, 'page', 'pages')}` : '');
  const metaOf = (r) => (r.file ? [r.levelName, pagesOf(r.pages)] : [r.levelName, 'Solution only', pagesOf(r.solPages)]).filter(Boolean).join(' · ');
  // one button per file (View paper, View solution; the first one is the filled one) and a plain link to the page of that subject and year; the link's name carries the
  // subject and exam for a screen reader
  const viewBtn = (act, label, fill) => h('button', { type: 'button', class: `pps-btn ${fill ? 'pps-btn--fill' : 'pps-btn--line'}`, 'data-act': act }, icon('eye', 'pps-ico pps-ico--btn'), h('span', null, label));
  function makeRow(r) {
    const li = h('li', { class: r.file && r.solFile ? 'pps-item pps-item--both' : 'pps-item', 'data-id': r.i });
    li.append(
      h('span', { class: 'pps-year num' }, String(r.year)),
      h('div', { class: 'pps-main' },
        h('p', { class: 'pps-title' }, hl(r.title, toks())),
        h('p', { class: 'pps-meta' }, metaOf(r))),
      h('div', { class: 'pps-actions' },
        r.file && viewBtn('open', 'View paper', true),
        r.solFile && viewBtn('solution', 'View solution', !r.file),
        h('a', { class: 'pps-btn pps-btn--line pps-btn--page', href: pageOf(r) }, h('span', null, 'Open page', h('span', { class: 'pps-sr' }, ` for ${r.subjectName}, ${r.levelName} ${r.year}`)), icon('arrow', 'pps-ico pps-ico--btn'))));
    return li;
  }
  function describe() {
    const p = [];
    if (state.level) p.push(levelLabel(state.level));
    if (state.subject !== '') p.push(subjectName(state.subject));
    if (state.year) p.push(state.year);
    if (state.q) p.push(`“${state.q}”`);
    return p.join(' · ');
  }
  // what the matches are, said truthfully: a row can hold a paper, a solution or both ("20 past papers and 15 solutions")
  function countOf(rows) {
    const p = rows.filter((r) => r.file).length, s = rows.filter((r) => r.solFile).length;
    return [p || !s ? `${fmt(p)} ${plural(p, 'past paper', 'past papers')}` : '', s ? `${fmt(s)} ${plural(s, 'solution', 'solutions')}` : ''].filter(Boolean).join(' and ');
  }
  function syncSol() {
    if (!solBtn) return; // a page of before the button, still in a reader's cache
    solBtn.hidden = !(state.sol || (solutions.with && solutions.without));
    solBtn.setAttribute('aria-pressed', String(state.sol));
    solN.textContent = fmt(solutions.with);
  }
  const nothing = () => (state.sol ? 'No solutions match' : 'No past papers match');
  function renderEmpty() {
    const sug = C.suggestions(recs, state);
    const label = (s) => (s.drop === 'year' ? `Any year (${fmt(s.count)})` : s.drop === 'subject' ? `Any subject (${fmt(s.count)})` : s.drop === 'level' ? `Any level (${fmt(s.count)})` : s.drop === 'sol' ? `With or without solutions (${fmt(s.count)})` : s.drop === 'q' ? `Without “${state.q}” (${fmt(s.count)})` : `${s.value} (${fmt(s.count)})`);
    const apply = (s) => () => { if (s.drop) { state[s.drop] = s.drop === 'sol' ? false : ''; } else state[s.set] = s.value; syncControls(); update({}); };
    emptyEl.replaceChildren(icon('empty', 'pps-ico pps-ico--big'), h('h3', null, nothing()), h('p', null, `Nothing for ${describe() || 'these choices'}${state.sol ? ' with solutions' : ''} yet. Try one of these:`),
      h('div', { class: 'pps-suggest' }, ...sug.map((s) => h('button', { type: 'button', class: 'pps-chip', onclick: apply(s) }, label(s))),
        h('button', { type: 'button', class: 'pps-chip', onclick: resetAll }, 'Start again')));
  }

  /* The panel's height, the rows and the count change together in one task: rows that stay glide to their new place, rows that arrive rise
     in one after another, rows that leave have already faded out, and the panel eases to its new height (so what is below it moves smoothly). */
  function skeleton() {
    return Array.from({ length: 3 }, () => h('li', { class: 'pps-item pps-item--skel', 'aria-hidden': 'true' }, h('span', { class: 'pps-skel pps-skel--year' }), h('span', { class: 'pps-skel pps-skel--line' }), h('span', { class: 'pps-skel pps-skel--btn' })));
  }
  function tweenHeight(h0, wasHidden) {
    if (!canAnimate()) return;
    const h1 = out.getBoundingClientRect().height;
    if (Math.abs(h1 - h0) < 1 && !wasHidden) return;
    out.classList.add('is-moving');
    const a = out._a = out.animate(wasHidden ? [{ height: '0px', opacity: 0 }, { height: `${h1}px`, opacity: 1 }] : [{ height: `${h0}px` }, { height: `${h1}px` }], { duration: wasHidden ? 460 : 360, easing: EASE });
    const done = () => { if (out._a === a) out.classList.remove('is-moving'); };
    a.onfinish = done; a.oncancel = done;
  }
  const settle = (keys) => keys.flatMap((li) => li.getAnimations());

  function commit({ items, loadingNow = false, errorNow = false }) {
    const wasHidden = out.hidden;
    const h0 = wasHidden ? 0 : out.getBoundingClientRect().height;
    const first = new Map();
    if (!wasHidden) for (const li of listEl.children) first.set(li.dataset.id, li.getBoundingClientRect());
    out._a?.cancel();
    settle([...listEl.children]).forEach((a) => a.cancel());
    out.hidden = false;
    errorEl.hidden = !errorNow;
    emptyEl.hidden = true;
    listEl.hidden = errorNow;
    if (!loadingNow && !errorNow) syncSol(); else if (solBtn) solBtn.hidden = true;
    const nodes = [];
    if (loadingNow) { countEl.textContent = 'Loading past papers…'; nodes.push(...skeleton()); listEl.setAttribute('aria-busy', 'true'); moreBtn.hidden = true; }
    else if (errorNow) { countEl.textContent = 'The past papers could not be loaded.'; moreBtn.hidden = true; }
    else {
      listEl.removeAttribute('aria-busy');
      const n = results.length;
      if (!n) { renderEmpty(); emptyEl.hidden = false; listEl.hidden = true; countEl.textContent = `${nothing()}.`; moreBtn.hidden = true; }
      else {
        const keep = new Map([...listEl.children].map((li) => [li.dataset.id, li]));
        for (const r of items) {
          let li = keep.get(String(r.i));
          if (li) { li.querySelector('.pps-title')?.replaceChildren(...[].concat(hl(r.title, toks())).map((x) => (typeof x === 'string' ? document.createTextNode(x) : x))); keep.delete(String(r.i)); } else li = makeRow(r);
          nodes.push(li);
        }
        const d = describe();
        countEl.textContent = `${countOf(results)}${d ? ` for ${d}` : ''}${n > shown ? `, showing ${shown} ${solutions.with ? 'results' : ''}`.trimEnd() : ''}`;
        moreBtn.hidden = n <= shown;
        moreBtn.textContent = `Show ${Math.min(LIMIT, n - shown)} more`;
      }
    }
    listEl.replaceChildren(...nodes);
    tweenHeight(h0, wasHidden);
    if (!canAnimate()) return;
    let k = 0;
    for (const li of nodes) {
      if (li.classList.contains('pps-item--skel')) { li.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: k++ * 50, easing: EASE, fill: 'backwards' }); continue; }
      const was = first.get(li.dataset.id);
      if (was) {
        const now = li.getBoundingClientRect(), dx = was.left - now.left, dy = was.top - now.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) li.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: EASE });
      } else li.animate([{ opacity: 0, transform: 'translateY(16px) scale(0.985)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 70 + Math.min(k++, 5) * 55, easing: EASE, fill: 'backwards' });
    }
  }

  async function closePanel(my) {
    if (out.hidden) return;
    if (canAnimate()) {
      const h0 = out.getBoundingClientRect().height;
      out._a?.cancel();
      out.classList.add('is-moving');
      const a = out._a = out.animate([{ height: `${h0}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 300, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' });
      try { await a.finished; } catch { return; } // a newer change took over
      if (my !== seq) return;
    }
    out._a?.cancel();
    out.classList.remove('is-moving');
    out.hidden = true;
    listEl.replaceChildren(); countEl.textContent = '';
  }

  // Leaving rows fade first (only the ones that will not be in the new list), then everything else changes at once.
  async function paint(my, extra = {}) {
    const items = results.slice(0, shown), ids = new Set(items.map((r) => String(r.i)));
    const leaving = canAnimate() && !out.hidden ? [...listEl.children].filter((li) => !ids.has(li.dataset.id) && !li.classList.contains('pps-item--skel')) : [];
    if (leaving.length) {
      await Promise.all(leaving.map((li) => li.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px) scale(0.98)' }], { duration: 130, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {})));
      if (my !== seq) return false;
    }
    commit({ items, ...extra });
    return true;
  }

  async function update({ follow = false, focusFirst = false } = {}) {
    const my = ++seq;
    if (!hasQuery()) { state.sol = false; results = []; closePanel(my); refreshFacets(); return; } // nothing typed or chosen: the filter goes too, so a new search never starts narrowed
    if (!ready) {
      commit({ items: [], loadingNow: true });
      try { await loadData(); } catch (err) { console.warn('[papers-search]', err?.message); if (my === seq) commit({ items: [], errorNow: true }); return; }
      if (my !== seq) return;
    }
    results = C.search(recs, state); shown = LIMIT;
    refreshFacets();
    if (isOpen()) openList();
    if (!(await paint(my))) return;
    if (follow) followResults();
    if (focusFirst) listEl.querySelector('.pps-btn')?.focus({ preventScroll: true });
  }
  $('[data-pps-retry]').addEventListener('click', () => update({ follow: true }));
  moreBtn.addEventListener('click', async () => {
    const first = shown; shown += LIMIT;
    const my = ++seq;
    await paint(my);
    listEl.children[first]?.querySelector('.pps-btn')?.focus({ preventScroll: true });
  });

  // typing near the bottom of a phone screen: the page follows the results, so a change never happens out of sight
  function followResults() {
    const M = window.MBMotion; if (!M || out.hidden) return;
    const vh = window.visualViewport?.height || innerHeight;
    if (out.getBoundingClientRect().top + 96 < vh && out.getBoundingClientRect().top > M.headerBottom()) return;
    M.glide(M.topOf(form, 12), { keepOnKeys: true });
  }

  /* -------------------------------------------------------- the reader */
  let readerModule = null;
  const loadReader = () => (readerModule ||= import('./papers-reader.js').catch((e) => { readerModule = null; throw e; }));
  const VIEW = '[data-act="open"], [data-act="solution"]';
  pps.addEventListener('pointerover', (e) => { if (e.target.closest?.(VIEW) && !navigator.connection?.saveData) loadReader().catch(() => {}); }, { passive: true });
  pps.addEventListener('focusin', (e) => { if (e.target.closest?.(VIEW)) loadReader().catch(() => {}); });
  // the reader gets every file of the subject and year (Paper 1 | Paper 1 solution | Paper 2) and starts at the one pressed; a file whose view patch exists opens without the
  // watermark. The title is the subject when the page has several rows (the labels say which paper), and the row's own title when it has one.
  pps.addEventListener('click', async (e) => {
    const b = e.target.closest(VIEW); if (!b) return;
    const row = b.closest('.pps-item'), r = byId.get(row?.dataset.id || ''); if (!r) return;
    const rows = siblings.get(r.path) || [r];
    const { docs, index } = C.readerDocs(r, rows, base, viewBase, b.dataset.act === 'solution' ? 'solution' : 'paper');
    row.querySelector('.pps-fail')?.remove();
    b.classList.add('is-busy');
    try {
      const { openReader } = await loadReader();
      openReader({ docs, index, title: rows.length > 1 ? r.subjectName : r.title, subtitle: `NECTA ${r.levelName} ${r.year}`, trust });
    } catch {
      // the reader could not start: say so under the row; the "Open page" link beside the button still leads to its page
      row.querySelector('.pps-main').append(h('p', { class: 'pps-fail', role: 'status' }, 'The reader could not start. Open the page to see it there.'));
    } finally { b.classList.remove('is-busy'); }
  });

  syncControls();
}

// last: every const above must exist before start() runs
const root = document.querySelector('[data-pps]');
if (root) start(root);
