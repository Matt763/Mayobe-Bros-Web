// Per-person budgets for the routes that cost something (GitHub calls, storage, mail). One counter per person and
// bucket in login_fails (keys "rl:<bucket>:<user id>"), the same atomic statement the salt route uses. A refused call
// answers 429 rate_limited with Retry-After; the counter keeps counting refused calls inside the window.
import { throttle } from './lockout.js';

export const BUDGETS = {
  publish: [30, 10 * 60 * 1000], // publish, unpublish and delete together
  upload: [60, 10 * 60 * 1000], // draft pictures
  draft: [120, 60 * 60 * 1000], // new drafts
  invite: [20, 60 * 60 * 1000], // team invitations
  necta: [600, 10 * 60 * 1000], // the NECTA Results screen (it asks every 5 seconds while a run works) and its buttons
  nectacheck: [10, 10 * 60 * 1000], // Check for new results: each one asks NECTA for up to six pages
  share: [30, 10 * 60 * 1000], // opening and closing the app's download page
  read: [2000, 10 * 60 * 1000], // the routes that read the site from GitHub (posts list, one post, site)
  account: [30, 10 * 60 * 1000], // my own username, email, authenticator, sessions and the step-up (Part A)
  emailchange: [3, 60 * 60 * 1000], // new-email requests (each one sends a message)
  emailconfirm: [10, 10 * 60 * 1000], // confirmations of a new email (also capped by 5 tries per OTP)
  identity: [30, 60 * 60 * 1000], // the owner's edits of a member's name, username or email
  teamdanger: [10, 60 * 60 * 1000], // the owner's authenticator resets and deletes
  teamemail: [10, 60 * 60 * 1000], // the owner's new-email requests for a member (each one sends a message)
  vault: [30, 10 * 60 * 1000], // Settings > Connections: every call of the screen, tests and changes together
  // The tests of a key (the outbound calls, and the real message of a Resend test) have their own small budget, apart from the mail
  // budget the sign-in OTPs need: 5 in 10 minutes and 30 a day for the owner.
  comments: [200, 10 * 60 * 1000], // the Comments screen and the app's 60-second feed (a signed-in app asks about 10 times in 10 minutes)
  commentact: [60, 10 * 60 * 1000], // approve, spam, delete and reply together
  subscribers: [300, 10 * 60 * 1000], // the Subscribers screen, its export (100 a page) and the app's 60-second feed
  notices: [120, 10 * 60 * 1000], // a locked phone's questions (src/notices.js): three every 5 minutes
  noticekey: [30, 10 * 60 * 1000],
  subscriberact: [240, 10 * 60 * 1000], // adding (a list goes in requests of 5 or 50), unsubscribing and removing together
  vaulttest: [5, 10 * 60 * 1000],
  vaultday: [30, 24 * 60 * 60 * 1000],
  // The AI tools (src/ai.js), counted before a provider is asked: every call costs the owner money.
  aitext: [15, 10 * 60 * 1000], // the writers (Claude, OpenAI): 15 in 10 minutes
  aitextday: [60, 24 * 60 * 60 * 1000], // and 60 a day
  aiimage: [6, 10 * 60 * 1000], // pictures (Gemini): 6 in 10 minutes
  aiimageday: [20, 24 * 60 * 60 * 1000], // and 20 a day
};

// THROWS a ready 429 Response when `user` has used up the bucket.
export async function limit(env, user, bucket) {
  const [max, windowMs] = BUDGETS[bucket];
  const r = await throttle(env, `rl:${bucket}:${user.id}`, max, windowMs, Date.now());
  if (r.ok) return;
  throw new Response(JSON.stringify({ error: 'rate_limited' }), {
    status: 429,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'retry-after': String(r.wait),
    },
  });
}
