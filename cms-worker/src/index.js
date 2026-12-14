// Mayobe Bros CMS API. Cloudflare Worker + D1 + R2. No dependencies.
// Called only by the desktop admin app (sign in, edit drafts, publish posts). Not a browser API: no CORS.
// Routes are added by later tasks (auth, sessions, drafts, publish) to ROUTES below.

import { route, error } from './http.js';
import { saltRoute, acceptRoute } from './auth.js';
import { tempAcceptRoute } from './first-run.js';
import { purgeLoginFails } from './lockout.js';
import { loginRoute, unlockRoute, logoutRoute, passwordRoute } from './login.js';
import { meRoute, sessionsRoute, endSessionRoute } from './session.js';
import { teamListRoute, inviteRoute, patchRoute, resetRoute, unlockMemberRoute, teamSessionsRoute, teamEndSessionsRoute, auditRoute } from './team.js';
import { totpStartRoute, totpConfirmRoute, profileRoute, photoPutRoute, photoGetRoute, recoveryAckRoute, recoveryRegenerateRoute, myRecoveryRoute } from './profile.js';
import {
  siteRoute, postsRoute, postRoute, createDraftRoute, getDraftRoute, saveDraftRoute, versionsRoute, restoreRoute,
  mediaPutRoute, mediaGetRoute, mediaDeleteRoute,
} from './drafts.js';
import { publishRoute, unpublishRoute, deleteRoute } from './publish.js';
import { statusRoute } from './status.js';
import { readinessRoute } from './readiness.js';
import { myDevicesRoute, removeMyDeviceRoute, teamDevicesRoute, removeTeamDeviceRoute } from './devices.js';
import { runCron, JOBS } from './stats/cron.js';
import { withRollupJobs } from './stats/rollup.js';
import { withGscJobs } from './stats/gsc.js';
import { withCwaJobs } from './stats/cwa.js';
import {
  overviewRoute, realtimeRoute, postsRoute as statsPostsRoute, postRoute as statsPostRoute, dimRoute, eventsRoute,
  searchTermsRoute, notFoundRoute, qualityRoute, searchRoute, indexingRoute, speedRoute,
} from './stats/routes.js';

export const JSON_LIMIT = 64 * 1024; // the most a JSON request body may hold

