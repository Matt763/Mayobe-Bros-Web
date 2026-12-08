// Mayobe Bros CMS API. Cloudflare Worker + D1 + R2. No dependencies.
// Called only by the desktop admin app (sign in, edit drafts, publish posts). Not a browser API: no CORS.
// Routes are added by later tasks (auth, sessions, drafts, publish) to ROUTES below.

import { route, error } from './http.js';
import { saltRoute, acceptRoute } from './auth.js';

export const JSON_LIMIT = 64 * 1024; // the most a JSON request body may hold

// [method, path RegExp, handler(request, match, env, ctx)]
const ROUTES = [
  ['POST', /^\/v1\/auth\/salt$/, saltRoute],
  ['POST', /^\/v1\/setup\/accept$/, acceptRoute],
];

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(ROUTES, request, env, ctx);
    } catch {
      return error(500, 'server_error');
    }
  },
};
