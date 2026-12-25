/* The ads manager in the browser, shared by both websites (Mayobe Bros: js/ads.js; Wildlife Universe: src/js/ads.js; the two
   copies must stay byte-identical, each site's tests pin this file's SHA-256). Only pages that hold an ad slot, or run an
   automatic format, load it (Wildlife Universe also loads it on its cookie and privacy pages, for the notice). AdSense is not handled here: it keeps its own path in js/site.js.

   Rules it keeps:
   - Nothing of an ad network is requested before the reader accepted the cookie notice (neither network has a consent tool of its own),
     and nothing while the page is only being prerendered or sits in a background tab.
   - A slot runs the network's own tag, built from the checked fields the page carries: the same script address, the same options,
     never inside a frame of ours and never rewritten (both networks forbid that).
   - One screen gets one unit: the phone unit or the desktop unit, never both.
   - After the reader's Accept every slot of the page loads at once, in the order of the page, wherever it stands: nothing waits for
     the reader to scroll to it (Adsterra asks in writing that its codes are not loaded lazily; Adcash units follow the same rule).
   - Adsterra's banner script reads window.atOptions and then deletes it, so slots are filled strictly one after another; a slot that
     does not answer in time never holds up the rest.
   - A slot that stayed empty (no fill, an ad blocker, a network error) is removed, so no gap and no lonely label stay behind.

   The script tag carries the settings:
     data-consent-key      the localStorage key that holds "accepted" or "rejected"
     data-consent-event    (optional) an event on document, fired by the site's own cookie notice, whose detail is the new choice
     data-content-event    (optional) an event on document, fired after part of the page was swapped in place (new slots may be there)
     data-notice           (optional) this script shows the cookie notice itself; data-cookie-href and data-privacy-href are its links,
                           and any element with data-cookie-choices opens it again
     data-auto-popunder, data-auto-socialbar, data-auto-autotag, data-auto-other   (optional) the automatic formats this page runs

   An ad beside the text (class "ad-slot--side") stands in a column marked data-ads-column="<selector of the text>" with
   data-ads-items="<selector of the column's own boxes>". While the column is beside the text the desktop unit is used, and only when the
   column still has room for it next to the text, so an ad never makes a short page longer. When the column lies under the text (phones and
   tablets) the phone unit is used and the ads stand between the column's boxes, one below the other, never nearer than half a screen to the
   ad before it (then that one is left out, before anything of it is loaded). */
