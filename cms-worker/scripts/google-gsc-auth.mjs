// Gets a Google OAuth refresh token for Search Console (read-only), for the owner only. Run it on YOUR computer:
//
//   read -s GOOGLE_GSC_CLIENT; read -s GOOGLE_GSC_SECRET; export GOOGLE_GSC_CLIENT GOOGLE_GSC_SECRET
//   node scripts/google-gsc-auth.mjs
//
// The client is a Google Cloud OAuth client of type "Desktop app" (Search Console API enabled). IMPORTANT: in Google
// Auth platform > Audience, set the publishing status to "In production". A project left in "Testing" makes Google end
// the refresh token after 7 days, and the stats job then fails every hour with "Search Console refused the sign-in".
// (A service account has no such limit; see the README.)
// The script opens no browser itself: it prints an address, you open it, sign in with the Google account that is a user
// of the property and allow read-only access; Google sends the browser back to this computer (127.0.0.1, a random port)
// and the script exchanges the answer for a refresh token. The refresh token is printed ONCE, to this terminal, and is
// never written to a file or sent anywhere but Google. Put it in the Worker with `npx wrangler secret put GOOGLE_GSC_REFRESH`.
// Uses PKCE and a random `state`; the listener is on the loopback address only, answers 400 to any request that is not
// the callback (a browser pre-connect, a scan) and keeps waiting, and stops after 5 minutes. No dependencies.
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
// text from outside (the error parameter) is printed without control characters (terminal escape sequences)
const plain = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 100);

const server = http.createServer();
const done = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Timed out after 5 minutes.')), 5 * 60e3);
  server.on('request', (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const answered = u.pathname === '/' && u.searchParams.get('state') === state;
    res.writeHead(answered ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' });
    if (!answered) {
      res.end('This request was not expected.'); // a stray request: ignored, keep waiting
      return;
    }
    clearTimeout(timer);
    const code = u.searchParams.get('code');
    res.end(code ? 'Done. You can close this tab and go back to the terminal.' : 'Google did not allow access. Go back to the terminal.');
    if (code) resolve(code);
    else reject(new Error(`Google answered: ${plain(u.searchParams.get('error')) || 'no code'}`));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const redirect = `http://127.0.0.1:${server.address().port}/`;

const url = new URL(AUTH_URL);
url.search = new URLSearchParams({
  client_id: client, redirect_uri: redirect, response_type: 'code', scope: SCOPE,
  access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
}).toString();
console.log('Before you start: in Google Auth platform > Audience set the publishing status to "In production".');
console.log('If it stays in "Testing", Google ends this refresh token after 7 days.\n');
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
    console.error(`Google did not give a refresh token (status ${res.status}${body.error ? `, ${plain(body.error)}` : ''}). If you signed in before, remove this app at https://myaccount.google.com/permissions and run again.`);
    process.exitCode = 1;
  } else {
    console.log('\nYour refresh token (shown once, not saved anywhere). Run `npx wrangler secret put GOOGLE_GSC_REFRESH` and paste it:\n');
    console.log(body.refresh_token);
  }
} catch (e) {
  console.error(plain(e.message));
  process.exitCode = 1;
} finally {
  server.close();
}
