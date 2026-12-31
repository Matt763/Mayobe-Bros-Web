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
import { siteSyncRoute } from './site-sync.js';
import { authorPagesRoute, authorLinkRoute } from './author-link.js';
import { getSettingsRoute, putSettingsRoute } from './site-settings.js';
import { getPicturesRoute, putPicturesRoute } from './site-pictures.js';
import { listLibraryRoute, deleteLibraryRoute } from './library.js';
import { listPagesRoute, getPageRoute, putPageRoute } from './pages.js';
import { totpStartRoute, totpConfirmRoute, profileRoute, photoPutRoute, photoGetRoute, recoveryAckRoute, recoveryRegenerateRoute, myRecoveryRoute } from './profile.js';
import {
  siteRoute, postsRoute, postRoute, createDraftRoute, getDraftRoute, saveDraftRoute, versionsRoute, restoreRoute,
  mediaPutRoute, mediaGetRoute, mediaDeleteRoute,
} from './drafts.js';
import { publishRoute, unpublishRoute, deleteRoute } from './publish.js';
import { statusRoute } from './status.js';
import { appShareRoute, appShareStartRoute, appShareStopRoute, appPageRoute, appDownloadRoute, appCssRoute, appFileRoute } from './app-share.js';
import { readinessRoute } from './readiness.js';
import {
  meStepUpRoute, myUsernameRoute, myEmailRoute, myEmailConfirmRoute, myAuthenticatorResetRoute, myAuthenticatorConfirmRoute, endOthersRoute,
  teamIdentityRoute, teamEmailConfirmRoute, teamAuthenticatorResetRoute, teamDeleteRoute, purgeAccount,
} from './account.js';
import { noticeKeyRoute, noticesRoute } from './notices.js';
import { withVault } from './vault.js';
import { sitesRoute, routeSite, guardFirstSite } from './sites.js';
import { WILDLIFE_ROUTES } from './wildlife.js';
import { WILDLIFE_SITE_ROUTES } from './wildlife-site.js';
import { WILDLIFE_MEDIA_ROUTES } from './wildlife-media.js';
import { reactionsRoute } from './wildlife-reactions.js';
import { liveRoute } from './wildlife-live.js';
import { iucnVerifyRoute } from './iucn.js';
import { aiRoute, aiTextRoute, aiImageRoute } from './ai.js';
import { feedRoute as commentsFeedRoute, listRoute as commentsListRoute, approveRoute as commentApproveRoute, spamRoute as commentSpamRoute, deleteRoute as commentDeleteRoute, replyRoute as commentReplyRoute } from './comments.js';
import { listRoute as subscribersListRoute, feedRoute as subscribersFeedRoute, addRoute as subscribersAddRoute, unsubscribeRoute as subscriberUnsubscribeRoute, removeRoute as subscriberRemoveRoute } from './subscribers.js';
import {
  connectionsRoute, stepUpRoute, putSecretRoute, testSecretRoute, deleteSecretRoute, restoreSecretRoute, putPlainRoute, deletePlainRoute,
} from './settings.js';
import { myDevicesRoute, removeMyDeviceRoute, teamDevicesRoute, removeTeamDeviceRoute } from './devices.js';
import {
  pageRoute as passkeyPageRoute, assetRoute as passkeyAssetRoute, optionsRoute as passkeyOptionsRoute, finishRoute as passkeyFinishRoute,
  availableRoute as passkeyAvailableRoute, loginBeginRoute as passkeyLoginBeginRoute, loginPollRoute as passkeyLoginPollRoute,
  deviceOtpRoute as passkeyDeviceOtpRoute, stepUpRoute as passkeyStepUpRoute, listRoute as passkeyListRoute,
  registerBeginRoute as passkeyRegisterBeginRoute, registerPollRoute as passkeyRegisterPollRoute, renameRoute as passkeyRenameRoute,
  removeRoute as passkeyRemoveRoute, teamListRoute as passkeyTeamListRoute, teamRemoveRoute as passkeyTeamRemoveRoute, purgePairings,
} from './passkey-routes.js';
import { runCron, JOBS } from './stats/cron.js';
import { NECTA_ROUTES } from './necta.js';
import { withRollupJobs } from './stats/rollup.js';
import { withGscJobs } from './stats/gsc.js';
import { withCwaJobs } from './stats/cwa.js';
import { withCwaDimsJobs } from './stats/cwa-dims.js';
import * as statsRoutes from './stats/routes.js';

export const JSON_LIMIT = 64 * 1024; // the most a JSON request body may hold

