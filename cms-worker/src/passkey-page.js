// The page a browser shows for a passkey ceremony (Part P). Served by the Worker on the CMS's own https address at /passkey/r (add a
// passkey) and /passkey/l (sign in). Three static files and nothing else: no third-party script, font, picture or frame, no inline
// script or style, no cookie, no storage. The one-time value of the link is read from the #fragment (a browser never sends a fragment to
// a server), the fragment is removed from the address bar at once, and the 6-digit number of a sign-in is typed by the person here: it
// is never in the link, never in the page's HTML and never in a QR code.

// The Content-Security-Policy of the page and its two files: only this origin's own script and style, requests only to this origin, no
// frame may hold it, no form posts anywhere, no base tag.
export const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; font-src 'none'; "
  + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const COMMON = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': PAGE_CSP,
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()',
  'x-robots-tag': 'noindex, nofollow',
};
export const PAGE_HEADERS = Object.freeze({ ...COMMON, 'content-type': 'text/html; charset=utf-8' });
export const ASSET_HEADERS = Object.freeze({ ...COMMON });

const TEXT = {
  register: {
    title: 'Add a passkey',
    lead: 'Press the button, then use the fingerprint, face, PIN or security key of this device. Then type the number the Mayobe Bros Admin app shows. The passkey stays in this device\'s own store. Mayobe Bros keeps only its public part.',
    go: 'Create the passkey',
    warn: 'Only continue if you started this yourself in the Mayobe Bros Admin app. If someone sent you this link, close the page.',
  },
  login: {
    title: 'Sign in with a passkey',
    lead: 'Press the button and use your passkey. Then type the number that the Mayobe Bros Admin app shows.',
    go: 'Use my passkey',
    warn: 'Only approve if you started this sign-in yourself on your own computer. If someone sent you this link, close the page.',
  },
};

