/* Examination Past Papers pages (front matter `app: papers`). The page is plain HTML (scripts/lib/papers-app.mjs); this script only adds:
   the count-up of the three numbers, a gentle tilt of the cover, cards that rise in as they come into view, a filter whose cards glide to their
   new places (FLIP with the Web Animations API), and the reader (js/papers-reader.js, loaded when the first paper is opened).
   Motion is opacity and transform only and is skipped when the reader of the page asks for reduced motion. No storage, no cookies, no network
   until a paper is opened; the PDFs come from data-pdf-base and the view patches (the paper without its watermark) from data-view-base.
   Used by the year posts, the subject pages and the subject hubs (the same rows: .pp-row with data-p = the file, data-v = it has a patch). */
const root = document.querySelector('[data-pp]');
if (root) start(root);

function start(pp) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const grid = pp.querySelector('[data-pp-grid]');
  const cards = [...pp.querySelectorAll('.pp-card')];
  const tools = pp.querySelector('[data-pp-tools]');
  const q = pp.querySelector('[data-pp-q]');
  const clear = pp.querySelector('[data-pp-clear]');
  const status = pp.querySelector('[data-pp-status]');
  const empty = pp.querySelector('[data-pp-empty]');
  const state = { q: '' };
  const ease = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

  pp.classList.add('is-ready');
  if (tools) tools.hidden = false;

  /* ---- the three numbers count up once, from 0 to the real figure ---- */
  if (!reduced.matches) {
    pp.querySelectorAll('.pp-stat dd').forEach((dd, i) => {
      const final = dd.textContent, to = Number(final.replace(/,/g, ''));
      if (!Number.isFinite(to) || to < 1 || (to >= 1900 && to <= 2100)) return; // a year is not counted up
      const t0 = performance.now() + 250 + i * 90, dur = 1100;
      dd.textContent = '0';
      const tick = (now) => {
        const k = Math.max(0, Math.min(1, (now - t0) / dur));
        dd.textContent = Math.round(to * (1 - Math.pow(1 - k, 3))).toLocaleString('en-US');
        if (k < 1) requestAnimationFrame(tick); else dd.textContent = final;
      };
      requestAnimationFrame(tick);
    });
  }

  /* ---- the cover leans towards the pointer (mouse and pen only) ---- */
  const cover = pp.querySelector('[data-pp-cover]');
  if (cover && !reduced.matches && matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const img = cover.querySelector('img');
    let raf = 0;
    cover.addEventListener('pointermove', (e) => {
      const r = cover.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { img.style.setProperty('--ry', `${(-5 + x * 9).toFixed(2)}deg`); img.style.setProperty('--rx', `${(2 - y * 8).toFixed(2)}deg`); });
    });
    cover.addEventListener('pointerleave', () => { cancelAnimationFrame(raf); img.style.removeProperty('--ry'); img.style.removeProperty('--rx'); });
  }

  /* ---- cards below the first screen wait, then rise in one after another as they arrive ---- */
  if (!reduced.matches && 'IntersectionObserver' in window) {
    const below = cards.filter((c) => c.getBoundingClientRect().top > innerHeight * 0.92);
    below.forEach((c) => c.classList.add('pp-card--pre'));
    let queue = 0;
    const io = new IntersectionObserver((entries) => {
      entries.filter((e) => e.isIntersecting).forEach((e) => {
        io.unobserve(e.target);
        const delay = Math.min(queue++, 5) * 70;
        setTimeout(() => { e.target.classList.remove('pp-card--pre'); queue = Math.max(0, queue - 1); }, delay);
      });
    }, { rootMargin: '0px 0px -6% 0px' });
    below.forEach((c) => io.observe(c));
    // a card that is hidden by the filter is never waiting
    pp.addEventListener('pp:filtered', () => cards.forEach((c) => c.classList.remove('pp-card--pre')));
  }

  /* ---- the filter ---- */
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const match = (c) => !state.q || fold(c.dataset.name).includes(state.q);
  function announce() {
    const n = cards.filter((c) => !c.hidden).length;
    if (!status) return;
    status.textContent = state.q ? (n ? `${n} of ${cards.length} subjects` : 'No subject matches') : '';
    if (empty) empty.hidden = n > 0;
  }
  function apply() {
    const next = cards.map(match);
    const first = new Map(cards.filter((c) => !c.hidden).map((c) => [c, c.getBoundingClientRect()]));
    const leaving = cards.filter((c, i) => !c.hidden && !next[i]);
    const finish = () => {
      cards.forEach((c, i) => { c.hidden = !next[i]; });
      announce();
      pp.dispatchEvent(new CustomEvent('pp:filtered'));
      if (reduced.matches || !('animate' in Element.prototype)) return;
      // First, Last, Invert, Play: cards that stay glide to their new place, cards that arrive rise in
      cards.forEach((c, i) => {
        if (!next[i]) return;
        const last = c.getBoundingClientRect(), was = first.get(c);
        if (was) {
          const dx = was.left - last.left, dy = was.top - last.top;
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: ease });
        } else c.animate([{ opacity: 0, transform: 'translateY(18px) scale(0.97)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: ease, delay: 40 });
      });
    };
    if (!leaving.length || reduced.matches || !('animate' in Element.prototype)) return finish();
    let left = leaving.length;
    leaving.forEach((c) => {
      const a = c.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.96)' }], { duration: 150, easing: 'ease-in', fill: 'forwards' });
      a.onfinish = () => { if (--left === 0) { finish(); leaving.forEach((x) => x.getAnimations().forEach((an) => an.cancel())); } };
    });
  }
  let timer = 0;
  q?.addEventListener('input', () => {
    state.q = fold(q.value);
    clear.hidden = !q.value;
    clearTimeout(timer); timer = setTimeout(apply, 140);
  });
  clear?.addEventListener('click', () => { q.value = ''; state.q = ''; clear.hidden = true; apply(); q.focus(); });
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || !q) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('.ppr')) return;
    e.preventDefault(); q.focus(); q.select();
  });

  /* ---- the reader ---- */
  const base = (pp.dataset.pdfBase || '/pdf').replace(/\/$/, '');
  const viewBase = (pp.dataset.viewBase || base.replace(/\/pdf$/, '/view')).replace(/\/$/, '');
  const trust = (pp.dataset.trust || '').split(' ').filter(Boolean);
  const HASH = /^[0-9a-f]{16}$/;
  let readerModule = null;
  // a short sentence next to the button when the reader cannot start (never the raw PDF: the host sends a browser that opens a PDF address back to this page)
  const say = (row, text) => {
    let n = row.parentElement.querySelector('.pp-error');
    if (!n) { n = document.createElement('li'); n.className = 'pp-error'; n.setAttribute('role', 'status'); row.after(n); }
    n.textContent = text;
  };
  pp.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act="open"]'); if (!b) return;
    const row = b.closest('.pp-row'); if (!row) return;
    // every paper of the same subject and year sits in the same list: the reader gets them all and starts at the one pressed (Paper 1 | Paper 2)
    const rows = [...row.parentElement.querySelectorAll(':scope > .pp-row')].filter((r) => HASH.test(r.dataset.p || ''));
    const docs = rows.map((r) => ({ label: r.dataset.l || 'Paper', url: `${base}/${r.dataset.p}.pdf`, ...(r.dataset.v === '1' ? { patchUrl: `${viewBase}/${r.dataset.p}.mbv` } : {}) }));
    if (!docs.length) return;
    const index = Math.max(0, rows.indexOf(row));
    const subtitle = row.closest('[data-ctx]')?.dataset.ctx || pp.dataset.ctx || '';
    const title = docs.length > 1 ? (row.dataset.t || 'Past paper').split(' · ')[0] : row.dataset.t || 'Past paper';
    b.classList.add('is-busy');
    row.parentElement.querySelector('.pp-error')?.remove();
    try {
      readerModule ||= import('./papers-reader.js');
      const { openReader } = await readerModule;
      openReader({ docs, index, title, subtitle, trust });
    } catch {
      readerModule = null;
      say(row, 'The reader could not start. Check your connection and try again.');
    } finally { b.classList.remove('is-busy'); }
  });
  // a pointer resting on a button fetches the reader ahead of time, so the first press opens at once
  pp.addEventListener('pointerover', (e) => { if (!readerModule && e.target.closest?.('[data-act="open"]') && !navigator.connection?.saveData) readerModule = import('./papers-reader.js').catch(() => null); }, { passive: true });
}
