// Mayobe Bros CMS API. Cloudflare Worker + D1 + R2. No dependencies.
// Called only by the desktop admin app (sign in, edit drafts, publish posts). Not a browser API: no CORS.
// Routes are added by later tasks (auth, sessions, drafts, publish) to ROUTES below.

import { route, error } from './http.js';
import { saltRoute, acceptRoute } from './auth.js';
import { loginRoute, unlockRoute, logoutRoute, passwordRoute } from './login.js';
import { meRoute, sessionsRoute, endSessionRoute, postsPlaceholderRoute } from './session.js';
import { teamListRoute, inviteRoute, patchRoute, resetRoute, teamSessionsRoute, teamEndSessionsRoute, auditRoute } from './team.js';
import { totpStartRoute, totpConfirmRoute, profileRoute, photoPutRoute, photoGetRoute } from './profile.js';

export const JSON_LIMIT = 64 * 1024; // the most a JSON request body may hold

// [method, path RegExp, handler(request, match, env, ctx)]
// Every route that needs a session calls requireSession(), which also applies the first-login setup gate.
const ROUTES = [
  ['POST', /^\/v1\/auth\/salt$/, saltRoute],
  ['POST', /^\/v1\/auth\/login$/, loginRoute],
  ['POST', /^\/v1\/auth\/unlock$/, unlockRoute],
  ['POST', /^\/v1\/auth\/logout$/, logoutRoute],
  ['POST', /^\/v1\/setup\/accept$/, acceptRoute],
  ['GET', /^\/v1\/me$/, meRoute],
  ['GET', /^\/v1\/me\/sessions$/, sessionsRoute],
  ['DELETE', /^\/v1\/me\/sessions\/([A-Za-z0-9_-]{1,64})$/, endSessionRoute],
  ['POST', /^\/v1\/me\/password$/, passwordRoute],
  ['POST', /^\/v1\/me\/totp\/start$/, totpStartRoute],
  ['POST', /^\/v1\/me\/totp\/confirm$/, totpConfirmRoute],
  ['PUT', /^\/v1\/me\/profile$/, profileRoute],
  ['PUT', /^\/v1\/me\/photo$/, photoPutRoute],
  ['GET', /^\/v1\/me\/photo$/, photoGetRoute],
  ['GET', /^\/v1\/team$/, teamListRoute],
  ['POST', /^\/v1\/team\/invite$/, inviteRoute],
  ['PATCH', /^\/v1\/team\/([0-9]{1,12})$/, patchRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/reset$/, resetRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamSessionsRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamEndSessionsRoute],
  ['GET', /^\/v1\/audit$/, auditRoute],
  ['GET', /^\/v1\/posts$/, postsPlaceholderRoute], // placeholder; Task 9 replaces it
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
