// Sets up a dev server's owner over HTTP (no app window): accepts the printed invite with the emailed code, turns on
// phone codes, confirms the recovery codes as saved and saves a profile, then signs that helper session out. Used by
// specs that need a ready owner on their OWN dev server (so their code-email budget never meets setup.spec's).
import { randomBytes } from 'node:crypto';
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

export async function setupOwner(server: DevServer, { password, name, bio }: { password: string; name: string; bio: string }) {
  const base = server.url;
  const outbox = outboxOf(server.dataDir);
  const salt = await post(base, '/v1/auth/salt', { email: OWNER_EMAIL });
  const key = await deriveKey(password, salt.json.salt, checkKdf(salt.json.kdf));
  const first = { email: OWNER_EMAIL, code: server.invite, key, deviceId: randomBytes(32).toString('base64url'), device: 'e2e helper' };
  const seen = codeMails(OWNER_EMAIL, outbox).length;
  const a = await post(base, '/v1/setup/accept', first);
  if (a.status !== 401 || a.json?.error !== 'code_needed') throw new Error(`accept: ${a.status} ${JSON.stringify(a.json)}`);
  const emailCode = await nextCode(OWNER_EMAIL, seen, outbox);
  const b = await post(base, '/v1/setup/accept', { ...first, challenge: a.json.challenge, emailCode });
  if (b.status !== 200) throw new Error(`accept code: ${b.status} ${JSON.stringify(b.json)}`);
  const token = b.json.token as string;
  const s = await post(base, '/v1/me/totp/start', {}, token);
  const clock = { lastStep: 0 };
  const c = await post(base, '/v1/me/totp/confirm', { code: await phoneCode(s.json.secret, clock) }, token);
  if (c.status !== 200) throw new Error(`totp confirm: ${c.status}`);
  if ((await post(base, '/v1/setup/recovery-ack', undefined, token)).status !== 200) throw new Error('recovery ack');
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const p = await post(base, '/v1/me/profile', { name, slug, roleLine: 'Editor, Mayobe Bros', bio }, token, 'PUT');
  if (p.status !== 200) throw new Error(`profile: ${p.status} ${JSON.stringify(p.json)}`);
  await post(base, '/v1/auth/logout', undefined, token);
  return { secret: s.json.secret as string, clock };
}
