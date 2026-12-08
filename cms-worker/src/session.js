// Sessions: a random bearer token for the desktop app. Only its SHA-256 is stored.
import { randomToken, sha256Hex } from './crypto.js';

export const SESSION_DAYS = 30;
const DAY = 24 * 3600 * 1000;

// Starts a session for userId and returns the plain token (given to the app once).
export async function startSession(env, userId, device = '') {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, device, created_at, seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(randomToken(16), userId, await sha256Hex(token), String(device || '').slice(0, 80), now, now, now + SESSION_DAYS * DAY)
    .run();
  return token;
}
