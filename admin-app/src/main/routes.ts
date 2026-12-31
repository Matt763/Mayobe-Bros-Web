// The closed table of CMS server routes (cms-worker/src/index.js). Nothing else can be called.
// `params` are the path's :names plus any query keys (a param that is not in the path goes into the query string);
// both params and body are checked with zod BEFORE any request. The server checks every value again.
// internal: only main may call it (it carries a password key or returns a token); the renderer's call() refuses it.
import { CAPS, BODY_MAX, FIELD_MAX, REQUEST_MAX } from '../shared/caps';
import { isReservedName } from '../shared/reserved';
import { VIDEO_MAX_BYTES } from '../shared/media';
import { VAULT_SECRETS, VAULT_PLAIN, VAULT_KEPT } from '../shared/vault';
import { AI_CAPS, AI_TONES, AI_REWRITE_MODES, AI_SHAPES, AI_USES } from '../shared/ai';
import { fitsLabel, type LabelText } from '../shared/nectaLabel';
import { ADS_VALUE } from './adsValue';
import { z } from 'zod';

const MEDIA_MAX = 250 * 1024; // the server's picture limit (drafts.js PICTURE_MAX)
/** One picture of the pictures library of a "wildlife" website (cms-worker/src/wildlife-media.js MEDIA_MAX). */
export const LIBRARY_MAX = 1_500_000;
/** The groups of settings a save may name: the first website's (settings-schema.js) and the "wildlife" kind's (wildlife-site.js). */
export const SITE_GROUPS = Object.freeze(['details', 'contact', 'home', 'construction', 'switches', 'ads', 'social', 'slides', 'videos', 'categories'] as const);
/** The settings that are one whole list (a "wildlife" website's videos, categories and slides; the first website's categories
 * with their labels and sections): longer than one field. */
const LIST_VALUES = new Set(['videos', 'categories', 'slides']);
/** The folders of the first website's pictures library (cms-worker/src/library.js LIBRARY_FOLDERS). */
export const ASSET_FOLDERS = Object.freeze(['posts', 'heroes', 'topics', 'authors'] as const);
const LIST_VALUE_MAX = 120_000; // the server reads at most 128 KiB of a settings save (wildlife-site.js BODY_MAX)
const VIDEO_MAX = VIDEO_MAX_BYTES; // the server's video limit (media-spec.js MEDIA_KINDS)
const PHOTO_MAX = 120 * 1024; // the server's photo limit (profile.js PHOTO_MAX)

const str = (max: number) => z.string().max(max);
// An id is a string, or a whole number (a user id may arrive as one). null, true, arrays and objects are refused: z.coerce
// turned them into "null", "true" and "abc" and let them through (Electron review M4).
const pid = (re: RegExp) => z.union([z.string(), z.number().int().nonnegative().safe().transform(String)]).pipe(z.string().regex(re));
// The site's slug shape (scripts/lib/validate.mjs SLUG_RE): also keeps '.', '..' and '/' out of every path.
const SLUG = z.string().max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).refine((v) => !isReservedName(v), 'reserved_name');

// Stats (cms-worker/src/stats/routes.js): the server's whitelists, copied (test/routes.test.ts reads the server files
// and fails when they differ). The renderer can send only these values; an unknown key is refused (strictObject).
export const STATS_RANGES = Object.freeze(['today', 'week', 'month', 'year', 'all'] as const);
export const STATS_SORTS = Object.freeze(['best', 'weakest', 'rising', 'falling', 'none'] as const);
/** rollup.js DIMS plus 'landing' and 'section' (routes.js STAT_DIMS). */
export const STATS_DIMS = Object.freeze([
  'channel', 'ref', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'region', 'city', 'screen', 'browser', 'os', 'landing', 'section',
] as const);
/** stats/routes.js SEARCH_BY: the two lists of the Google Search answer. */
export const STATS_SEARCH_BY = Object.freeze(['page', 'query'] as const);
/** stats/routes.js CF_DIMS: the lists of Cloudflare's saved visits (GET /v1/stats/cloudflare/dims). */
export const STATS_CF_DIMS = Object.freeze(['page', 'referrer', 'country', 'device', 'browser'] as const);
const range = z.enum(STATS_RANGES).optional();
const S = {
  range: z.strictObject({ range }),
  posts: z.strictObject({ range, sort: z.enum(STATS_SORTS).optional() }),
  post: z.strictObject({ slug: SLUG, range: z.enum([...STATS_RANGES, 'since-publish']).optional() }),
  dim: z.strictObject({ dim: z.enum(STATS_DIMS), range }),
  search: z.strictObject({ range, by: z.enum(STATS_SEARCH_BY).optional() }),
  cfDims: z.strictObject({ dim: z.enum(STATS_CF_DIMS), range }),
};

// Settings > Connections: the renderer can ask only about the managed names (shared/vault.ts, the server's closed lists). The root of
// trust (PEPPER, TOTP_KEY, the GitHub App values) is not in any schema on purpose, so a call about it is refused before anything is sent.
export { VAULT_SECRETS, VAULT_PLAIN, VAULT_KEPT };

