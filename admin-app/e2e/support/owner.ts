// Sets up a dev server's owner over HTTP (no app window): accepts the printed invite with the emailed code, turns on
// phone codes, confirms the recovery codes as saved and saves a profile, then signs that helper session out. Used by
// specs that need a ready owner on their OWN dev server (so their code-email budget never meets setup.spec's).
import { createHash, randomBytes } from 'node:crypto';
import { deriveKey, checkKdf } from '../../src/main/kdf';
import { totp } from './totp';
import { codeMails, nextCode, outboxOf } from './mail';
import type { DevServer } from './global-setup';

export const OWNER_EMAIL = 'owner@dev.local';

async function post(base: string, path: string, body: unknown, token?: string, method = 'POST') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** The phone code for the next 30 s step after `lastStep` (waits for it when needed). */
export async function phoneCode(secret: string, clock: { lastStep: number }): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if (step <= clock.lastStep) {
    await new Promise((r) => setTimeout(r, (clock.lastStep + 1) * 30_000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30_000);
  }
  clock.lastStep = step;
  return totp(secret, step * 30);
}

/** Accepts an invite over HTTP (code emailed), turns on phone codes, acknowledges the recovery codes and saves a
 * profile. Returns the session token (still signed in) and the phone secret. */
async function acceptAndSetUp(server: DevServer, email: string, invite: string, password: string, name: string, bio: string) {
  const base = server.url;
  const outbox = outboxOf(server.dataDir);
  const salt = await post(base, '/v1/auth/salt', { email });
  const key = await deriveKey(password, salt.json.salt, checkKdf(salt.json.kdf));
  const first = { email, code: invite, key, deviceId: randomBytes(32).toString('base64url'), deviceName: 'e2e helper' };
  const seen = codeMails(email, outbox).length;
  const a = await post(base, '/v1/setup/accept', first);
  if (a.status !== 401 || a.json?.error !== 'otp_needed') throw new Error(`accept: ${a.status} ${JSON.stringify(a.json)}`);
  const emailOtp = await nextCode(email, seen, outbox);
  const b = await post(base, '/v1/setup/accept', { ...first, challenge: a.json.challenge, emailOtp });
  if (b.status !== 200) throw new Error(`accept code: ${b.status} ${JSON.stringify(b.json)}`);
  const token = b.json.token as string;
  const s = await post(base, '/v1/me/totp/start', {}, token);
  const clock = { lastStep: 0 };
  const c = await post(base, '/v1/me/totp/confirm', { code: await phoneCode(s.json.secret, clock) }, token);
  if (c.status !== 200) throw new Error(`totp confirm: ${c.status}`);
  if ((await post(base, '/v1/setup/recovery-ack', undefined, token)).status !== 200) throw new Error('recovery ack');
  let slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  // the server refuses a slug that holds a team word (admin, team, staff...) for anyone but the owner: such a name gets a neutral one
  if (/admin|mayobe|moderator|team|staff|support|official/.test(slug.replace(/-/g, ''))) slug = `member-${createHash('sha256').update(email).digest('hex').slice(0, 8)}`;
  const p = await post(base, '/v1/me/profile', { name, slug, roleLine: 'Editor, Mayobe Bros', bio }, token, 'PUT');
  if (p.status !== 200) throw new Error(`profile: ${p.status} ${JSON.stringify(p.json)}`);
  return { token, secret: s.json.secret as string, clock };
}

export async function setupOwner(server: DevServer, { password, name, bio }: { password: string; name: string; bio: string }) {
  const { token, secret, clock } = await acceptAndSetUp(server, OWNER_EMAIL, server.invite, password, name, bio);
  await post(server.url, '/v1/auth/logout', undefined, token);
  return { secret, clock };
}

/** Sets up the owner and, invited by them, the given team members (each set up the same way). Every helper session is
 * signed out at the end. Code emails: one per person. */
export async function setupTeam(
  server: DevServer,
  o: { password: string; name: string; bio: string },
  members: { email: string; name: string; role: 'admin' | 'publisher'; password: string; sites?: 'all' | string[] }[],
) {
  const own = await acceptAndSetUp(server, OWNER_EMAIL, server.invite, o.password, o.name, o.bio);
  const out: Record<string, { secret: string; clock: { lastStep: number } }> = {};
  for (const m of members) {
    const inv = await post(server.url, '/v1/team/invite', { email: m.email, name: m.name, role: m.role, ...(m.sites ? { sites: m.sites } : {}) }, own.token);
    if (inv.status !== 200) throw new Error(`invite ${m.email}: ${inv.status} ${JSON.stringify(inv.json)}`);
    const mine = await acceptAndSetUp(server, m.email, inv.json.code, m.password, m.name, o.bio);
    await post(server.url, '/v1/auth/logout', undefined, mine.token);
    out[m.email] = { secret: mine.secret, clock: mine.clock };
  }
  await post(server.url, '/v1/auth/logout', undefined, own.token);
  return { owner: { secret: own.secret, clock: own.clock }, members: out };
}