export function PAGE_HTML(kind) {
  const t = kind === 'register' ? TEXT.register : TEXT.login;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>${t.title} | Mayobe Bros Admin</title>
<link rel="stylesheet" href="/passkey/page.css">
</head>
<body data-kind="${kind === 'register' ? 'register' : 'login'}">
<main>
<p class="brand">Mayobe Bros Admin</p>
<h1 id="title">${t.title}</h1>
<p id="lead">${t.lead}</p>
<p id="asker" hidden></p>
<p id="device" hidden></p>
<p id="unverified" hidden></p>
<p id="warn" class="warn">${t.warn}</p>
<p id="status" role="status" aria-live="polite"></p>
<button id="go" type="button" disabled>${t.go}</button>
<form id="numform" hidden>
<label for="number">Number shown in the app</label>
<input id="number" name="number" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" minlength="6" autocomplete="off" autocapitalize="off" spellcheck="false" required>
<button id="confirm" type="submit">Confirm</button>
</form>
<noscript><p>This page needs JavaScript to ask for your passkey.</p></noscript>
</main>
<script src="/passkey/page.js"></script>
</body>
</html>
`;
}

export const PAGE_CSS = String.raw`:root{color-scheme:light dark;--bg:#f6f7fb;--card:#fff;--text:#14213d;--muted:#51607a;--btn:#1d4ed8;--btn-text:#fff;--line:#c9d1e0;--bad:#b3261e;--ok:#146c2e}
@media (prefers-color-scheme:dark){:root{--bg:#0d1424;--card:#16203a;--text:#eef2fb;--muted:#a9b6d0;--btn:#7aa2ff;--btn-text:#0d1424;--line:#34436a;--bad:#ff9e97;--ok:#7be39b}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:min(26rem,calc(100vw - 2rem));background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.5rem}
.brand{margin:0 0 .25rem;font-size:.85rem;color:var(--muted)}
h1{margin:0 0 .75rem;font-size:1.4rem;line-height:1.25}
p{margin:0 0 1rem}
#device{font-weight:600}
#asker{color:var(--muted)}
.warn{border-left:4px solid var(--bad);padding:.25rem .75rem;font-weight:600}
#status{min-height:1.5rem;font-weight:600}
#status[data-tone="bad"]{color:var(--bad)}
#status[data-tone="ok"]{color:var(--ok)}
button{font:inherit;font-weight:600;min-height:2.75rem;padding:.5rem 1.25rem;border:0;border-radius:10px;background:var(--btn);color:var(--btn-text);cursor:pointer}
button:disabled{opacity:.5;cursor:not-allowed}
button:focus-visible,input:focus-visible{outline:3px solid var(--text);outline-offset:2px}
form{display:grid;gap:.5rem;margin-top:1rem}
label{font-weight:600}
input{font:inherit;font-size:1.75rem;letter-spacing:.3em;text-align:center;min-height:3.25rem;border:2px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text);padding:.25rem .5rem}
[hidden]{display:none!important}
`;

export const PAGE_JS = String.raw`(function () {
  'use strict';
  var kind = document.body.getAttribute('data-kind');
  var el = function (id) { return document.getElementById(id); };
  var statusEl = el('status');
  var go = el('go');
  var form = el('numform');
  var numberEl = el('number');
  var confirmEl = el('confirm');
  var parts = String(location.hash || '').replace(/^#/, '').split('.');
  var link = parts.length === 2 && parts[0] && parts[1] ? { id: parts[0], one: parts[1] } : null;
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* the address bar keeps the fragment: harmless */ }

  function say(text, tone) {
    statusEl.textContent = text;
    if (tone) { statusEl.setAttribute('data-tone', tone); } else { statusEl.removeAttribute('data-tone'); }
  }
  function b64d(s) {
    var t = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) { t += '='; }
    var bin = atob(t);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out;
  }
  function b64e(buf) {
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) { bin += String.fromCharCode(bytes[i]); }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function post(path, body) {
    return fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; });
    });
  }
  var DEAD = 'This link is not valid, has run out, or this page was reloaded. Start again in the app.';
  var FAILED = 'This did not work. Close this page and start again in the app.';

  if (!link || !window.PublicKeyCredential || !navigator.credentials) {
    say(!link ? DEAD : 'This browser cannot use passkeys. Open the link in another browser.', 'bad');
    return;
  }
  var deviceEl = el('device');
  var busy = false;
  var assertion = null;
  var opts = null;

  function creationOptions(o) {
    var pk = o.publicKey;
    return { publicKey: {
      rp: pk.rp,
      user: { id: b64d(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
      challenge: b64d(pk.challenge),
      pubKeyCredParams: pk.pubKeyCredParams,
      timeout: pk.timeout,
      excludeCredentials: (pk.excludeCredentials || []).map(function (c) { return { type: c.type, id: b64d(c.id) }; }),
      authenticatorSelection: pk.authenticatorSelection,
      attestation: pk.attestation
    } };
  }
  function requestOptions(o) {
    var pk = o.publicKey;
    return { publicKey: { challenge: b64d(pk.challenge), rpId: pk.rpId, timeout: pk.timeout, userVerification: pk.userVerification, allowCredentials: [] } };
  }

  function finished(text) {
    go.hidden = true;
    form.hidden = true;
    say(text, 'ok');
  }

  function send(credential, number) {
    var body = { id: link.id, one: link.one, credential: credential };
    if (number !== undefined) { body.number = number; }
    return post('/passkey/finish', body).then(function (r) {
      if (r.status === 200 && r.body && r.body.ok) {
        finished(kind === 'register' ? 'Passkey added. You can close this page and go back to the app.' : 'Approved. You can close this page. The app signs in by itself.');
        return;
      }
      if (r.body && r.body.error === 'number_wrong') {
        var left = r.body.left;
        if (left > 0) {
          // the challenge was made again on the server: the passkey is asked for once more, then the number
          form.hidden = true;
          go.hidden = false;
          go.disabled = true;
          busy = false;
          assertion = null;
          confirmEl.disabled = false;
          numberEl.value = '';
          say('That number is not right. ' + left + (left === 1 ? ' try left.' : ' tries left.') + ' Press the button again, then type the number shown in the app.', 'bad');
          loadOptions(true);
          return;
        }
      }
      go.hidden = true;
      form.hidden = true;
      say(r.status === 429 ? 'Too many tries. Wait a few minutes and start again in the app.' : FAILED, 'bad');
    }).catch(function () {
      say('The connection failed. Check the network and try again.', 'bad');
      busy = false;
      go.disabled = false;
      confirmEl.disabled = false;
    });
  }

  var askerEl = el('asker');
  var unverifiedEl = el('unverified');
  function showWho(o) {
    // The place and the time are what our server saw. The computer's name and the browser are chosen by whoever started this and are
    // not checked: they are shown second, and the page says so.
    var f = o.from || {};
    var bits = [];
    if (f.place) { bits.push('near ' + f.place); }
    if (f.at) { try { bits.push('at ' + new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); } catch (e) { /* no time */ } }
    askerEl.textContent = 'Our server saw this request ' + (bits.length ? bits.join(', ') : 'from a place we could not tell') + '.';
    askerEl.hidden = false;
    var named = [];
    if (typeof o.label === 'string' && o.label) { named.push((kind === 'register' ? 'Passkey name: ' : 'Computer name: ') + o.label); }
    if (f.browser) { named.push('Browser: ' + f.browser); }
    if (named.length) {
      deviceEl.textContent = named.join('. ') + '.';
      deviceEl.hidden = false;
      unverifiedEl.textContent = 'The name and the browser are given by whoever started this. They are not checked.';
      unverifiedEl.hidden = false;
    }
  }

  // The page asks for its options as soon as it opens: that also shows WHO is asking and WHAT is being added or signed in, so the
  // person can see it before pressing the button. It asks again after a wrong number (the challenge is made again).
  function loadOptions(again) {
    return post('/passkey/options', { id: link.id, one: link.one }).then(function (r) {
      if (r.status !== 200 || !r.body || !r.body.publicKey) {
        say(r.status === 429 ? 'Too many tries. Wait a few minutes and start again in the app.' : DEAD, 'bad');
        return;
      }
      opts = r.body;
      showWho(opts);
      go.disabled = false;
      if (again) { go.focus(); }
    }).catch(function () { say('The connection failed. Check the network and reload this page.', 'bad'); });
  }
  loadOptions(false);

  go.addEventListener('click', function () {
    if (busy || !opts) { return; }
    busy = true;
    go.disabled = true;
    say('Waiting for your passkey.');
    var run;
    if (opts.kind === 'register') {
      run = navigator.credentials.create(creationOptions(opts)).then(function (c) {
        assertion = { id: c.id, rawId: b64e(c.rawId), type: c.type, response: { clientDataJSON: b64e(c.response.clientDataJSON), attestationObject: b64e(c.response.attestationObject) } };
      });
    } else {
      run = navigator.credentials.get(requestOptions(opts)).then(function (c) {
        var r2 = c.response;
        assertion = { id: c.id, rawId: b64e(c.rawId), type: c.type, response: {
          clientDataJSON: b64e(r2.clientDataJSON), authenticatorData: b64e(r2.authenticatorData), signature: b64e(r2.signature),
          userHandle: r2.userHandle ? b64e(r2.userHandle) : null } };
      });
    }
    run.then(function () {
      go.hidden = true;
      form.hidden = false;
      say('Passkey accepted. Type the 6-digit number shown in the app.');
      numberEl.focus();
    }).catch(function (err) {
      var name = err && err.name;
      say(name === 'NotAllowedError' || name === 'AbortError' ? 'The passkey was not approved. Press the button to try again.' : 'This device could not make or use the passkey. Try another device.', 'bad');
      busy = false;
      go.disabled = false;
    });
  });

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var n = String(numberEl.value || '').replace(/\s+/g, '');
    if (!/^[0-9]{6}$/.test(n) || !assertion) { say('Type the 6 digits shown in the app.', 'bad'); return; }
    confirmEl.disabled = true;
    say('Checking.');
    send(assertion, n);
  });
}());
`;