const P = {
  none: z.strictObject({}),
  secret: z.strictObject({ secret: z.enum(VAULT_SECRETS) }),
  plain: z.strictObject({ plain: z.enum(VAULT_PLAIN) }),
  userId: z.strictObject({ userId: pid(/^[0-9]{1,12}$/) }),
  sessionId: z.strictObject({ sessionId: pid(/^[A-Za-z0-9_-]{1,64}$/) }),
  deviceId: z.strictObject({ deviceId: pid(/^[0-9]{1,12}$/) }),
  teamDevice: z.strictObject({ userId: pid(/^[0-9]{1,12}$/), deviceId: pid(/^[0-9]{1,12}$/) }),
  slug: z.strictObject({ slug: SLUG }),
  draftId: z.strictObject({ draftId: pid(/^[A-Za-z0-9_-]{1,64}$/) }),
  restore: z.strictObject({ draftId: pid(/^[A-Za-z0-9_-]{1,64}$/), n: pid(/^[0-9]{1,9}$/) }),
  media: z.strictObject({ draftId: pid(/^[A-Za-z0-9_-]{1,64}$/), name: z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:webp|webm|mp4)$/).refine((v) => !isReservedName(v), 'reserved_name') }),
  audit: z.strictObject({ before: pid(/^[1-9][0-9]{0,15}$/).optional(), limit: pid(/^[1-9][0-9]{0,2}$/).optional() }),
  status: z.strictObject({ oid: pid(/^[0-9a-f]{40}$/), slug: SLUG.optional() }),
  commentId: z.strictObject({ id: pid(/^[0-9]{1,15}$/) }),
  notices: z.strictObject({ kind: z.enum(['me', 'comments', 'subscribers', 'necta']), site: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), since: pid(/^[0-9]{1,15}$/).optional() }),
  commentFeed: z.strictObject({ since: pid(/^[0-9]{1,15}$/).optional() }),
  subscriberList: z.strictObject({ status: z.enum(['active', 'pending', 'unsubscribed']).optional(), cursor: pid(/^[0-9]{1,15}$/).optional(), limit: pid(/^(?:[1-9][0-9]?|100)$/).optional(), q: z.string().max(100).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u).optional() }),
  commentList: z.strictObject({ status: z.enum(['pending', 'needs_reply', 'all']).optional(), cursor: pid(/^[0-9]{1,15}$/).optional() }),
  pageSlug: z.strictObject({ slug: z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }),
  siteGroup: z.strictObject({ group: z.enum(SITE_GROUPS) }),
  // a picture of the library: a WebP is added; one of the site's older pictures (jpg, png, avif) can be removed too
  libraryPut: z.strictObject({ name: z.string().min(6).max(100).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\.webp$/) }),
  libraryName: z.strictObject({ name: z.string().min(5).max(100).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*\.(?:webp|jpg|jpeg|png|avif)$/) }),
  // the first website's pictures (cms-worker/src/library.js): one folder or all of them; and an article picture by its file name
  assetsList: z.strictObject({ folder: z.enum(ASSET_FOLDERS).optional() }),
  // NECTA Results: a run by its number, and one of its pictures (label: only of a run that adds one)
  nectaRun: z.strictObject({ id: pid(/^[1-9][0-9]{0,14}$/) }),
  nectaPicture: z.strictObject({ id: pid(/^[1-9][0-9]{0,14}$/), which: z.enum(['cover', 'share', 'label']) }),
  assetName: z.strictObject({ name: z.string().min(6).max(125).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/).refine((v) => !isReservedName(v), 'reserved_name') }),
};

