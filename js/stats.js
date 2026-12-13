/* Mayobe Bros visitor counter: one beacon per visible page view and per new address announced by mb:view, plus a few
   events (MBStats.event). No cookie; the only storage is the opt-out key. Body format: worker/src/hit.js. */
(function () {
  'use strict';
  var d = document, w = window, nav = w.navigator || {}, loc = w.location, KEY = 'mayobebros-stats-off';
  var EVS = ',pdf_open,results_centre,results_cand,search,search_none,';
  var me = d.currentScript || d.querySelector('script[src*="js/stats.js"]');
  var api = ((me && me.getAttribute('data-api')) || '').replace(/\/+$/, '');
  // rate 0 = not loaded; first: 1 page load, 2 restored from the back/forward cache, 0 in-page swap
  var rate = 0, acc = 0, draw = 0, pending = 1, first = 1, counted = 0, last = '', n = 0, seen = {}, given = '';
  var noop = function () {};
  function get(k) { try { return w.localStorage.getItem(k); } catch (e) { return null; } }
  function off() { return get(KEY) === '1'; }
  function each(q, f) { var l = d.querySelectorAll(q); for (var i = 0; i < l.length; i++) f(l[i]); }
  function show() {
    var t = 'Visits from this browser are ' + (off() ? 'not ' : '') + 'counted.';
    each('[data-stats-state]', function (el) { el.textContent = t; });
  }
  function setOff(v) {
    try { if (v) w.localStorage.setItem(KEY, '1'); else w.localStorage.removeItem(KEY); } catch (e) {}
    show();
  }
  function hash() {
    var h = loc.hash;
    if (h !== '#stats-off' && h !== '#stats-on') return;
    setOff(h === '#stats-off');
    try { w.history.replaceState(w.history.state, '', loc.pathname + loc.search); } catch (e) {}
  }
  function ok() { return rate && !off() && !nav.webdriver && (!acc || (given || get('mayobebros-cookie-consent')) === 'accepted'); }
  function post(b) {
    b.n = rate; b.w = w.innerWidth | 0;
    if (nav.doNotTrack === '1' || nav.globalPrivacyControl === true) b.d = 1;
    if (acc) b.c = 'a';
    if (me && me.getAttribute('data-404')) b.f = 1;
    var j = JSON.stringify(b), url = api + '/v1/hit';
    try { if (nav.sendBeacon(url, new Blob([j], { type: 'text/plain' }))) return; } catch (e) {}
    try { w.fetch(url, { method: 'POST', body: j, keepalive: true, mode: 'no-cors', credentials: 'omit' })['catch'](noop); } catch (e) {}
  }
  function view() {
    if (!pending || !ok() || d.visibilityState !== 'visible' || d.prerendering) return;
    pending = 0;
    var p = loc.pathname, own = loc.origin + '/', m, u = {}, any, q, i;
    if (p === last) return;
    last = p; n = 0; seen = {}; counted = draw;
    if (!draw) return;
    var b = { k: 'v', p: p };
    m = /^(https?|android-app):\/\/[^\/?#@]+/i.exec(first ? d.referrer || '' : own); // the referrer's origin only
    if (m) b.r = m[0] + '/';
    if (first === 1) {
      if (b.r !== own) b.l = 1;
      q = loc.search.slice(1).split('&');
      for (i = 0; i < q.length; i++) {
        m = /^utm_(source|medium|campaign|content)=(.*)$/.exec(q[i]);
        try { if (m) { u[m[1] === 'content' ? 't' : m[1].charAt(0)] = decodeURIComponent(m[2].replace(/\+/g, ' ')).slice(0, 99); any = 1; } } catch (e) {}
      }
      if (any) b.u = u;
    }
    first = 0;
    post(b);
  }
  function roll() { draw = rate === 1 || Math.random() < 1 / rate; }
  w.MBStats = { event: function (kind, key) {
    key = String(key == null ? '' : key);
    var id = kind + '|' + key;
    if (!counted || n > 2 || seen[id] || EVS.indexOf(',' + kind + ',') < 0 || key.length > 300 || !ok()) return;
    seen[id] = 1; n++;
    post({ k: 'e', p: last, ev: kind, ek: key });
  } };
  each('[data-stats-toggle]', function (b) { b.addEventListener('click', function () { setOff(!off()); }); });
  hash();
  show();
  w.addEventListener('hashchange', hash);
  if (!api || nav.webdriver || off()) return;
  d.addEventListener('visibilitychange', view);
  d.addEventListener('prerenderingchange', view);
  d.addEventListener('mb:view', function () { pending = 1; view(); });
  d.addEventListener('mb:consent', function (e) { given = e.detail; view(); });
  w.addEventListener('pageshow', function (e) {
    if (e.persisted && rate) { pending = 1; first = 2; last = ''; counted = 0; roll(); view(); }
  });
  try {
    w.fetch((d.documentElement.getAttribute('data-base') || '') + '/data/stats.json').then(function (r) { return r.json(); }).then(function (c) {
      var r = c && c.rate;
      if (r !== (r | 0) || r < 1 || r > 64) return;
      rate = r; acc = c.consent === 'accept';
      roll(); view();
    })['catch'](noop);
  } catch (e) {}
})();