// The stats routes read the keys and settings the owner changed in Settings > Connections (src/vault.js) as well as the Worker's
// own: the handler gets an env with each managed name resolved (the same env when the vault holds nothing). They are wrapped here,
// under their own names, so the route table below stays one plain handler name per line (the app's test reads it that way).
const vaulted = (handler) => async (request, m, env, ctx) => handler(request, m, await withVault(env), ctx);
const overviewRoute = vaulted(statsRoutes.overviewRoute);
const realtimeRoute = vaulted(statsRoutes.realtimeRoute);
const statsPostsRoute = vaulted(statsRoutes.postsRoute);
const statsPostRoute = vaulted(statsRoutes.postRoute);
const dimRoute = vaulted(statsRoutes.dimRoute);
const eventsRoute = vaulted(statsRoutes.eventsRoute);
const searchTermsRoute = vaulted(statsRoutes.searchTermsRoute);
const notFoundRoute = vaulted(statsRoutes.notFoundRoute);
const qualityRoute = vaulted(statsRoutes.qualityRoute);
const searchRoute = vaulted(statsRoutes.searchRoute);
const indexingRoute = vaulted(statsRoutes.indexingRoute);
const speedRoute = vaulted(statsRoutes.speedRoute);
const cloudflareDimsRoute = vaulted(statsRoutes.cloudflareDimsRoute);

// What readers left on a website, the same for every kind of website: each request goes to that website's own readers'
// Worker (src/upstream.js), never to another website's.
const READER_ROUTES = [
  // Comments from the website (owner and admin, enforced in comments.js): a proxy of the engage Worker's admin routes.
  ['GET', /^\/v1\/comments\/feed$/, commentsFeedRoute],
  ['GET', /^\/v1\/comments$/, commentsListRoute],
  ['POST', /^\/v1\/comments\/([0-9]{1,15})\/approve$/, commentApproveRoute],
  ['POST', /^\/v1\/comments\/([0-9]{1,15})\/spam$/, commentSpamRoute],
  ['POST', /^\/v1\/comments\/([0-9]{1,15})\/delete$/, commentDeleteRoute],
  ['POST', /^\/v1\/comments\/([0-9]{1,15})\/reply$/, commentReplyRoute],
  // The newsletter's subscribers (the owner only, enforced in subscribers.js).
  ['GET', /^\/v1\/subscribers\/feed$/, subscribersFeedRoute],
  ['GET', /^\/v1\/subscribers$/, subscribersListRoute],
  ['POST', /^\/v1\/subscribers\/add$/, subscribersAddRoute],
  ['POST', /^\/v1\/subscribers\/([0-9]{1,15})\/unsubscribe$/, subscriberUnsubscribeRoute],
  ['POST', /^\/v1\/subscribers\/([0-9]{1,15})\/remove$/, subscriberRemoveRoute],
];