/** An exam and its year as the server names it: "csee-2026". */
const nectaExam = z.strictObject({ exam: z.string().regex(/^[a-z]{2,8}-\d{4}$/) });
const labelText = (which: LabelText) => z.string().refine((v) => fitsLabel(which, v), 'not a text of a label');
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
// The second factor of a signed-in check: an authenticator OTP or a backup OTP (internal names, as the server's).
const codes = { totp: str(16).optional(), backup: str(32).optional() };
// The device (cms-worker challenge.js isDeviceId / isChallengeId) and the email OTP step of sign-in and accept.
const signInStep = {
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  deviceName: str(80).optional(),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{22}$/).optional(),
  emailOtp: str(16).optional(),
};
const email = str(254);
const reason = z.strictObject({ reason: str(2000).nullable().optional() }).optional();
// What visitors see at an unpublished post's address (cms-worker publish.js UNPUBLISH_MODES): a notice (updating, review) or nothing (removed).
const unpublish = z.strictObject({ reason: str(2000).nullable().optional(), mode: z.enum(['updating', 'review', 'removed']).optional(), note: str(140).nullable().optional() }).optional();
const role = z.enum(['admin', 'publisher']);
/** The websites the owner gives a person: every one, or a list of site ids (the server checks them against its own list). */
const memberSites = z.union([z.literal('all'), z.array(z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/)).min(1).max(20)]);
// Sizes (Electron review M3): the editor body is at most 1 MB, a front-matter value at most 20,000 characters, a whole
// request at most 1.2 MB, all checked in main before anything is sent.
export { BODY_MAX, FIELD_MAX, REQUEST_MAX };
const wholeRequest = (v: unknown) => {
  try {
    return JSON.stringify(v).length <= REQUEST_MAX;
  } catch {
    return false;
  }
};
const fieldValue = z.unknown().refine((v) => (typeof v === 'string' ? v.length <= FIELD_MAX : JSON.stringify(v ?? null).length <= FIELD_MAX), 'field too long');
const data = z.record(z.string().max(100), fieldValue);
// The values of one settings group: each at most a field's length, but for the three whole lists of a "wildlife" website.
const settingsValues = z.record(z.string().max(100), z.unknown()).superRefine((v, ctx) => {
  for (const [k, x] of Object.entries(v)) {
    // "ads" is only ever the ads manager's value, whatever the group named beside it
    if (k === 'ads' && !ADS_VALUE.safeParse(x).success) ctx.addIssue({ code: 'custom', message: 'not an ads setting', path: [k] });
    let n = Infinity;
    try {
      n = typeof x === 'string' ? x.length : JSON.stringify(x ?? null).length;
    } catch {
      /* not JSON: refused below */
    }
    if (n > (LIST_VALUES.has(k) ? LIST_VALUE_MAX : FIELD_MAX)) ctx.addIssue({ code: 'custom', message: 'field too long', path: [k] });
  }
});
const webp = (max: number) => z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= max, 'picture too big');
// A social link: https only, no user name, no port, and the service's own host (the same list the server and the profile form use).
const socialLink = (hosts: string[]) =>
  str(300).refine((v) => {
    if (v.trim() === '') return true;
    // no control, space or separator character anywhere in the raw text (a parser would quietly drop some of them)
    if (/[\u0000-\u0020\u007f-\u009f\u2028\u2029]/u.test(v)) return false;
    try {
      const u = new URL(v);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      return u.protocol === 'https:' && !u.username && !u.password && u.port === '' && hosts.includes(host);
    } catch {
      return false;
    }
  }, 'bad_link').nullable().optional();
const social = z.strictObject({
  facebook: socialLink(['facebook.com']),
  twitter: socialLink(['x.com', 'twitter.com']),
  instagram: socialLink(['instagram.com']),
  linkedin: socialLink(['linkedin.com']),
});

// The AI tools (cms-worker/src/ai-prompts.js TOOLS and IMAGE_FIELDS, copied: test/ai.test.ts reads that file). Every field is text
// the editor holds; a field the tool does not use is refused (strictObject). The server refuses a character that hides or
// reorders text and, in a one-line field, a line break or a tab: the same is refused here before anything is sent.
const AI_HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/;
const aiText = (max: number) => z.string().max(max).refine((v) => !AI_HIDDEN.test(v), 'hidden characters');
const aiLine = (max: number) => aiText(max).refine((v) => !/[\r\n\t]/.test(v), 'one line');
const aiTitle = aiLine(AI_CAPS.title).min(1);
const aiBody = aiText(AI_CAPS.body);
const aiTool = <T extends string, I extends z.ZodType>(tool: T, input: I) => z.strictObject({ tool: z.literal(tool), input, avoid: z.literal('claude').optional() });
const aiTotal = (v: { input: Record<string, unknown> }) => Object.values(v.input).reduce((n: number, x) => n + (typeof x === 'string' ? x.length : 0), 0) <= AI_CAPS.total;
/** What POST /v1/ai/text takes: one tool, its own fields, and `avoid: 'claude'` to ask the second writer. */
export const AI_TEXT_BODY = z.union([
  aiTool('draft', z.strictObject({ title: aiTitle, instruction: aiText(AI_CAPS.instruction).optional(), tone: z.enum(AI_TONES).optional(), category: aiLine(AI_CAPS.line).optional(), label: aiLine(AI_CAPS.line).optional() })),
  aiTool('outline', z.strictObject({ title: aiTitle })),
  aiTool('intro', z.strictObject({ title: aiTitle, body: aiBody.optional() })),
  aiTool('conclusion', z.strictObject({ title: aiTitle, body: aiBody.optional() })),
  aiTool('faq', z.strictObject({ title: aiTitle, body: aiBody.optional() })),
  aiTool('continue', z.strictObject({ title: aiTitle, body: aiBody.min(1) })),
  aiTool('expand', z.strictObject({ text: aiText(AI_CAPS.text).min(1) })),
  aiTool('rewrite', z.strictObject({ text: aiText(AI_CAPS.text).min(1), mode: z.enum(AI_REWRITE_MODES) })),
  aiTool('headlines', z.strictObject({ topic: aiTitle, category: aiLine(AI_CAPS.line).optional() })),
  aiTool('seo', z.strictObject({ title: aiTitle, body: aiBody.min(1) })),
  aiTool('proofread', z.strictObject({ text: aiText(AI_CAPS.proofread).min(1) })),
  aiTool('social', z.strictObject({ title: aiTitle, body: aiBody.min(1) })),
]).refine(aiTotal, 'too long together');
/** What POST /v1/ai/image takes. `heading` goes with a section picture of the first website, `category` with a "wildlife" website. */
export const AI_IMAGE_BODY = z.strictObject({
  subject: aiLine(AI_CAPS.subject).min(1), shape: z.enum(AI_SHAPES), use: z.enum(AI_USES), heading: aiLine(AI_CAPS.heading).optional(), category: aiLine(AI_CAPS.category).optional(),
});

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RouteDef {
  method: Method;
  path: string;
  /** Sends the session token; a 401 signed_out / session_expired then signs the app out. */
  auth: boolean;
  params: z.ZodType;
  body?: z.ZodType;
  /** Main only: carries a password key or answers a token. */
  internal?: boolean;
  /** The body is raw bytes of this type (not JSON). */
  raw?: 'image/webp' | 'by-name';
  /** The answer is raw bytes (a picture). */
  bytes?: boolean;
  /** The renderer sends `password`; main swaps it for the derived `key`. */
  passwordKey?: boolean;
  /** An AI answer: the body is a provider's own, read by main's job runner (ai.ts) through api.stream(), never by call(). Always internal. */
  stream?: 'text' | 'image';
}