(function () {
  'use strict';
  var win = window, doc = document;
  var me = doc.currentScript;
  if (!me || win.__adsManager) return;
  win.__adsManager = true;

  var KEY = me.getAttribute('data-consent-key') || '';
  var CONSENT_EVENT = me.getAttribute('data-consent-event') || '';
  var CONTENT_EVENT = me.getAttribute('data-content-event') || '';
  var OWN_NOTICE = me.hasAttribute('data-notice');
  var DESKTOP = '(min-width: 800px)';
  var STEP_MS = 4000;   // the longest one slot may hold up the next
  var EMPTY_MS = 9000;  // a slot with nothing in it after this long is removed
  var GAP = 24;         // the space between two boxes of the side column
  var SLACK = 40;       // a fixed banner may reach this far into the page gutters (320 px banner on a 320 px screen)

  /* ------------------------------------------------------------ the reader's choice */
  var memory = null; // when storage is blocked the choice still holds for this page
  function stored() {
    try { return win.localStorage.getItem(KEY) || memory; } catch (e) { return memory; }
  }
  function save(value) {
    memory = value;
    try { if (value === null) win.localStorage.removeItem(KEY); else win.localStorage.setItem(KEY, value); } catch (e) { /* storage may be blocked */ }
  }
  function accepted() { return !!KEY && stored() === 'accepted'; }

  /* ------------------------------------------------------------ reading a unit back from its attribute */
  var HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
  var HEX = /^[a-f0-9]{32}$/;
  var SIZE = /^(160x300|160x600|300x250|320x50|468x60|728x90)$/;                     // Adsterra
  var CASH_SIZE = /^(120x600|160x600|250x250|300x100|300x250|336x280|468x60|728x90)$/; // Adcash
  var PATH = /^[a-z0-9][a-z0-9.-]{0,63}(?:\/[a-z0-9][a-z0-9.-]{0,63}){0,4}$/;
  var LAST = /^[a-f0-9]{32}(?:\.js)?$/;
  // the script path as the network gave it ("22/KEY", "KEY/invoke.js"); with a key, the key must be one whole part of it
  function pathOk(path, key) {
    if (path.length > 120 || path.indexOf('..') >= 0 || !PATH.test(path)) return false;
    var parts = path.split('/');
    if (key === undefined) return LAST.test(parts[parts.length - 1]);
    for (var i = 0; i < parts.length; i++) if (parts[i] === key) return true;
    return false;
  }
  function sized(u, size) {
    var p = size.split('x');
    u.w = Number(p[0]); u.h = Number(p[1]);
    return u;
  }
  function unitOf(spec) {
    var p = String(spec || '').split(':');
    if (p[0] === 'adsterra' && p[1] === 'banner' && p.length === 6 && HOST.test(p[2]) && HEX.test(p[4]) && pathOk(p[3], p[4]) && SIZE.test(p[5])) return sized({ kind: 'adsterra-banner', host: p[2], path: p[3], key: p[4] }, p[5]);
    if (p[0] === 'adsterra' && p[1] === 'native' && p.length === 5 && HOST.test(p[2]) && HEX.test(p[4]) && pathOk(p[3], p[4])) return { kind: 'adsterra-native', host: p[2], path: p[3], key: p[4], w: 0, h: 0 };
    if (p[0] === 'adcash' && p[1] === 'banner' && p.length === 4 && /^[0-9]{4,12}$/.test(p[2]) && CASH_SIZE.test(p[3])) return sized({ kind: 'adcash-banner', zone: p[2] }, p[3]);
    if (p[0] === 'other' && (p[1] === 'banner' || p[1] === 'native') && p.length === 4) {
      var parts = partsOf(p[3]);
      if (parts && p[1] === 'native' && !p[2]) return { kind: 'other', parts: parts, w: 0, h: 0 };
      if (parts && p[1] === 'banner' && (SIZE.test(p[2]) || CASH_SIZE.test(p[2]))) return sized({ kind: 'other', parts: parts }, p[2]);
    }
    return null;
  }
  // Another platform's tag, as parts: scripts and frames by their https address, empty boxes, and values for a queue. Read back from
  // the attribute and checked again; no text of a program is ever among them, and none is ever run.
  var SRC = /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?:\/[A-Za-z0-9._~\/-]*)?(?:\?[A-Za-z0-9._~=&%+,:@\/-]*)?$/;
  var ATTR = /^(?:id|class|data-[a-z0-9-]+|async|defer|type|charset|crossorigin|referrerpolicy|fetchpriority|width|height|scrolling|frameborder|marginwidth|marginheight|title|name|loading)$/;
  function partsOf(text) {
    var list;
    try { list = JSON.parse(win.atob(String(text).replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return null; }
    if (!Array.isArray(list) || !list.length || list.length > 6) return null;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || typeof p !== 'object') return null;
      if (p.el === 'push') {
        if (!/^[A-Za-z][A-Za-z0-9_]{2,39}$/.test(p.list) || !p.value || typeof p.value !== 'object') return null;
        continue;
      }
      if (p.el === 'script' || p.el === 'iframe') { if (!SRC.test(p.src)) return null; } else if (p.el !== 'div' && p.el !== 'ins') return null;
      for (var k in p.attrs) if (!ATTR.test(k) || typeof p.attrs[k] !== 'string') return null;
    }
    return list;
  }
  function autoOf(name, spec) {
    var p = String(spec || '').split(':');
    if (p[0] === 'adsterra' && p.length === 4 && HOST.test(p[2]) && pathOk(p[3]) && ((name === 'popunder' && p[1] === 'popunder') || (name === 'socialbar' && p[1] === 'socialbar'))) return { net: 'adsterra', format: p[1], host: p[2], path: p[3] };
    if (p[0] === 'other' && name === 'other' && p[1] === 'page' && p.length === 4) { var parts = partsOf(p[3]); return parts ? { net: 'other', format: 'page', parts: parts } : null; }
    if (p[0] !== 'adcash') return null;
    if (name === 'autotag' && p[1] === 'autotag' && p.length === 3 && /^[a-z0-9]{10}$/.test(p[2])) return { net: 'adcash', format: 'autotag', zone: p[2] };
    if (name === 'popunder' && p[1] === 'pop' && p.length === 3 && /^[0-9]{4,12}$/.test(p[2])) return { net: 'adcash', format: 'pop', zone: p[2] };
    if (name === 'socialbar' && p[1] === 'inpagepush' && (p.length === 3 || (p.length === 4 && /^[0-9]{1,2}$/.test(p[3]))) && /^[0-9]{4,12}$/.test(p[2])) return { net: 'adcash', format: 'inpagepush', zone: p[2], maxAds: p.length === 4 ? Number(p[3]) : 0 };
    return null;
  }

  /* ------------------------------------------------------------ the networks' own tags */
  // Adsterra's own lines carry data-cfasync="false" (it tells Cloudflare's Rocket Loader to leave the script alone) and no type;
  // its native banner also carries async and fetchpriority="high". The address is https://HOST/PATH, exactly as the tag names it.
  var STERRA = { 'data-cfasync': 'false' };
  var STERRA_NATIVE = { async: 'async', fetchpriority: 'high', 'data-cfasync': 'false' };
  function addScript(parent, src, attrs, onload, onerror) {
    var s = doc.createElement('script');
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) s.setAttribute(k, attrs[k]);
    s.onload = onload || null;
    s.onerror = onerror || null;
    s.src = src;
    parent.appendChild(s);
    return s;
  }
  // Adcash: <script id="aclib" type="text/javascript" src="//acscdn.com/script/aclib.js"></script>, once, in the head
  var aclibState = 0, aclibWaiting = []; // 0 not asked, 1 loading, 2 ready, 3 failed
  function withAclib(fn) {
    if (aclibState === 2 || aclibState === 3) { fn(aclibState === 2); return; }
    aclibWaiting.push(fn);
    if (aclibState === 1) return;
    aclibState = 1;
    var settle = function (ok) {
      if (aclibState !== 1) return;
      aclibState = ok && win.aclib ? 2 : 3;
      var list = aclibWaiting; aclibWaiting = [];
      for (var i = 0; i < list.length; i++) list[i](aclibState === 2);
    };
    addScript(doc.head, '//acscdn.com/script/aclib.js', { id: 'aclib', type: 'text/javascript' }, function () { settle(true); }, function () { settle(false); });
    setTimeout(function () { settle(false); }, EMPTY_MS);
  }

  // Builds the parts of another platform's tag in `box`, in their order. The boxes it made are returned, to see later whether they were filled.
  function build(box, parts, onload, onerror) {
    var made = [], i, k, waiting = 0;
    // a box with an id may stand on a page only once: a second one would take the first one's ad
    for (i = 0; i < parts.length; i++) if (parts[i].attrs && parts[i].attrs.id && doc.getElementById(parts[i].attrs.id)) return null;
    for (i = 0; i < parts.length; i++) if (parts[i].el === 'script' || parts[i].el === 'iframe') waiting += 1;
    var one = function () { waiting -= 1; if (waiting === 0 && onload) onload(); };
    for (i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.el === 'push') {
        // (window.LIST = window.LIST || []).push(VALUE), without ever writing over something the browser owns
        if (win[p.list] === undefined) win[p.list] = [];
        if (win[p.list] && typeof win[p.list].push === 'function') win[p.list].push(p.value);
        continue;
      }
      var n = doc.createElement(p.el);
      for (k in p.attrs) if (Object.prototype.hasOwnProperty.call(p.attrs, k)) n.setAttribute(k, p.attrs[k]);
      if (p.el === 'script' || p.el === 'iframe') {
        if (p.el === 'script' && !('async' in p.attrs)) n.async = false; // keep the platform's order
        if (p.el === 'iframe' && !p.attrs.title) n.setAttribute('title', 'Advertisement');
        n.onload = one;
        n.onerror = onerror || null;
        n.src = p.src;
      }
      if (p.el !== 'script') made.push(n);
      box.appendChild(n);
    }
    return made;
  }

  /* ------------------------------------------------------------ slots */
  var queue = [], running = false, stopped = false, started = false, boxes = 0;

  function drop(slot) {
    if (slot.parentNode) slot.parentNode.removeChild(slot);
  }
  function fits(unit, slot) {
    if (!unit.w) return true; // a native banner takes the width it is given
    var room = slot.parentNode ? slot.parentNode.clientWidth : 0;
    var screen = doc.documentElement ? doc.documentElement.clientWidth : 0;
    return (!room || unit.w <= room + SLACK) && (!screen || unit.w <= screen);
  }
  // the column an ad beside the text stands in, the text itself, and whether the two really are side by side on this screen
  function beside(slot) {
    if (!slot.classList.contains('ad-slot--side') || !slot.closest) return null;
    var col = slot.closest('[data-ads-column]');
    var text = col ? doc.querySelector(col.getAttribute('data-ads-column')) : null;
    if (!text) return null;
    var c = col.getBoundingClientRect(), t = text.getBoundingClientRect();
    return { col: col, height: t.height, now: c.left >= t.right || c.right <= t.left };
  }
  // room for one more ad next to the text: its height, less the column's own boxes and the ads already there
  function hasRoom(at, unit) {
    var items = at.col.querySelectorAll(at.col.getAttribute('data-ads-items') || '[data-ads-slot]');
    var taken = 0, seen = [], i, ads = at.col.querySelectorAll('[data-ads-slot]');
    for (i = 0; i < items.length; i++) { seen.push(items[i]); if (items[i].offsetHeight) taken += items[i].offsetHeight + GAP; }
    for (i = 0; i < ads.length; i++) if (seen.indexOf(ads[i]) < 0 && ads[i].offsetHeight) taken += ads[i].offsetHeight + GAP;
    return at.height - taken >= unit.h + 2 * GAP;
  }
  // less than half a screen below the ad before it
  function tooNear(slot) {
    var all = doc.querySelectorAll('[data-ads-slot]'), before = null, i;
    for (i = 0; i < all.length && all[i] !== slot; i++) if (!all[i].hidden) before = all[i];
    return !!before && slot.getBoundingClientRect().top - before.getBoundingClientRect().bottom < win.innerHeight / 2;
  }
  // the phone unit or the desktop unit, by the width of the screen (beside the text: by where the column stands); a desktop unit that
  // does not fit its column gives way to the phone unit
  function choose(slot) {
    var at = beside(slot);
    var wide = at ? at.now : !!(win.matchMedia && win.matchMedia(DESKTOP).matches);
    var first = unitOf(slot.getAttribute(wide ? 'data-desktop' : 'data-phone'));
    if (!first) return null;
    if (fits(first, slot)) return first;
    var small = wide && !at ? unitOf(slot.getAttribute('data-phone')) : null;
    return small && fits(small, slot) ? small : null;
  }
  function hasAd(box, unit) {
    if (unit.kind === 'adsterra-native') {
      var c = doc.getElementById('container-' + unit.key);
      return !!(c && c.children.length);
    }
    var own = unit.made || [], i;
    for (i = 0; i < own.length; i++) if (own[i].tagName === 'IFRAME' ? unit.loaded : own[i].children.length) return true;
    for (i = 0; i < box.children.length; i++) if (box.children[i].tagName !== 'SCRIPT' && own.indexOf(box.children[i]) < 0) return true;
    return false;
  }
  // Adsterra's banner script reads window.atOptions when it runs, however late it arrives: until it has answered no other Adsterra
  // banner may set them. The other networks' ads go on in the meantime.
  var sterraBusy = false;
  function next() {
    if (running || stopped) return;
    var n = 0;
    while (sterraBusy && n < queue.length && queue[n].sterra) n += 1;
    var job = queue.splice(n, 1)[0];
    if (!job) return;
    running = true;
    var done = false;
    var finish = function () { if (done) return; done = true; running = false; next(); };
    setTimeout(finish, STEP_MS);
    try { job(finish); } catch (e) { finish(); }
  }
  function fill(slot, unit, finish) {
    var box = slot.lastElementChild;
    if (!box || !slot.parentNode) { finish(); return; }
    var at = beside(slot);
    if (at && at.now && !hasRoom(at, unit)) { drop(slot); finish(); return; }
    slot.hidden = false;
    slot.classList.add('is-loading');
    if (unit.w) { box.style.width = unit.w + 'px'; box.style.minHeight = unit.h + 'px'; }
    if (at && !at.now && tooNear(slot)) { drop(slot); finish(); return; }
    var fail = function () { drop(slot); finish(); };
    // the label appears with the ad; a slot that is still empty after EMPTY_MS goes away
    var waited = 0;
    var look = function () {
      if (!slot.parentNode) return;
      if (hasAd(box, unit)) { slot.classList.remove('is-loading'); slot.classList.add('is-filled'); return; }
      waited += 500;
      if (waited >= EMPTY_MS) { drop(slot); return; }
      setTimeout(look, 500);
    };
    setTimeout(look, 500);
    var shown = function () { setTimeout(finish, 50); };
    if (unit.kind === 'adsterra-banner') {
      // <script>atOptions = { 'key' : KEY, 'format' : 'iframe', 'height' : H, 'width' : W, 'params' : {} };</script>
      // <script data-cfasync="false" src="https://HOST/PATH"></script>
      // The same unit may stand in several slots of a page (Adsterra gives one unit per size): each gets its own options and its own script.
      win.atOptions = { 'key': unit.key, 'format': 'iframe', 'height': unit.h, 'width': unit.w, 'params': {} };
      sterraBusy = true;
      var free = function (then) { return function () { sterraBusy = false; then(); next(); }; };
      addScript(box, 'https://' + unit.host + '/' + unit.path, STERRA, free(shown), free(fail));
    } else if (unit.kind === 'adsterra-native') {
      // <script async fetchpriority="high" data-cfasync="false" src="https://HOST/PATH"></script><div id="container-KEY"></div>
      if (doc.getElementById('container-' + unit.key)) { fail(); return; } // the same native unit is already on this page
      addScript(box, 'https://' + unit.host + '/' + unit.path, STERRA_NATIVE, shown, fail);
      var holder = doc.createElement('div');
      holder.id = 'container-' + unit.key;
      box.appendChild(holder);
    } else if (unit.kind === 'other') {
      unit.made = build(box, unit.parts, function () { unit.loaded = true; shown(); }, fail);
      if (!unit.made) fail();
    } else {
      // aclib.runBanner({ zoneId: 'ZONE', renderIn: '#element' })
      withAclib(function (ok) {
        if (!ok || stopped) { fail(); return; }
        if (!box.id) box.id = 'ad-box-' + (++boxes);
        try { win.aclib.runBanner({ zoneId: unit.zone, renderIn: '#' + box.id }); } catch (e) { fail(); return; }
        shown();
      });
    }
  }
  function enqueue(slot, unit) {
    var job = function (finish) { fill(slot, unit, finish); };
    job.sterra = unit.kind === 'adsterra-banner';
    queue.push(job);
    next();
  }
  // Every slot of the page that has not been taken yet joins the queue, in the order of the page. None waits for the reader to
  // come near it; a slot stays hidden until its own turn, so nothing is reserved for an ad that is not being loaded yet.
  function arm() {
    if (stopped) return;
    var slots = doc.querySelectorAll('[data-ads-slot]');
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      if (slot.__adSeen) continue;
      slot.__adSeen = true;
      var unit = choose(slot);
      if (!unit) { drop(slot); continue; }
      enqueue(slot, unit);
    }
  }

  /* ------------------------------------------------------------ automatic formats (one of each a page) */
  function runAuto() {
    var names = ['popunder', 'socialbar', 'autotag', 'other'];
    for (var i = 0; i < names.length; i++) {
      (function (name) {
        var a = autoOf(name, me.getAttribute('data-auto-' + name));
        if (!a) return;
        if (a.net === 'adsterra') {
          // <script data-cfasync="false" src="https://HOST/PATH"></script>: the Popunder in the head, the Social Bar at the end of the body
          addScript(a.format === 'popunder' ? doc.head : doc.body, 'https://' + a.host + '/' + a.path, STERRA);
          return;
        }
        if (a.net === 'other') { build(doc.body, a.parts); return; }
        withAclib(function (ok) {
          if (!ok || stopped) return;
          try {
            if (a.format === 'autotag') win.aclib.runAutoTag({ zoneId: a.zone });
            else if (a.format === 'pop') win.aclib.runPop({ zoneId: a.zone });
            else if (a.maxAds) win.aclib.runInPagePush({ zoneId: a.zone, maxAds: a.maxAds });
            else win.aclib.runInPagePush({ zoneId: a.zone });
          } catch (e) { /* the library refused the zone */ }
        });
      })(names[i]);
    }
  }

  /* ------------------------------------------------------------ starting, and stopping */
  // not while the page is only prerendered (a hover on a link) or sits in a tab the reader has not opened yet
  function whenShown(fn) {
    if (doc.prerendering) { doc.addEventListener('prerenderingchange', function () { whenShown(fn); }, { once: true }); return; }
    if (doc.visibilityState === 'hidden') {
      var seen = function () {
        if (doc.visibilityState === 'hidden') return;
        doc.removeEventListener('visibilitychange', seen);
        fn();
      };
      doc.addEventListener('visibilitychange', seen);
      return;
    }
    fn();
  }
  function begin() {
    if (stopped || !accepted()) return;
    if (started) { arm(); next(); return; }
    started = true;
    arm();
    runAuto();
  }
  function choice(value) {
    if (value === 'accepted') { stopped = false; whenShown(begin); } else stopped = true; // a "no" stops every load that has not begun
  }
  if (CONSENT_EVENT) doc.addEventListener(CONSENT_EVENT, function (e) { choice(e && e.detail); });
  if (CONTENT_EVENT) doc.addEventListener(CONTENT_EVENT, function () { if (started && !stopped && accepted()) arm(); });

  /* ------------------------------------------------------------ the cookie notice, on a site that has none of its own */
  function make(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  function showNotice(focus) {
    if (doc.getElementById('ads-consent')) return;
    var wrap = make('div', 'ads-consent');
    wrap.id = 'ads-consent';
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Cookie choices');
    var card = make('div', 'ads-consent__card');
    card.appendChild(make('h2', 'ads-consent__title', 'Advertising and cookies'));
    var p = make('p', 'ads-consent__text', 'This site is paid for by advertisements. If you accept, our advertising partners load and may store cookies or similar data on your device, and they receive your IP address and details of your browser and device. If you decline, no advertising code is loaded and the site works the same. ');
    var links = [['data-cookie-href', 'Cookie policy'], ['data-privacy-href', 'Privacy policy']];
    for (var i = 0; i < links.length; i++) {
      var href = me.getAttribute(links[i][0]);
      if (!href) continue;
      var a = make('a', '', links[i][1]);
      a.setAttribute('href', href);
      p.appendChild(a);
      p.appendChild(doc.createTextNode(i === 0 ? ' \u00b7 ' : ''));
    }
    card.appendChild(p);
    var row = make('div', 'ads-consent__actions');
    var noBtn = make('button', 'ads-consent__btn ads-consent__btn--no', 'Decline');
    var yesBtn = make('button', 'ads-consent__btn ads-consent__btn--yes', 'Accept');
    noBtn.type = 'button'; yesBtn.type = 'button';
    var close = function (value) {
      save(value);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      choice(value);
    };
    noBtn.addEventListener('click', function () { close('rejected'); });
    yesBtn.addEventListener('click', function () { close('accepted'); });
    row.appendChild(noBtn);
    row.appendChild(yesBtn);
    card.appendChild(row);
    wrap.appendChild(card);
    // first in the page, so a keyboard reaches Decline and Accept before the page's own links (it is drawn at the foot of the window)
    doc.body.insertBefore(wrap, doc.body.firstChild);
    if (focus) { wrap.tabIndex = -1; try { wrap.focus({ preventScroll: true }); } catch (e) { /* older browsers */ } }
  }
  if (OWN_NOTICE) {
    doc.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-cookie-choices]') : null;
      if (!t) return;
      e.preventDefault();
      save(null);
      showNotice(true);
    });
    if (!stored()) whenShown(function () { setTimeout(function () { if (!stored()) showNotice(false); }, 1200); });
  }

  whenShown(begin);
})();
