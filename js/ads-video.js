/* Video adverts before the site's own videos, shared by both websites (Mayobe Bros: js/ads-video.js; Wildlife Universe:
   src/js/ads-video.js; the two copies must stay byte-identical, each site's tests pin this file's SHA-256).
   Only an article that holds a video of the site's own, with video adverts switched on, loads it. It is a small VAST client of
   our own: no library, no network script. The advert plays in the page's own <video> element, the one the reader pressed.

   Rules it keeps:
   - Nothing is fetched before the reader presses play, and nothing at all unless the reader accepted the cookie notice.
   - Never before a YouTube video (YouTube forbids it): only a <video> element that matches data-videos gets an advert.
   - Only the first video played on a page, not on a Save-Data connection, not offline, not before a video shorter than
     data-min-seconds, and within the limits per visit and per data-every-minutes.
   - The same <video> element plays the advert and then the video (a phone grants sound to the element the reader pressed):
     the press starts it, it is paused while the tag is fetched, its address is changed to the advert's file, and afterwards the
     original address, caption tracks, speed and loop are put back and the video starts from the beginning by itself.
   - The tag and its wrappers (five at most) get four seconds together, the advert's first picture eight; after that, on any
     error, on "Skip advert" and at the end, the reader's own video plays.
   - Linear in-line adverts with a plain MP4 or WebM file only. VPAID and SIMID creatives are refused (they would run the
     advertiser's script in the page); AdVerifications, Icons, Extensions, companions and non-linear adverts are ignored.
   - An advert longer than 31 seconds can be skipped after 5 seconds at the latest; no advert in the middle of a video.

   The script tag carries the settings:
     data-consent-key     the localStorage key that holds "accepted" or "rejected"
     data-videos          the CSS selector of the videos that may get an advert
     data-tag             "adcash:vast:ZONE" (Adcash's in-stream tag; Adsterra has no VAST adverts)
     data-visit-key       sessionStorage: how many adverts this visit has shown
     data-last-key        localStorage: when the last advert was shown (milliseconds)
     data-skip-after, data-every-minutes, data-per-visit, data-min-seconds   whole numbers */