// The AI tools of the editor, the same for every kind of website (src/ai.js): what is ready, a writer's stream handed on
// untouched, a picture. Who may use them is the setting AI_ACCESS, enforced in ai.js.
const AI_ROUTES = [
  ['GET', /^\/v1\/ai$/, aiRoute],
  ['POST', /^\/v1\/ai\/text$/, aiTextRoute],
  ['POST', /^\/v1\/ai\/image$/, aiImageRoute],
];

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
  ['POST', /^\/v1\/me\/sessions\/end-others$/, endOthersRoute],
  ['POST', /^\/v1\/me\/step-up$/, meStepUpRoute],
  // The Android app's notices while it is locked: a key that opens these questions only (src/notices.js).
  ['POST', /^\/v1\/me\/notice-key$/, noticeKeyRoute],
  ['GET', /^\/v1\/notices\/(me|comments|subscribers|necta)$/, noticesRoute],
  ['PUT', /^\/v1\/me\/username$/, myUsernameRoute],
  ['POST', /^\/v1\/me\/email$/, myEmailRoute],
  ['POST', /^\/v1\/me\/email\/confirm$/, myEmailConfirmRoute],
  ['POST', /^\/v1\/me\/authenticator\/reset$/, myAuthenticatorResetRoute],
  ['POST', /^\/v1\/me\/authenticator\/confirm$/, myAuthenticatorConfirmRoute],
  // Passkeys (Part P): off (404 passkeys_off) until PASSKEY_RP_ID and PASSKEY_ORIGIN are set; src/passkey-routes.js.
  ['GET', /^\/v1\/auth\/passkey\/available$/, passkeyAvailableRoute],
  ['POST', /^\/v1\/auth\/passkey\/begin$/, passkeyLoginBeginRoute],
  ['POST', /^\/v1\/auth\/passkey\/poll$/, passkeyLoginPollRoute],
  ['POST', /^\/v1\/auth\/passkey\/device-otp$/, passkeyDeviceOtpRoute],
  ['POST', /^\/v1\/me\/passkeys\/step-up$/, passkeyStepUpRoute],
  ['POST', /^\/v1\/me\/passkeys\/begin$/, passkeyRegisterBeginRoute],
  ['GET', /^\/v1\/me\/passkeys\/poll$/, passkeyRegisterPollRoute],
  ['GET', /^\/v1\/me\/passkeys$/, passkeyListRoute],
  ['PATCH', /^\/v1\/me\/passkeys\/([0-9]{1,12})$/, passkeyRenameRoute],
  ['DELETE', /^\/v1\/me\/passkeys\/([0-9]{1,12})$/, passkeyRemoveRoute],
  // The page a browser shows for the ceremony (on the PASSKEY_ORIGIN address): static HTML, one script, one style.
  ['GET', /^\/passkey\/(r|l)$/, passkeyPageRoute],
  ['GET', /^\/passkey\/page\.(js|css)$/, passkeyAssetRoute],
  ['POST', /^\/passkey\/options$/, passkeyOptionsRoute],
  ['POST', /^\/passkey\/finish$/, passkeyFinishRoute],
  ['GET', /^\/v1\/me\/devices$/, myDevicesRoute],
  ['DELETE', /^\/v1\/me\/devices\/([0-9]{1,12})$/, removeMyDeviceRoute],
  ['POST', /^\/v1\/me\/password$/, passwordRoute],
  ['POST', /^\/v1\/me\/recovery$/, myRecoveryRoute],
  ['POST', /^\/v1\/me\/totp\/start$/, totpStartRoute],
  ['POST', /^\/v1\/me\/totp\/confirm$/, totpConfirmRoute],
  ['PUT', /^\/v1\/me\/profile$/, profileRoute],
  ['PUT', /^\/v1\/me\/photo$/, photoPutRoute],
  ['GET', /^\/v1\/me\/photo$/, photoGetRoute],
  ['POST', /^\/v1\/me\/site$/, siteSyncRoute],
  ['GET', /^\/v1\/me\/authors$/, authorPagesRoute],
  ['PUT', /^\/v1\/me\/author-page$/, authorLinkRoute],
  ['GET', /^\/v1\/site\/settings$/, getSettingsRoute],
  ['PUT', /^\/v1\/site\/settings\/([a-z]{1,20})$/, putSettingsRoute],
  ['GET', /^\/v1\/site\/pictures$/, getPicturesRoute],
  ['PUT', /^\/v1\/site\/pictures$/, putPicturesRoute],
  // The pictures library of the first website (src/library.js): the list, and the removal of an article picture nothing uses.
  ['GET', /^\/v1\/library$/, listLibraryRoute],
  ['DELETE', /^\/v1\/library\/(.{1,200})$/, deleteLibraryRoute],
  ['GET', /^\/v1\/pages$/, listPagesRoute],
  ['GET', /^\/v1\/pages\/([a-z0-9-]{1,80})$/, getPageRoute],
  ['PUT', /^\/v1\/pages\/([a-z0-9-]{1,80})$/, putPageRoute],
  ['GET', /^\/v1\/team$/, teamListRoute],
  ['POST', /^\/v1\/team\/invite$/, inviteRoute],
  ['PATCH', /^\/v1\/team\/([0-9]{1,12})$/, patchRoute],
  ['PATCH', /^\/v1\/team\/([0-9]{1,12})\/identity$/, teamIdentityRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/email\/confirm$/, teamEmailConfirmRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/authenticator\/reset$/, teamAuthenticatorResetRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})$/, teamDeleteRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/reset$/, resetRoute],
  ['POST', /^\/v1\/team\/([0-9]{1,12})\/unlock$/, unlockMemberRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamSessionsRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/sessions$/, teamEndSessionsRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/devices$/, teamDevicesRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/devices\/([0-9]{1,12})$/, removeTeamDeviceRoute],
  ['GET', /^\/v1\/team\/([0-9]{1,12})\/passkeys$/, passkeyTeamListRoute],
  ['DELETE', /^\/v1\/team\/([0-9]{1,12})\/passkeys\/([0-9]{1,12})$/, passkeyTeamRemoveRoute],
  ['GET', /^\/v1\/audit$/, auditRoute],
  // Share app (owner and admin, src/app-share.js): the download page is opened for 24 hours and closed here.
  ['GET', /^\/v1\/app-share$/, appShareRoute],
  ['POST', /^\/v1\/app-share$/, appShareStartRoute],
  ['DELETE', /^\/v1\/app-share$/, appShareStopRoute],
  // The download page itself, for a browser (no sign-in): the private link, its style and pictures, and the buttons.
  ['GET', /^\/get-app\/page\.css$/, appCssRoute],
  ['GET', /^\/get-app\/f\/([a-z0-9.-]{1,60})$/, appFileRoute],
  ['POST', /^\/get-app\/([a-z0-9]{10})\/(windows|linux|appimage)$/, appDownloadRoute],
  ['GET', /^\/get-app(?:\/([^/]{0,64}))?\/?$/, appPageRoute],
  // Several websites behind one sign-in (src/sites.js): the list, and every content route below also as /v1/sites/:site/...
  ['GET', /^\/v1\/sites$/, sitesRoute],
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
  ...READER_ROUTES,
  ...AI_ROUTES,
  // NECTA Results (the owner only, src/necta.js); this website only: the other one has no such routes.
  ...NECTA_ROUTES,
  // Settings > Connections (owner only, enforced in settings.js): the key vault.
  ['GET', /^\/v1\/settings\/connections$/, connectionsRoute],
  ['POST', /^\/v1\/settings\/step-up$/, stepUpRoute],
  ['PUT', /^\/v1\/settings\/secrets\/([A-Za-z0-9_]{1,64})$/, putSecretRoute],
  ['POST', /^\/v1\/settings\/secrets\/([A-Za-z0-9_]{1,64})\/test$/, testSecretRoute],
  ['DELETE', /^\/v1\/settings\/secrets\/([A-Za-z0-9_]{1,64})$/, deleteSecretRoute],
  ['POST', /^\/v1\/settings\/secrets\/([A-Za-z0-9_]{1,64})\/restore$/, restoreSecretRoute],
  ['PUT', /^\/v1\/settings\/plain\/([A-Za-z0-9_]{1,64})$/, putPlainRoute],
  ['DELETE', /^\/v1\/settings\/plain\/([A-Za-z0-9_]{1,64})$/, deletePlainRoute],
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
  ['GET', /^\/v1\/stats\/cloudflare\/dims$/, cloudflareDimsRoute],
];

