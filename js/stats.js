/* Mayobe Bros visitor counter: one beacon per visible page view and per new address announced by mb:view, plus a few events
   (MBStats.event). No cookie; the only storage is the opt-out key. Body format: worker/src/hit.js. The rate in /data/stats.json is
   read again when 10 minutes old, after a back/forward restore and after the tab was hidden (0 = send nothing). A reader who leaves
   a page they saw before the rate has come is sent as one full view (rate 1). */
(function () {
  'use strict';
  var d = document, w = window, nav = w.navigator || {}, loc = w.location, KEY = 'mayobebros-stats-off';
  if ((w.MBStats && w.MBStats.event) || w.top !== w) return; // loaded twice or framed
  try {
    var EVS = ',pdf_open,results_centre,results_cand,search,search_none,', AGE = 600000;
    var me = d.currentScript || d.querySelector('script[src*="js/stats.js"]');
    var api = ((me && me.getAttribute('data-api')) || '').replace(/\/+$/, '');
    var land = loc.pathname, landQ = loc.search;
    // rate -1 = not known yet; ticket: one draw per page show; first: 1 page load, 2 cache restore, 0 in-page swap
    var rate = -1, at = 0, busy = null, acc = 0, ticket = Math.random(), pending = 1, first = 1, counted = 0, last = '', n = 0, seen = {}, given = '', dec = 0, qd = [];
    var opened = 0, used = 0, beat = 0, beats = 0, ua = nav.userAgent || '';
    var robot = /bot\b|crawl|spider|headless|\+https?:/i.test(ua) && !/cubot/i.test(ua); // a named crawler sends nothing
    var shown = 0, ask = me && me.getAttribute('data-consent') === 'accept';
    var noop = function () {};
    var get = function (k) { try { return w.localStorage.getItem(k); } catch (e) { return null; } };
    var off = function () { return get(KEY) === '1'; };
    var each = function (q, f) { var l = d.querySelectorAll(q); for (var i = 0; i < l.length; i++) f(l[i]); };
    var show = function () {
      var t = 'Visits from this browser are ' + (off() ? 'not ' : '') + 'counted.';
      each('[data-stats-state]', function (el) { el.textContent = t; });
    };
    var setOff = function (v) {
      try { if (v) w.localStorage.setItem(KEY, '1'); else w.localStorage.removeItem(KEY); } catch (e) {}
      show();
    };
    // replaceState cancels the browser's jump: jump after load
    var hash = function (init) {
      var h = loc.hash, el;
      if (h !== '#stats-off' && h !== '#stats-on') return;
      setOff(h === '#stats-off');
      el = init && d.getElementById && d.getElementById(h.slice(1));
      try { w.history.replaceState(w.history.state, '', loc.pathname + loc.search); } catch (e) {}
      var jp = function () { try { el.scrollIntoView({ behavior: 'instant' }); } catch (e) {} };
      if (el) d.readyState === 'complete' ? jp() : w.addEventListener('load', jp);
    };
    // only the rates the Worker weighs: 1, 2, 4; else off
    var norm = function (r) { return r === 1 || r === 2 || r === 4 ? r : 0; };
    var fresh = function (cb) {
      if (rate >= 0 && Date.now() - at < AGE) return cb();
      if (busy) return busy.push(cb);
      busy = [cb];
      var done = function (c) {
        if (c && typeof c === 'object') { rate = norm(c.rate); acc = c.consent === 'accept'; at = Date.now(); }
        else at = Date.now() - AGE + 60000; // a failed read: retry in a minute
        var l = busy; busy = null;
        for (var i = 0; i < l.length; i++) try { l[i](); } catch (e) {}
      };
      try {
        w.fetch((d.documentElement.getAttribute('data-base') || '') + '/data/stats.json').then(function (r) { return r.json(); }).then(done, function () { done(); });
      } catch (e) { done(); }
    };
    var allowed = function () { return !off() && !nav.webdriver && !robot && (!acc || (given || get('mayobebros-cookie-consent')) === 'accepted'); };
    var ok = function () { return rate > 0 && ticket < 1 / rate && allowed(); }; // one draw per page show
    var post = function (b) {
      b.n = rate; b.w = w.innerWidth | 0;
      if (nav.doNotTrack === '1' || nav.globalPrivacyControl === true) b.d = 1;
      if (acc) b.c = 'a';
      if (me && me.getAttribute('data-404')) b.f = 1;
      var j = JSON.stringify(b), url = api + '/v1/hit';
      if (j.length > 950) return; // the Worker refuses bodies over 1,000 characters
      try { if (nav.sendBeacon(url, new Blob([j], { type: 'text/plain' }))) return; } catch (e) {}
      try { w.fetch(url, { method: 'POST', body: j, keepalive: true, mode: 'no-cors', credentials: 'omit' })['catch'](noop); } catch (e) {}
    };
    var host = function (s) { return (s || '').toLowerCase().replace(/^www\./, ''); };
    var go = function (left) {
      if (!pending || (!left && d.visibilityState !== 'visible') || d.prerendering) return;
      if (rate <= 0 || !allowed()) { qd = []; return; } // off, opted out or no consent: keep pending
      pending = 0;
      var p = first === 1 ? land : loc.pathname, own = loc.origin + '/', m, u = {}, any, q, i;
      if (p !== last) {
        last = p; n = 0; seen = {}; counted = ok();
        opened = Date.now(); used = 0; beats = 0;
        if (counted && w.setTimeout) w.setTimeout(here, 5100);
        if (counted) {
          var b = { k: 'v', p: p };
          m = /^(https?|android-app):\/\/([^\/?#@:]+)[^\/?#@]*/i.exec(first ? d.referrer || '' : own); // the referrer's origin only
          if (m) b.r = m[0] + '/';
          if (first === 1) {
            if (!m || host(m[2]) !== host(loc.hostname)) b.l = 1;
            q = landQ.slice(1).split('&');
            for (i = 0; i < q.length; i++) {
              m = /^utm_(source|medium|campaign|content)=(.*)$/.exec(q[i]);
              try { if (m) { u[m[1] === 'content' ? 't' : m[1].charAt(0)] = decodeURIComponent(m[2].replace(/\+/g, ' ')).slice(0, 41); any = 1; } } catch (e) {}
            }
            if (any) b.u = u;
          }
          post(b);
        }
        if (!dec) { dec = 1; var e = qd; qd = []; for (i = 0; i < e.length; i++) w.MBStats.event(e[i][0], e[i][1]); } // early events
      }
      if (first === 1 && loc.pathname !== land) pending = 1; // moved on in place before the landing was counted
      first = 0;
      if (pending) go();
    };
    // a person, not only a page load: touch, click, key, wheel or mouse after 5 s, again every 4 min of use (8 a page)
    var here = function () {
      var t = Date.now(), p = last, k;
      if (!counted || !used || beats > 7 || d.visibilityState !== 'visible' || t - opened < 5000 || used < beat || (beats && t - beat < 240000)) return;
      beat = t; k = beats++ ? '2' : '1';
      fresh(function () { if (ok()) post({ k: 'e', p: p, ev: 'alive', ek: k }); });
    };
    var touch = function (e) { if (e.isTrusted !== false) { used = Date.now(); here(); } };
    var view = function () { if (pending && d.visibilityState === 'visible' && !d.prerendering) { shown = 1; fresh(function () { go(); }); } };
    var leave = function () { if (rate < 0 && shown && !ask && allowed()) { rate = 1; go(1); rate = -1; } };
    w.MBStats = { event: function (kind, key) {
      try {
        key = String(key == null ? '' : key);
        var id = kind + '|' + key, p = last;
        if (EVS.indexOf(',' + kind + ',') < 0 || key.length > 300) return;
        if (!dec) { if (qd.length < 3 && (rate < 0 || ok())) qd.push([kind, key]); return; } // wait only while counting may happen
        if (!counted || n > 2 || seen[id]) return;
        seen[id] = 1; n++;
        fresh(function () { if (ok()) post({ k: 'e', p: p, ev: kind, ek: key }); });
      } catch (e) {}
    } };
    each('[data-stats-toggle]', function (b) { b.addEventListener('click', function () { setOff(!off()); }); });
    hash(1);
    show();
    w.addEventListener('hashchange', function () { hash(); });
    if (!api || nav.webdriver || robot || off()) return;
    'touchstart pointerdown keydown wheel mousemove'.split(' ').forEach(function (k) { d.addEventListener(k, touch, { passive: true }); });
    d.addEventListener('visibilitychange', function () {
      if (d.visibilityState === 'visible') at = 0; // shown again: read the rate again before the next send
      else leave();
      view();
    });
    d.addEventListener('prerenderingchange', view);
    d.addEventListener('mb:view', function () { pending = 1; view(); });
    d.addEventListener('mb:consent', function (e) { given = e.detail; view(); });
    w.addEventListener('pagehide', leave);
    w.addEventListener('pageshow', function (e) {
      if (e.persisted) { pending = 1; first = 2; last = ''; counted = 0; ticket = Math.random(); at = 0; view(); }
    });
    view();
  } catch (e) {}
})();