(function () {
  'use strict';
  var win = window, doc = document;
  var me = doc.currentScript;
  if (!me || win.__adsVideo) return;
  win.__adsVideo = true;

  var TAG_MS = 4000;     // the tag and all its wrappers
  var META_MS = 2000;    // waiting to learn how long the reader's video is
  var FRAME_MS = 8000;   // the advert's first picture
  var STALL_S = 8;       // seconds an advert may stand still before the reader's own video starts
  var WRAPPERS = 5;
  var LONG_AD = 31;      // seconds: a longer advert must be skippable ...
  var LONG_SKIP = 5;     // ... by this second
  var MAX_HEIGHT = 1080;
  var MAX_PIXELS = 30;   // trackers of one kind

  var NAME = /^[a-z0-9-]{3,48}$/;

  function attr(name) { return me.getAttribute(name) || ''; }
  function num(name, first, least, most) {
    var v = attr(name);
    if (!/^[0-9]{1,4}$/.test(v)) return first;
    var n = Number(v);
    return n < least || n > most ? first : n;
  }
  // the tag's address, built from the checked fields the page carries
  function tagUrl(spec) {
    var p = String(spec || '').split(':');
    if (p[0] === 'adcash' && p[1] === 'vast' && p.length === 3 && /^[0-9]{4,12}$/.test(p[2])) return 'https://youradexchange.com/video/select.php?r=' + p[2];
    return '';
  }

  var CONSENT_KEY = attr('data-consent-key');
  var SELECTOR = attr('data-videos');
  var TAG = tagUrl(attr('data-tag'));
  var VISIT_KEY = NAME.test(attr('data-visit-key')) ? attr('data-visit-key') : '';
  var LAST_KEY = NAME.test(attr('data-last-key')) ? attr('data-last-key') : '';
  var SKIP_AFTER = num('data-skip-after', 5, 0, 15);
  var EVERY_MIN = num('data-every-minutes', 10, 0, 1440);
  var PER_VISIT = num('data-per-visit', 3, 1, 20);
  var MIN_SECONDS = num('data-min-seconds', 60, 0, 3600);
  if (!TAG || !CONSENT_KEY || !SELECTOR || !VISIT_KEY || !LAST_KEY || !win.fetch || !win.DOMParser || !win.Promise) return;

  /* ------------------------------------------------------------ may this press get an advert? */
  function readNumber(store, key) {
    var v = store.getItem(key);
    return v && /^[0-9]{1,15}$/.test(v) ? Number(v) : 0;
  }
  // false also when storage cannot be read: then neither the reader's choice nor the limits are known
  function allowed() {
    try {
      if (win.localStorage.getItem(CONSENT_KEY) !== 'accepted') return false;
      var c = win.navigator && win.navigator.connection;
      if (c && c.saveData) return false;
      if (win.navigator && win.navigator.onLine === false) return false;
      if (readNumber(win.sessionStorage, VISIT_KEY) >= PER_VISIT) return false;
      var last = readNumber(win.localStorage, LAST_KEY);
      if (EVERY_MIN && last && Date.now() - last < EVERY_MIN * 60000 && Date.now() >= last) return false;
      return true;
    } catch (e) { return false; }
  }
  function countOne() {
    try {
      win.sessionStorage.setItem(VISIT_KEY, String(readNumber(win.sessionStorage, VISIT_KEY) + 1));
      win.localStorage.setItem(LAST_KEY, String(Date.now()));
    } catch (e) { /* storage may be blocked */ }
  }

  /* ------------------------------------------------------------ small helpers */
  function httpsOf(u) {
    var s = String(u || '').replace(/^\s+|\s+$/g, '');
    if (/^\/\//.test(s)) s = 'https:' + s;
    if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7);
    return /^https:\/\/[^\s<>"']+$/i.test(s) && s.length <= 4000 ? s : '';
  }
  function textOf(el) { return el ? String(el.textContent || '').replace(/^\s+|\s+$/g, '') : ''; }
  function all(node, name) { return node ? node.getElementsByTagName(name) : []; }
  // "00:00:15", "00:00:15.500" -> seconds; anything else -> -1
  function clock(t) {
    var m = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(String(t || '').replace(/^\s+|\s+$/g, ''));
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number('0.' + m[4]) : 0) : -1;
  }
  function stamp(sec) {
    var s = Math.max(0, sec || 0), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = (s % 60).toFixed(3);
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ':' + (Number(r) < 10 ? '0' : '') + r;
  }
  var sent = []; // the pictures stay referenced until they have loaded
  function pixel(url, ctx) {
    var u = httpsOf(url);
    if (!u) return;
    var head = encodeURIComponent(stamp(ctx && ctx.time));
    u = u.replace(/\[CACHEBUSTING\]/g, String(10000000 + Math.floor(Math.random() * 89999999)))
      .replace(/\[TIMESTAMP\]/g, encodeURIComponent(new Date().toISOString()))
      .replace(/\[CONTENTPLAYHEAD\]|\[ADPLAYHEAD\]/g, head)
      .replace(/\[ASSETURI\]/g, encodeURIComponent((ctx && ctx.asset) || ''))
      .replace(/\[ERRORCODE\]/g, String((ctx && ctx.code) || 900));
    try { var i = new win.Image(); i.src = u; sent.push(i); if (sent.length > 80) sent.shift(); } catch (e) { /* no pictures */ }
  }
  function pixels(list, ctx) { for (var i = 0; list && i < list.length; i++) pixel(list[i], ctx); }
  function push(list, url) { var u = httpsOf(url); if (u && list.length < MAX_PIXELS) list.push(u); }

  /* ------------------------------------------------------------ the tag: fetch, follow wrappers, read the advert */
  // Resolves to { file, duration, skipOffset, clickThrough, impressions, clicks, events } or rejects with { code, errors }.
  // The networks answer a tag with the reader's cookies in mind (Adcash echoes the page's origin and allows credentials), so the
  // request carries them; a host on the way that does not allow that is asked once more without.
  function getXml(url, signal) {
    var read = function (r) {
      if (!r || !r.ok) throw new Error('http');
      return r.text();
    };
    return win.fetch(url, { credentials: 'include', signal: signal }).then(read, function (err) {
      if (signal && signal.aborted) throw err;
      return win.fetch(url, { credentials: 'omit', signal: signal }).then(read);
    }).then(function (text) {
      var xml = new win.DOMParser().parseFromString(text, 'text/xml');
      var root = xml && xml.documentElement;
      if (!root || root.nodeName !== 'VAST' || all(xml, 'parsererror').length) throw new Error('xml');
      return root;
    });
  }
  function loadAd(target) {
    var acc = { errors: [], impressions: [], clicks: [], events: {} };
    var ctl = win.AbortController ? new win.AbortController() : null;
    var timer = 0;
    var fail = function (code) { return { code: code, errors: acc.errors }; };
    var collect = function (root) {
      var i, list = all(root, 'Error');
      for (i = 0; i < list.length; i++) push(acc.errors, textOf(list[i]));
      list = all(root, 'Impression');
      for (i = 0; i < list.length; i++) push(acc.impressions, textOf(list[i]));
      var linears = all(root, 'Linear');
      for (var l = 0; l < linears.length; l++) {
        list = all(linears[l], 'Tracking');
        for (i = 0; i < list.length; i++) {
          var ev = list[i].getAttribute('event') || '';
          if (!/^[A-Za-z]{2,24}$/.test(ev)) continue;
          if (!acc.events[ev]) acc.events[ev] = [];
          push(acc.events[ev], textOf(list[i]));
        }
        list = all(linears[l], 'ClickTracking');
        for (i = 0; i < list.length; i++) push(acc.clicks, textOf(list[i]));
      }
    };
    var step = function (url, depth) {
      return getXml(url, ctl ? ctl.signal : undefined).then(function (root) {
        collect(root);
        var ad = all(root, 'Ad')[0];
        if (!ad) throw fail(303);
        var wrapper = all(ad, 'Wrapper')[0], inline = all(ad, 'InLine')[0];
        if (!inline && wrapper) {
          if (depth >= WRAPPERS) throw fail(302);
          var next = httpsOf(textOf(all(wrapper, 'VASTAdTagURI')[0]));
          if (!next) throw fail(300);
          return step(next, depth + 1);
        }
        if (!inline) throw fail(303);
        return readInline(inline);
      }, function (err) {
        if (err && err.code) throw err;
        throw fail(err && err.message === 'xml' ? 100 : 301); // not VAST at all, or no answer in time
      });
    };
    var readInline = function (inline) {
      var linears = all(inline, 'Linear'), linear = null, i;
      for (i = 0; i < linears.length && !linear; i++) if (all(linears[i], 'MediaFile').length || all(linears[i], 'InteractiveCreativeFile').length) linear = linears[i];
      if (!linear) throw fail(403);
      // SIMID: the creative expects its own script to run over the video. Refused.
      if (all(linear, 'InteractiveCreativeFile').length) throw fail(403);
      var files = all(linear, 'MediaFile'), best = null, probe = doc.createElement('video');
      for (i = 0; i < files.length; i++) {
        var f = files[i];
        if (f.getAttribute('apiFramework')) continue; // VPAID
        var delivery = (f.getAttribute('delivery') || 'progressive').toLowerCase();
        var type = (f.getAttribute('type') || '').toLowerCase();
        var url = httpsOf(textOf(f));
        var w = Number(f.getAttribute('width')) || 0, h = Number(f.getAttribute('height')) || 0, rate = Number(f.getAttribute('bitrate')) || 0;
        if (delivery !== 'progressive' || (type !== 'video/mp4' && type !== 'video/webm') || !url || h > MAX_HEIGHT) continue;
        if (probe.canPlayType && !probe.canPlayType(type)) continue;
        var off = Math.abs(w - target);
        if (!best || off < best.off || (off === best.off && (rate < best.rate || (rate === best.rate && type === 'video/mp4' && best.type !== 'video/mp4')))) best = { url: url, off: off, rate: rate, type: type };
      }
      if (!best) throw fail(403);
      var through = httpsOf(textOf(all(linear, 'ClickThrough')[0]));
      return {
        file: best.url, duration: clock(textOf(all(linear, 'Duration')[0])), skipOffset: linear.getAttribute('skipoffset') || '',
        clickThrough: through, impressions: acc.impressions, clicks: acc.clicks, events: acc.events, errors: acc.errors
      };
    };
    return new win.Promise(function (resolve, reject) {
      timer = setTimeout(function () {
        if (ctl) { try { ctl.abort(); } catch (e) { /* already settled */ } }
        reject(fail(301));
      }, TAG_MS);
      step(TAG, 0).then(function (ad) { clearTimeout(timer); resolve(ad); }, function (err) { clearTimeout(timer); reject(err && err.code ? err : fail(900)); });
    });
  }

  /* ------------------------------------------------------------ the advert on the reader's own player */
  function make(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }
  function seconds(n) { var s = Math.max(0, Math.ceil(n)); return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + s % 60; }

  var decided = false; // the first video played on the page decides, whatever comes of it

  function run(video) {
    var host = (video.closest && video.closest('.plyr')) || video.parentNode;
    var phase = 'wait'; // wait (learning the length, fetching the tag) -> ad -> done
    var timers = [], offs = [];
    var later = function (fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; };
    var on = function (type, fn) { video.addEventListener(type, fn); offs.push(function () { video.removeEventListener(type, fn); }); };
    var saved = null, ad = null, started = false, reached = 0, wasMuted = false, wasPaused = false, fired = {}, skipAt = -1;

    // the advert's furniture: a label, the way to the advertiser, the skip button, and a line for screen readers
    var ui = make('div', 'ad-video');
    var label = make('span', 'ad-video__label', 'Advertisement');
    var visit = make('a', 'ad-video__visit', 'Visit advertiser');
    var wait = make('span', 'ad-video__wait');
    var skip = make('button', 'ad-video__skip', 'Skip advert');
    var live = make('span', 'ad-video__live');
    skip.type = 'button'; skip.hidden = true; wait.hidden = true; visit.hidden = true;
    visit.setAttribute('target', '_blank'); visit.setAttribute('rel', 'noopener');
    live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
    ui.appendChild(label); ui.appendChild(visit); ui.appendChild(wait); ui.appendChild(skip); ui.appendChild(live);
    if (host) { host.appendChild(ui); if (host.classList) host.classList.add('has-advert'); }

    var ctx = function () { return { time: started ? video.currentTime : 0, asset: ad ? ad.file : '' }; };
    var track = function (name) { if (ad && ad.events[name]) pixels(ad.events[name], ctx()); };
    var once = function (name) { if (fired[name]) return; fired[name] = true; track(name); };

    // back to the reader's video: everything as it was, from the beginning, without another press
    var finish = function () {
      if (phase === 'done') return;
      var swapped = phase === 'ad';
      phase = 'done';
      var i;
      for (i = 0; i < timers.length; i++) clearTimeout(timers[i]);
      for (i = 0; i < offs.length; i++) offs[i]();
      if (ui.parentNode) ui.parentNode.removeChild(ui);
      if (host && host.classList) host.classList.remove('has-advert');
      if (swapped && saved) {
        if (saved.src === null) video.removeAttribute('src'); else video.setAttribute('src', saved.src);
        video.loop = saved.loop;
        try { video.load(); } catch (e) { /* the element went away */ }
        try { video.playbackRate = saved.rate; } catch (e) { /* not settable */ }
        for (i = 0; i < saved.tracks.length; i++) { try { saved.tracks[i][0].mode = saved.tracks[i][1]; } catch (e) { /* a track that went away */ } }
      }
      try { var p = video.play(); if (p && p.catch) p.catch(function () { /* the reader can press play */ }); } catch (e) { /* the reader can press play */ }
    };
    var giveUp = function (code, errors) {
      pixels(errors || (ad && ad.errors), { code: code, time: started ? video.currentTime : 0, asset: ad ? ad.file : '' });
      finish();
    };

    // while the tag is fetched the video waits; a second press does not start it early
    on('play', function () {
      if (phase === 'wait') { try { video.pause(); } catch (e) { /* nothing to pause */ } return; }
      if (phase === 'ad' && started && wasPaused) { wasPaused = false; track('resume'); }
    });
    try { video.pause(); } catch (e) { /* nothing to pause */ }

    var play = function (found) {
      if (phase !== 'wait') return;
      ad = found;
      phase = 'ad';
      var modes = [], tt = video.textTracks, i;
      for (i = 0; tt && i < tt.length; i++) { modes.push([tt[i], tt[i].mode]); try { tt[i].mode = 'disabled'; } catch (e) { /* read-only */ } }
      saved = { src: video.getAttribute('src'), loop: video.loop, rate: video.playbackRate, tracks: modes };
      wasMuted = video.muted || video.volume === 0;
      video.loop = false;
      try { video.playbackRate = 1; } catch (e) { /* not settable */ }
      video.setAttribute('src', ad.file);
      try { video.load(); } catch (e) { /* older browsers */ }
      if (ad.clickThrough) {
        visit.setAttribute('href', ad.clickThrough);
        visit.hidden = false;
        visit.addEventListener('click', function () { pixels(ad.clicks, ctx()); try { video.pause(); } catch (e) { /* nothing to pause */ } });
      }
      skip.addEventListener('click', function () { if (phase !== 'ad') return; track('skip'); finish(); });
      later(function () { if (!started) giveUp(402); }, FRAME_MS);

      var begin = function () {
        if (started || phase !== 'ad') return;
        started = true;
        countOne();
        pixels(ad.impressions, ctx());
        track('creativeView'); track('start');
        var d = isFinite(video.duration) && video.duration > 0 ? video.duration : ad.duration;
        var at = SKIP_AFTER, off = ad.skipOffset, pct = /^(\d{1,3}(?:\.\d+)?)%$/.exec(off);
        if (pct && d > 0) at = Math.min(at, d * Number(pct[1]) / 100);
        else if (clock(off) >= 0) at = Math.min(at, clock(off));
        if (d > LONG_AD) at = Math.min(at, LONG_SKIP);
        skipAt = at;
        live.textContent = 'Advertisement. Your video starts after it.';
        tick();
        watch();
      };
      // a connection that stalls sends no error: an advert that stands still, and was not paused, gives way to the reader's video
      var still = 0, stood = -1;
      var watch = function () {
        if (phase !== 'ad') return;
        still = !video.paused && video.currentTime === stood ? still + 1 : 0;
        stood = video.currentTime;
        if (still >= STALL_S) { giveUp(402); return; }
        later(watch, 1000);
      };
      var tick = function () {
        if (phase !== 'ad' || !started) return;
        var t = video.currentTime || 0;
        var d = isFinite(video.duration) && video.duration > 0 ? video.duration : ad.duration;
        if (!video.seeking && t > reached) reached = t;
        if (d > 0) {
          label.textContent = 'Advertisement \u00b7 ' + seconds(d - t);
          if (t >= d * 0.25) once('firstQuartile');
          if (t >= d * 0.5) once('midpoint');
          if (t >= d * 0.75) once('thirdQuartile');
        }
        if (skip.hidden && skipAt >= 0 && (d <= 0 || skipAt < d)) {
          if (t >= skipAt) {
            wait.hidden = true; skip.hidden = false;
            live.textContent = 'You can skip the advert now.';
          } else { wait.hidden = false; wait.textContent = 'Skip in ' + Math.ceil(skipAt - t); }
        }
      };
      on('playing', begin);
      on('timeupdate', function () { if (!started && video.currentTime > 0) begin(); tick(); });
      on('pause', function () { if (phase === 'ad' && started && !video.ended) { wasPaused = true; track('pause'); } });
      on('volumechange', function () {
        var m = video.muted || video.volume === 0;
        if (phase !== 'ad' || m === wasMuted) return;
        wasMuted = m;
        if (started) track(m ? 'mute' : 'unmute');
      });
      // no jumping ahead, and no faster playing, while the advert runs
      on('seeking', function () { if (phase === 'ad' && video.currentTime > reached + 1) { try { video.currentTime = reached; } catch (e) { /* not seekable */ } } });
      on('ratechange', function () { if (phase === 'ad' && video.playbackRate !== 1) { try { video.playbackRate = 1; } catch (e) { /* not settable */ } } });
      on('ended', function () { if (phase !== 'ad') return; once('firstQuartile'); once('midpoint'); once('thirdQuartile'); track('complete'); finish(); });
      on('error', function () { if (phase === 'ad') giveUp(405); });
      try { var p = video.play(); if (p && p.catch) p.catch(function () { if (phase === 'ad' && !started) giveUp(405); }); } catch (e) { giveUp(405); }
    };

    // how long is the reader's video? (its data starts to arrive with the press)
    var asked = false;
    var fetchTag = function () {
      if (phase !== 'wait' || asked) return;
      asked = true;
      var d = video.duration;
      if (!isFinite(d) || d < MIN_SECONDS) { finish(); return; }
      var width = (host && host.clientWidth) || video.clientWidth || 640;
      loadAd(width * Math.min(win.devicePixelRatio || 1, 2)).then(play, function (err) { if (phase === 'wait') giveUp(err.code, err.errors); });
    };
    if (isFinite(video.duration) && video.duration > 0) fetchTag();
    else {
      on('loadedmetadata', fetchTag);
      on('durationchange', function () { if (isFinite(video.duration) && video.duration > 0) fetchTag(); });
      on('error', function () { if (phase === 'wait') finish(); });
      later(function () { if (phase === 'wait' && !(isFinite(video.duration) && video.duration > 0)) finish(); }, META_MS);
    }
  }

  // media events do not bubble, but they can be caught on their way down
  doc.addEventListener('play', function (e) {
    var v = e.target;
    if (decided || !v || v.tagName !== 'VIDEO' || !v.matches || !v.matches(SELECTOR)) return;
    if (v.hasAttribute('data-no-plyr') || v.autoplay) return;
    decided = true;
    if (!allowed()) return;
    run(v);
  }, true);
})();