// What only the second kind of website has beside its posts: its settings (a few keys of three files of its repository), the
// pictures library of /media/inline, the readers' reactions and the Red List check of the editor.
const WILDLIFE_MORE = [
  ...WILDLIFE_SITE_ROUTES,
  ...WILDLIFE_MEDIA_ROUTES,
  ['GET', /^\/v1\/audience\/reactions$/, reactionsRoute],
  ['GET', /^\/v1\/audience\/live$/, liveRoute],
  ['POST', /^\/v1\/iucn\/verify$/, iucnVerifyRoute],
];

const SITE_TABLES = { mayobe: ROUTES, wildlife: [...WILDLIFE_ROUTES, ...WILDLIFE_MORE, ...READER_ROUTES, ...AI_ROUTES] };

export default {
  async fetch(request, env, ctx) {
    try {
      return (await routeSite(SITE_TABLES, request, env, ctx)) ?? (await guardFirstSite(request, env)) ?? (await route(ROUTES, request, env, ctx));
    } catch {
      return error(500, 'server_error');
    }
  },
  // The 15-minute cron (wrangler.jsonc triggers): stats jobs (src/stats/cron.js). The scheduled time, not the clock,
  // decides which days and jobs are due, so a late start does not shift them.
  scheduled(event, env, ctx) {
    const p = runCron(env, ctx, event?.scheduledTime ?? Date.now(), withCwaDimsJobs(withCwaJobs(withGscJobs(withRollupJobs(JOBS)))));
    ctx.waitUntil(p);
    // Housekeeping, once a day (the first run after 03:00 UTC): old sign-in lockout rows. One D1 statement, so it fits the
    // run's spare subrequests (the stats budget keeps SUBREQUEST_MAX 40 of the Free plan's 50); a failure changes nothing.
    const at = new Date(event?.scheduledTime ?? Date.now());
    if (at.getUTCHours() === 3 && at.getUTCMinutes() < 15) {
      ctx.waitUntil(purgeLoginFails(env, at.getTime()).catch(() => {}));
      ctx.waitUntil(purgeAccount(env, at.getTime()).catch(() => {})); // pending email changes that ran out, unused one-action proofs
      ctx.waitUntil(purgePairings(env, at.getTime()).catch(() => {})); // passkey pairings that ended more than a day ago
    }
    return p;
  },
};
