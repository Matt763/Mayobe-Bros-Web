// The longest value each secret-ish input may hold (coordinator ruling 2026-12-14). Enforced three times: the HTML
// `maxlength` of the field, the zod schema at the IPC boundary and again in the API layer, all BEFORE any key is derived,
// so a 10 MB paste never reaches Argon2 and never travels through IPC. Lengths are UTF-16 units, as `maxlength` counts them.
export const CAPS = {
  password: 128,
  tempPassword: 64,
  otp: 8,
  backupOtp: 16,
  invitationKey: 32,
  username: 30,
} as const;

// Sizes of what an editor draft may hold (Electron review M3). The body is at most 1 MB; main checks all of it again.
export const BODY_MAX = 1_000_000;
export const FIELD_MAX = 20_000;
export const REQUEST_MAX = 1_200_000;