const r = (method: Method, path: string, params: z.ZodType, extra: Partial<RouteDef> = {}): RouteDef =>
  Object.freeze({ method, path, auth: true, params, ...extra });

export { MEDIA_MAX };
export const ROUTES = Object.freeze({
  // sign-in (main only)
  'auth.salt': r('POST', '/v1/auth/salt', P.none, { auth: false, internal: true, body: z.strictObject({ identifier: email }) }),
  'auth.login': r('POST', '/v1/auth/login', P.none, {
    auth: false, internal: true, body: z.strictObject({ identifier: email, key, ...codes, ...signInStep }),
  }),
  'auth.unlock': r('POST', '/v1/auth/unlock', P.none, { internal: true, body: z.strictObject({ key }) }),
  'auth.logout': r('POST', '/v1/auth/logout', P.none),
  'setup.accept': r('POST', '/v1/setup/accept', P.none, {
    auth: false, internal: true, body: z.strictObject({ identifier: email, code: str(64), key, ...signInStep }),
  }),
  // "Create your new password": a temporary password (first run, or the CEO's reset) and the NEW password's key
  'temp.accept': r('POST', '/v1/temp-password/accept', P.none, {
    auth: false, internal: true, body: z.strictObject({ identifier: email, tempPassword: str(64), key }),
  }),
  'setup.recoveryAck': r('POST', '/v1/setup/recovery-ack', P.none),
  'setup.recoveryRegenerate': r('POST', '/v1/setup/recovery-regenerate', P.none),
  // the websites this sign-in may work on (main asks; the chosen one is added to content addresses in main, sitePaths.ts)
  'sites.list': r('GET', '/v1/sites', P.none, { internal: true }),
  // me
  'me.get': r('GET', '/v1/me', P.none),
  // The Android app only: a key for its notices while it is locked, and what that key may ask (cms-worker/src/notices.js).
  // `notices.get` is sent with the key, never with the session's token.
  'notices.key': r('POST', '/v1/me/notice-key', P.none, { internal: true }),
  'notices.get': r('GET', '/v1/notices/:kind', P.notices, { internal: true }),
  'me.sessions': r('GET', '/v1/me/sessions', P.none),
  'me.endSession': r('DELETE', '/v1/me/sessions/:sessionId', P.sessionId),
  'me.devices': r('GET', '/v1/me/devices', P.none),
  'me.removeDevice': r('DELETE', '/v1/me/devices/:deviceId', P.deviceId),
  // new backup OTPs from Account: the password (made a key in main) and a current authenticator OTP, never a backup OTP
  'me.recovery': r('POST', '/v1/me/recovery', P.none, {
    passwordKey: true, body: z.strictObject({ password: str(1024), totp: str(16) }),
  }),
  'me.password': r('POST', '/v1/me/password', P.none, { internal: true, body: z.strictObject({ key, newKey: key, ...codes }) }),
  'me.totpStart': r('POST', '/v1/me/totp/start', P.none, {
    passwordKey: true, body: z.strictObject({ password: str(1024).optional(), ...codes }).optional(),
  }),
  'me.totpConfirm': r('POST', '/v1/me/totp/confirm', P.none, { body: z.strictObject({ code: str(16) }) }),
  'me.profile': r('PUT', '/v1/me/profile', P.none, {
    body: z.strictObject({
      name: str(200).nullable().optional(),
      slug: str(200).nullable().optional(),
      roleLine: str(400).nullable().optional(),
      bio: str(4000).nullable().optional(),
      photoAlt: str(400).nullable().optional(),
      social: social.nullable().optional(),
    }),
  }),
  // account management (cms-worker/src/account.js): a fresh authenticator OTP first (me.stepUp, good 5 minutes), then the change.
  // The password is made a key in main. The email OTP of a new address goes to the NEW address only.
  // without a purpose the OTP opens the shared 5-minute window; with one it gives a single-use proof for that action (2 minutes)
  'me.stepUp': r('POST', '/v1/me/step-up', P.none, { body: z.strictObject({ otp: str(CAPS.otp), purpose: z.enum(['email', 'authreset', 'delete']).optional() }) }),
  'me.username': r('PUT', '/v1/me/username', P.none, { passwordKey: true, body: z.strictObject({ username: str(CAPS.username), password: str(1024) }) }),
  'me.email': r('POST', '/v1/me/email', P.none, { passwordKey: true, body: z.strictObject({ newEmail: email, password: str(1024) }) }),
  'me.emailConfirm': r('POST', '/v1/me/email/confirm', P.none, { body: z.strictObject({ otp: str(16) }) }),
  'me.authenticatorReset': r('POST', '/v1/me/authenticator/reset', P.none, { passwordKey: true, body: z.strictObject({ password: str(1024), ...codes }) }),
  'me.authenticatorConfirm': r('POST', '/v1/me/authenticator/confirm', P.none, { body: z.strictObject({ code: str(16) }) }),
  'me.endOthers': r('POST', '/v1/me/sessions/end-others', P.none),
  'me.photoPut': r('PUT', '/v1/me/photo', P.none, { raw: 'image/webp', body: webp(PHOTO_MAX) }),
  'me.photoGet': r('GET', '/v1/me/photo', P.none, { bytes: true }),
  // sends the author entry and picture to the website (cms-worker/src/site-sync.js): { state: published | unchanged | waits }
  'me.site': r('POST', '/v1/me/site', P.none),
  // the owner's choice of the author page that is theirs on the website (cms-worker/src/author-link.js)
  'me.authors': r('GET', '/v1/me/authors', P.none),
  'me.authorPage': r('PUT', '/v1/me/author-page', P.none, { body: z.strictObject({ authorSlug: str(200) }) }),
  // Website settings (Phase B): the allowed parts of site.config.json, one group per save, one commit
  'site.get': r('GET', '/v1/site/settings', P.none),
  'site.put': r('PUT', '/v1/site/settings/:group', P.siteGroup, { body: z.strictObject({ rev: str(64), values: settingsValues }) }),
  // Hero, page and category pictures (Phase D): the slots, and ONE commit holding the new WebP (base64, at most 400,000 characters
  // = about 250 KB of picture) and the one changed picture path
  'site.pictures': r('GET', '/v1/site/pictures', P.none),
  'site.pictureSave': r('PUT', '/v1/site/pictures', P.none, {
    body: z.strictObject({ slot: z.string().max(200).regex(/^(?:hero|cat):[A-Za-z0-9/_.-]+$/), rev: str(64), bytes: z.string().max(400_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  }),
  // The texts of the site's pages (Phase E; owner and admin, a legal page owner only: the server decides). One commit with the body, and
  // up to two page pictures (base64, at most 400,000 characters each) that the text uses. The reason (legal pages: 10+ characters) is a sentence.
  'pages.list': r('GET', '/v1/pages', P.none),
  'pages.get': r('GET', '/v1/pages/:slug', P.pageSlug),
  'pages.put': r('PUT', '/v1/pages/:slug', P.pageSlug, {
    body: z.strictObject({
      body: z.string().min(1).max(210_000),
      rev: str(64),
      reason: z.string().max(600).optional(),
      pictures: z.array(z.strictObject({ name: z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/), bytes: z.string().max(400_000).regex(/^[A-Za-z0-9+/]+={0,2}$/) })).max(2).optional(),
    }),
  }),
  // Comments from the website (Phase C; owner and admin, the server refuses a publisher): a proxy of the engage Worker, so no token is here.
  // The notifier in main (commentWatch.ts) asks comments.feed itself; the screen asks the list and acts. The reply is 2 to 1,500 characters.
  'comments.feed': r('GET', '/v1/comments/feed', P.commentFeed),
  'comments.list': r('GET', '/v1/comments', P.commentList),
  'comments.approve': r('POST', '/v1/comments/:id/approve', P.commentId, { body: z.strictObject({ slug: SLUG.optional() }).optional() }),
  'comments.spam': r('POST', '/v1/comments/:id/spam', P.commentId, { body: z.strictObject({ slug: SLUG.optional() }).optional() }),
  'comments.delete': r('POST', '/v1/comments/:id/delete', P.commentId, { body: z.strictObject({ slug: SLUG.optional() }).optional() }),
  'comments.reply': r('POST', '/v1/comments/:id/reply', P.commentId, { body: z.strictObject({ body: str(6000) }) }),
  // The newsletter's subscribers (the owner only; the server refuses everyone else). The notifier in main (subscriberWatch.ts)
  // asks subscribers.feed itself. An add takes 1 to 50 addresses; with the "you are subscribed" message at most 5.
  'subscribers.feed': r('GET', '/v1/subscribers/feed', P.commentFeed),
  'subscribers.list': r('GET', '/v1/subscribers', P.subscriberList),
  'subscribers.add': r('POST', '/v1/subscribers/add', P.none, {
    body: z.strictObject({ emails: z.array(z.string().min(1).max(254)).min(1).max(50), welcome: z.boolean(), source: z.enum(['manual', 'import']), again: z.boolean().optional() })
      .refine((b) => !b.welcome || b.emails.length <= 5, 'too many for the message'),
  }),
  'subscribers.unsubscribe': r('POST', '/v1/subscribers/:id/unsubscribe', P.commentId),
  'subscribers.remove': r('POST', '/v1/subscribers/:id/remove', P.commentId),
  // NECTA Results (the owner only, and only the first website; the server refuses everyone else). The app shows and asks: it never
  // talks to NECTA. Every answer is the whole state but for preview, report and picture. docs: the plan's contract, 2026-12-25.
  'necta.get': r('GET', '/v1/necta', P.none),
  'necta.check': r('POST', '/v1/necta/check', P.none),
  'necta.auto': r('POST', '/v1/necta/auto', P.none, { body: z.strictObject({ on: z.boolean() }) }),
  'necta.ignore': r('POST', '/v1/necta/ignore', P.none, { body: nectaExam }),
  'necta.restore': r('POST', '/v1/necta/restore', P.none, { body: nectaExam }),
  // the label of an exam the website does not know, and with it the work on its post
  'necta.addLabel': r('POST', '/v1/necta/labels', P.none, { body: nectaExam.extend({ name: labelText('name'), about: labelText('about') }) }),
  'necta.start': r('POST', '/v1/necta/runs', P.none, { body: nectaExam }),
  'necta.pause': r('POST', '/v1/necta/runs/:id/pause', P.nectaRun),
  'necta.resume': r('POST', '/v1/necta/runs/:id/resume', P.nectaRun),
  'necta.cancel': r('POST', '/v1/necta/runs/:id/cancel', P.nectaRun),
  // "The number is right, go on": for exactly the number of schools that was on the screen
  'necta.accept': r('POST', '/v1/necta/runs/:id/accept', P.nectaRun, { body: z.strictObject({ total: z.number().int().min(1).max(1_000_000) }) }),
  'necta.cover': r('POST', '/v1/necta/runs/:id/cover', P.nectaRun),
  'necta.preview': r('POST', '/v1/necta/runs/:id/preview', P.nectaRun),
  'necta.report': r('GET', '/v1/necta/runs/:id/report', P.nectaRun),
  'necta.picture': r('GET', '/v1/necta/runs/:id/picture/:which', P.nectaPicture),
  // hash: exactly the result that was previewed (a sha256 the preparation wrote); anything else is refused as changed
  'necta.publish': r('POST', '/v1/necta/runs/:id/publish', P.nectaRun, { body: z.strictObject({ hash: z.string().regex(/^[0-9a-f]{64}$/) }) }),
  'necta.takeOff': r('POST', '/v1/necta/runs/:id/take-off', P.nectaRun),
  // team (owner)
  // Share app (owner and admin): the app's download page, open for 24 hours; it belongs to the app, not to one website
  'share.get': r('GET', '/v1/app-share', P.none),
  'share.start': r('POST', '/v1/app-share', P.none),
  'share.stop': r('DELETE', '/v1/app-share', P.none),
  'team.list': r('GET', '/v1/team', P.none),
  'team.invite': r('POST', '/v1/team/invite', P.none, { body: z.strictObject({ email, name: str(200), role, username: str(CAPS.username).optional(), sites: memberSites.optional() }) }),
  'team.patch': r('PATCH', '/v1/team/:userId', P.userId, { body: z.strictObject({ role: role.optional(), active: z.boolean().optional(), sites: memberSites.optional() }) }),
  'team.reset': r('POST', '/v1/team/:userId/reset', P.userId),
  // the owner over a member (step-up first): details, the member's authenticator, and a permanent delete (deactivated, nothing published)
  'team.identity': r('PATCH', '/v1/team/:userId/identity', P.userId, {
    body: z.strictObject({ name: str(200).optional(), username: str(CAPS.username).optional(), email: email.optional() }).refine((v) => Object.keys(v).length > 0, 'empty'),
  }),
  // the owner types the one-time password the member read from their NEW address; only then does the email change
  'team.emailConfirm': r('POST', '/v1/team/:userId/email/confirm', P.userId, { body: z.strictObject({ otp: str(16) }) }),
  'team.authenticatorReset': r('POST', '/v1/team/:userId/authenticator/reset', P.userId),
  'team.delete': r('DELETE', '/v1/team/:userId', P.userId),
  // clears a member's account lock (wrong tries by others, or 100 wrong OTPs in a row)
  'team.unlock': r('POST', '/v1/team/:userId/unlock', P.userId),
  'team.sessions': r('GET', '/v1/team/:userId/sessions', P.userId),
  'team.endSessions': r('DELETE', '/v1/team/:userId/sessions', P.userId),
  'team.devices': r('GET', '/v1/team/:userId/devices', P.userId),
  'team.removeDevice': r('DELETE', '/v1/team/:userId/devices/:deviceId', P.teamDevice),
  // passkeys (cms-worker/src/passkey-routes.js): sign-in starts here and the browser page does the ceremony; the app only polls
  'passkey.available': r('GET', '/v1/auth/passkey/available', P.none, { auth: false, internal: true }),
  'passkey.loginBegin': r('POST', '/v1/auth/passkey/begin', P.none, { auth: false, internal: true, body: z.strictObject({ deviceId: signInStep.deviceId, deviceName: str(80).optional() }) }),
  'passkey.loginPoll': r('POST', '/v1/auth/passkey/poll', P.none, { auth: false, internal: true, body: z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{22}$/), poll: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }) }),
  'passkey.deviceOtp': r('POST', '/v1/auth/passkey/device-otp', P.none, { auth: false, internal: true, body: z.strictObject({ challenge: z.string().regex(/^[A-Za-z0-9_-]{22}$/), deviceId: signInStep.deviceId, deviceName: str(80).optional(), emailOtp: str(16).optional() }) }),
  'passkey.stepUp': r('POST', '/v1/me/passkeys/step-up', P.none, { body: z.strictObject({ otp: str(CAPS.otp) }) }),
  'passkey.list': r('GET', '/v1/me/passkeys', P.none),
  'passkey.begin': r('POST', '/v1/me/passkeys/begin', P.none, { passwordKey: true, body: z.strictObject({ password: str(1024), name: str(80) }) }),
  'passkey.poll': r('GET', '/v1/me/passkeys/poll', P.none), // the id and poll secret of the pairing are kept in main (api.ts `add`)
  'passkey.rename': r('PATCH', '/v1/me/passkeys/:passkeyId', z.strictObject({ passkeyId: pid(/^[0-9]{1,12}$/) }), { body: z.strictObject({ name: str(80) }) }),
  'passkey.remove': r('DELETE', '/v1/me/passkeys/:passkeyId', z.strictObject({ passkeyId: pid(/^[0-9]{1,12}$/) })),
  'team.passkeys': r('GET', '/v1/team/:userId/passkeys', P.userId),
  'team.removePasskey': r('DELETE', '/v1/team/:userId/passkeys/:passkeyId', z.strictObject({ userId: pid(/^[0-9]{1,12}$/), passkeyId: pid(/^[0-9]{1,12}$/) })),
  audit: r('GET', '/v1/audit', P.audit),
  // Settings > Connections (owner only; the server refuses everyone else). No answer ever holds a key: the app sees the name, "set",
  // where it comes from, the last 4 characters of a token, who changed it and when. A change needs a fresh authenticator OTP
  // (settings.stepUp, good for 5 minutes) and is tested before it is saved.
  'settings.get': r('GET', '/v1/settings/connections', P.none),
  'settings.stepUp': r('POST', '/v1/settings/step-up', P.none, { body: z.strictObject({ otp: str(CAPS.otp) }) }),
  'settings.put': r('PUT', '/v1/settings/secrets/:secret', P.secret, {
    body: z.strictObject({ value: str(CAPS.secretValue), test: z.enum(['run', 'skip_after_fail']).optional() }),
  }),
  'settings.test': r('POST', '/v1/settings/secrets/:secret/test', P.secret, { body: z.strictObject({ value: str(CAPS.secretValue).optional() }).optional() }),
  'settings.delete': r('DELETE', '/v1/settings/secrets/:secret', P.secret),
  'settings.restore': r('POST', '/v1/settings/secrets/:secret/restore', P.secret),
  // a plain setting: the name is one of the closed list (the four AI settings are in it: the two models, the picture model and who
  // may use the tools); the value is capped here and checked per name by the screen (shared/vault.ts plainValueOk) and by the server
  'settings.putPlain': r('PUT', '/v1/settings/plain/:plain', P.plain, { body: z.strictObject({ value: str(CAPS.plainValue).min(1) }) }),
  'settings.deletePlain': r('DELETE', '/v1/settings/plain/:plain', P.plain),
  // site, posts, drafts
  site: r('GET', '/v1/site', P.none),
  'posts.list': r('GET', '/v1/posts', P.none),
  'posts.get': r('GET', '/v1/posts/:slug', P.slug),
  'posts.delete': r('DELETE', '/v1/posts/:slug', P.slug, { body: reason }),
  'posts.unpublish': r('POST', '/v1/posts/:slug/unpublish', P.slug, { body: unpublish }),
  'drafts.create': r('POST', '/v1/drafts', P.none, {
    body: z.union([
      z.strictObject({ fromLive: str(200) }),
      // clientKey: a new post's request key (the server answers the same draft when a create is sent again)
      z.strictObject({ slug: str(200).optional(), data: data.optional(), body: str(BODY_MAX).optional(), clientKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).optional() }).refine(wholeRequest, 'request too big'),
    ]),
  }),
  'drafts.get': r('GET', '/v1/drafts/:draftId', P.draftId),
  'drafts.save': r('PUT', '/v1/drafts/:draftId', P.draftId, {
    body: z.strictObject({ data, body: str(BODY_MAX), rev: z.number().int().min(1), slug: str(200).optional() }).refine(wholeRequest, 'request too big'),
  }),
  'drafts.versions': r('GET', '/v1/drafts/:draftId/versions', P.draftId),
  'drafts.restore': r('POST', '/v1/drafts/:draftId/restore/:n', P.restore),
  // a draft's file: a picture (.webp, at most 250 KB) or a converted video (.webm or .mp4, at most 8,000,000 bytes). The type is the
  // name's extension (api.ts), the size limit of a picture is checked there too.
  'media.put': r('PUT', '/v1/drafts/:draftId/media/:name', P.media, { raw: 'by-name', body: webp(VIDEO_MAX) }),
  'media.get': r('GET', '/v1/drafts/:draftId/media/:name', P.media, { bytes: true }),
  'media.delete': r('DELETE', '/v1/drafts/:draftId/media/:name', P.media),
  // rev: the draft's revision the person last loaded or saved (the server answers 409 draft_changed when it moved on);
  // baseBlob: after a 409 live_changed, the live version's blob id the person chose to publish over ("Use my version")
  'drafts.publish': r('POST', '/v1/drafts/:draftId/publish', P.draftId, {
    body: z.strictObject({ rev: z.number().int().min(1).max(2_000_000_000), reason: str(2000).nullable().optional(), baseBlob: z.string().regex(/^[0-9a-f]{40}$/).optional(), asNew: z.literal(true).optional() }),
  }),
  status: r('GET', '/v1/status/:oid', P.status),
  // AdSense readiness facts (owner and admin; the server refuses a publisher)
  'readiness.get': r('GET', '/v1/readiness', P.none),
  // Stats (every role signs in; the server's stats/scope.js answers 403 stats_forbidden to a publisher on all but
  // posts and post, and limits those to their own posts)
  // the audience of a website without a counter of its own (Cloudflare Web Analytics, asked live)
  audience: r('GET', '/v1/audience', z.strictObject({ range: z.enum(['week', 'month']).optional() })),
  // what readers left on its posts: comments and reactions per post (owner and admin; cms-worker/src/wildlife-reactions.js)
  'audience.reactions': r('GET', '/v1/audience/reactions', P.none),
  // who is reading now and the readers of each day, counted by that website's own readers' Worker
  'audience.live': r('GET', '/v1/audience/live', P.none),
  // The pictures library of a "wildlife" website (owner and admin; cms-worker/src/wildlife-media.js): the files its articles show
  // as /media/inline/<name>. An upload is one WebP of at most 1,500,000 bytes under a free name.
  'library.list': r('GET', '/v1/media', P.none),
  'library.put': r('PUT', '/v1/media/:name', P.libraryPut, { raw: 'image/webp', body: webp(LIBRARY_MAX) }),
  'library.delete': r('DELETE', '/v1/media/:name', P.libraryName),
  // The pictures library of the first website (everyone who writes sees it; owner and admin delete; cms-worker/src/library.js).
  // Only an article picture (assets/posts/<name>) can be removed, so the address is built here from the file name alone.
  'assets.list': r('GET', '/v1/library', P.assetsList),
  'assets.delete': r('DELETE', '/v1/library/assets/posts/:name', P.assetName),
  // the editor's Red List check (everyone who works on the website; cms-worker/src/iucn.js)
  'iucn.verify': r('POST', '/v1/iucn/verify', P.none, { body: z.strictObject({ scientific: z.string().min(1).max(200) }) }),
  // The AI tools of the editor (cms-worker/src/ai.js). ai.get says what is switched on for this person: no key, no text. The two
  // that answer a provider's own body are main's alone (internal): the window starts a job (cms.ai, main/ai.ts) and gets text.
  'ai.get': r('GET', '/v1/ai', P.none),
  'ai.text': r('POST', '/v1/ai/text', P.none, { internal: true, stream: 'text', body: AI_TEXT_BODY }),
  'ai.image': r('POST', '/v1/ai/image', P.none, { internal: true, stream: 'image', body: AI_IMAGE_BODY }),
  'stats.overview': r('GET', '/v1/stats/overview', S.range),
  'stats.realtime': r('GET', '/v1/stats/realtime', P.none),
  'stats.posts': r('GET', '/v1/stats/posts', S.posts),
  'stats.post': r('GET', '/v1/stats/post/:slug', S.post),
  'stats.dim': r('GET', '/v1/stats/dim/:dim', S.dim),
  'stats.events': r('GET', '/v1/stats/events', S.range),
  'stats.searchTerms': r('GET', '/v1/stats/search-terms', S.range),
  'stats.notfound': r('GET', '/v1/stats/notfound', S.range),
  'stats.quality': r('GET', '/v1/stats/quality', S.range),
  // Google Search Console, saved by the server (owner and admin; a publisher is refused)
  'stats.search': r('GET', '/v1/stats/search', S.search),
  'stats.indexing': r('GET', '/v1/stats/indexing', P.none),
  // Cloudflare Web Analytics (page speed and sampled visits), saved by the server (owner and admin; a publisher is refused)
  'stats.speed': r('GET', '/v1/stats/speed', S.range),
  // the same source's saved breakdowns (pages, referrers, countries, devices, browsers), a list at a time
  'stats.cloudflareDims': r('GET', '/v1/stats/cloudflare/dims', S.cfDims),
} satisfies Record<string, RouteDef>);

export type RouteName = keyof typeof ROUTES;

export const isRouteName = (n: unknown): n is RouteName => typeof n === 'string' && Object.prototype.hasOwnProperty.call(ROUTES, n);

/** The path with its :params filled in (encodeURIComponent) and the rest as a query string. Params must be checked first. */
export function buildPath(path: string, params: Record<string, unknown>): string {
  const used = new Set<string>();
  const filled = path.replace(/:(\w+)/g, (_m, k: string) => {
    used.add(k);
    const v = params[k];
    if (v === undefined || v === null || v === '') throw new Error(`missing_param:${k}`);
    return encodeURIComponent(String(v));
  });
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (!used.has(k) && v !== undefined && v !== null) q.append(k, String(v));
  }
  const qs = q.toString();
  return qs ? `${filled}?${qs}` : filled;
}