// [method, path RegExp, handler(request, match, env, ctx)]
// Every route that needs a session calls requireSession(), which also applies the first-login setup gate.
const ROUTES = [
  ['POST', /^\/v1\/auth\/salt$/, saltRoute],
  ['POST', /^\/v1\/auth\/login$/, loginRoute],
  ['POST', /^\/v1\/auth\/unlock$/, unlockRoute],
  ['POST', /^\/v1\/auth\/logout$/, logoutRoute],
  ['POST', /^\/v1\/setup\/accept$/, acceptRoute],
  ['POST', /^\/v1\/temp-password\/accept$/, tempAcceptRoute],
  ['POST', /^\/v1\/setup\/recovery-ack$/, recoveryAckRoute],
  ['POST', /^\/v1\/setup\/recovery-regenerate$/, recoveryRegenerateRoute],
  ['GET', /^\/v1\/me$/, meRoute],
  ['GET', /^\/v1\/me\/sessions$/, sessionsRoute],
  ['DELETE', /^\/v1\/me\/sessions\/([A-Za-z0-9_-]{1,64})$/, endSessionRoute],
  ['GET', /^\/v1\/me\/devices$/, myDevicesRoute],
  ['DELETE', /^\/v1\/me\/devices\/([0-9]{1,12})$/, removeMyDeviceRoute],
  ['POST', /^\/v1\/me\/password$/, passwordRoute],
  ['POST', /^\/v1\/me\/recovery$/, myRecoveryRoute],
  ['POST', /^\/v1\/me\/totp\/start$/, totpStartRoute],
  ['POST', /^\/v1\/me\/totp\/confirm$/, totpConfirmRoute],
  ['PUT', /^\/v1\/me\/profile$/, profileRoute],
  ['PUT', /^\/v1\/me\/photo$/, photoPutRoute],
  ['GET', /^\/v1\/me\/photo$/, photoGetRoute],
  ['GET', /^\/v1\/team$/, teamListRoute],
  ['POST', /^\/v1\/team\/invite$/, inviteRoute],
  ['PATCH', /^\/v1\/team\/([0-9]{1,12})$/, patchRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/reset$/, resetRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/unlock$/, unlockMemberRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamSessionsRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamEndSessionsRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/devices$/, teamDevicesRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/devices\/([0-9]{1,12})$/, removeTeamDeviceRoute],
  ['GET', /^\/v1\/audit$/, auditRoute],
  ['GET', /^\/v1\/site$/, siteRoute],
  ['GET', /^\/v1\/posts$/, postsRoute],
  ['GET', /^\/v1\/posts\/([^/]{1,200})$/, postRoute],
  ['DELETE', /^\/v1\/posts\/([^/]{1,200})$/, deleteRoute],
  ['POST', /^\/v1\/posts\/([^/]{1,200})\/unpublish$/, unpublishRoute],
  ['POST', /^\/v1\/drafts$/, createDraftRoute],
  ['GET', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})$/, getDraftRoute],
  ['PUT', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})$/, saveDraftRoute],
  ['GET', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/versions$/, versionsRoute],
  ['POST', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/restore\/([0-9]{1,9})$/, restoreRoute],
  ['PUT', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/media\/([^/]{1,240})$/, mediaPutRoute],
  ['GET', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/media\/([^/]{1,240})$/, mediaGetRoute],
  ['DELETE', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/media\/([^/]{1,240})$/, mediaDeleteRoute],
  ['POST', /^\/v1\/drafts\/([A-Za-z0-9_-]{1,64})\/publish$/, publishRoute],
  ['GET', /^\/v1\/status\/([^/]{1,100})$/, statusRoute],
  ['GET', /^\/v1\/readiness$/, readinessRoute],
  // Stats (Phase 4): every role signs in; who may read what is decided in src/stats/scope.js (403 stats_forbidden):
  // owner and admin every route, publisher only posts (their own) and post/:slug for one of their own posts.
  ['GET', /^\/v1\/stats\/overview$/, overviewRoute],
  ['GET', /^\/v1\/stats\/realtime$/, realtimeRoute],
  ['GET', /^\/v1\/stats\/posts$/, statsPostsRoute],
  ['GET', /^\/v1\/stats\/post\/([^/]{1,200})$/, statsPostRoute],
  ['GET', /^\/v1\/stats\/dim\/([^/]{1,40})$/, dimRoute],
  ['GET', /^\/v1\/stats\/events$/, eventsRoute],
  ['GET', /^\/v1\/stats\/search-terms$/, searchTermsRoute],
  ['GET', /^\/v1\/stats\/notfound$/, notFoundRoute],
  ['GET', /^\/v1\/stats\/quality$/, qualityRoute],
  ['GET', /^\/v1\/stats\/search$/, searchRoute],
  ['GET', /^\/v1\/stats\/indexing$/, indexingRoute],
  ['GET', /^\/v1\/stats\/speed$/, speedRoute],
];

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(ROUTES, request, env, ctx);
    } catch {
      return error(500, 'server_error');
    }
  },
  // The 15-minute cron (wrangler.jsonc triggers): stats jobs (src/stats/cron.js). The scheduled time, not the clock,
  // decides which days and jobs are due, so a late start does not shift them.
  scheduled(event, env, ctx) {
    const p = runCron(env, ctx, event?.scheduledTime ?? Date.now(), withCwaJobs(withGscJobs(withRollupJobs(JOBS))));
    ctx.waitUntil(p);
    // Housekeeping, once a day (the first run after 03:00 UTC): old sign-in lockout rows. One D1 statement, so it fits the
    // run's spare subrequests (the stats budget keeps SUBREQUEST_MAX 40 of the Free plan's 50); a failure changes nothing.
    const at = new Date(event?.scheduledTime ?? Date.now());
    if (at.getUTCHours() === 3 && at.getUTCMinutes() < 15) ctx.waitUntil(purgeLoginFails(env, at.getTime()).catch(() => {}));
    return p;
  },
};
