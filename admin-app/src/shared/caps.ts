// The longest value each secret-ish input may hold (coordinator ruling 2026-12-14). Enforced three times: the HTML
// `maxlength` of the field, the zod schema at the IPC boundary and again in the API layer, all BEFORE any key is derived,
// so a 10 MB paste never reaches Argon2 and never travels through IPC. A PASSWORD is counted in code points of its NFC form
// (the string the key is derived from; an emoji is one), so its HTML `maxlength` (UTF-16 units) is twice the cap and the exact
// count is `cpLen`. The other values are ASCII and count in UTF-16 units.
export const CAPS = {
  password: 128,
  tempPassword: 64,
  otp: 8,
  backupOtp: 16,
  invitationKey: 32,
  username: 30,
  // Settings > Connections: a pasted key file (JSON) is the longest value, 8,192 characters; the server holds each name to its own,
  // smaller limit (a token is at most 256 to 2,048). A plain setting is at most 200 characters.
  secretValue: 8192,
  plainValue: 200,
} as const;

/** Code points of the NFC form: how a password is counted everywhere (policy, zod, API). */
export const cpLen = (s: string): number => [...s.normalize('NFC')].length;
/** The most UTF-16 units a password of CAPS.password code points can take (a code point is at most two). */
export const PASSWORD_UNITS = CAPS.password * 2;

// Sizes of what an editor draft may hold (Electron review M3). The body is at most 1 MB; main checks all of it again.
export const BODY_MAX = 1_000_000;
export const FIELD_MAX = 20_000;
export const REQUEST_MAX = 1_200_000;
