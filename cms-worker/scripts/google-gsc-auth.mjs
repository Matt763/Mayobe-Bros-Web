// Gets a Google OAuth refresh token for Search Console (read-only), for the owner only. Run it on YOUR computer:
//
//   read -s GOOGLE_GSC_CLIENT; read -s GOOGLE_GSC_SECRET; export GOOGLE_GSC_CLIENT GOOGLE_GSC_SECRET
//   node scripts/google-gsc-auth.mjs
//
// The client is a Google Cloud OAuth client of type "Desktop app" (Search Console API enabled). The script opens no
// browser itself: it prints an address, you open it, sign in with the Google account that is a user of the property and
// allow read-only access; Google sends the browser back to this computer (127.0.0.1, a random port) and the script
// exchanges the answer for a refresh token. The refresh token is printed ONCE, to this terminal, and is never written to
// a file or sent anywhere but Google. Put it in the Worker with `npx wrangler secret put GOOGLE_GSC_REFRESH`.
// Uses PKCE and a random `state`; the listener accepts one request, on the loopback address only, and stops after
// 5 minutes. No dependencies.
import http from 'node:http';
import crypto from 'node:crypto';

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const client = (process.env.GOOGLE_GSC_CLIENT || '').trim();
const secret = (process.env.GOOGLE_GSC_SECRET || '').trim();
if (!client || !secret) {
  console.error('Set GOOGLE_GSC_CLIENT and GOOGLE_GSC_SECRET in the environment first (see the top of this file).');
  process.exit(1);
}

const b64 = (buf) => buf.toString('base64url');
const verifier = b64(crypto.randomBytes(48));
const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
const state = b64(crypto.randomBytes(24));

const server = http.createServer();
const done = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Timed out after 5 minutes.')), 5 * 60e3);
  server.once('request', (req, res) => {
    clearTimeout(timer);
    const u = new URL(req.url, 'http://127.0.0.1');
    const ok = u.pathname === '/' && u.searchParams.get('state') === state && u.searchParams.get('code');
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(ok ? 'Done. You can close this tab and go back to the terminal.' : 'This request was not expected.');
    if (ok) resolve(u.searchParams.get('code'));
    else reject(new Error(u.searchParams.get('error') ? `Google answered: ${u.searchParams.get('error')}` : 'Unexpected request.'));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const redirect = `http://127.0.0.1:${server.address().port}/`;

const url = new URL(AUTH_URL);
url.search = new URLSearchParams({
  client_id: client, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
  access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
}).toString();
console.log('Open this address in your browser, sign in, and allow read-only access to Search Console:\n');
console.log(url.toString());
console.log('\nWaiting (5 minutes at most)...');

try {
  const code = await done;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client, client_secret: secret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.refresh_token !== 'string') {
    console.error(`Google did not give a refresh token (status ${res.status}${body.error ? `, ${body.error}` : ''}). If you signed in before, remove this app at https://myaccount.google.com/permissions and run again.`);
    process.exitCode = 1;
  } else {
    console.log('\nYour refresh token (shown once, not saved anywhere). Run `npx wrangler secret put GOOGLE_GSC_REFRESH` and paste it:\n');
    console.log(body.refresh_token);
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  server.close();
}
