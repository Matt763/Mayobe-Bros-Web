// Temporary passwords (owner's decision 2026-12-14): 12 random characters that always satisfy the password policy (at least
// 2 upper-case letters, 2 lower-case letters, 3 digits, 1 symbol, at least 10 characters, at most 128; the same rule the
// admin app checks when a password is CREATED) and never contain a look-alike (0 O 1 l I). One is made for the owner's
// first run (valid 15 minutes) and for every reset by the owner (24 hours). It is not a sign-in password: it only opens
// "create your new password". Only HMAC-SHA-256(PEPPER, "tmp:" + text) is stored (crypto.js tempHash).
export const TEMP_LEN = 12;
export const TEMP_FIRST_RUN_MS = 15 * 60 * 1000;
export const TEMP_RESET_MS = 24 * 60 * 60 * 1000;
export const TEMP_MAX_TRIES = 5; // wrong tries before a cooldown (they never kill the password: a stranger knows the username)
export const TEMP_COOLDOWN_MS = 5 * 60 * 1000; // refused for this long after the 5th wrong try; then 5 more are allowed
export const POLICY = Object.freeze({ upper: 2, lower: 2, digits: 3, symbols: 1, min: 10, max: 128 });

// 24 + 25 + 8 + 12 = 69 characters; no I, O, l, 0 or 1, and no symbol that email, HTML or a shell treats as special.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!#$%&*+=?@_-';
const ALPHABET = UPPER + LOWER + DIGITS + SYMBOLS;

const count = (s, re) => (s.match(re) || []).length;

// True when `text` meets the policy: letters and digits are ASCII A-Z, a-z, 0-9; every other character is a symbol.
export function meetsPolicy(text) {
  if (typeof text !== 'string' || text.length < POLICY.min || text.length > POLICY.max) return false;
  return count(text, /[A-Z]/g) >= POLICY.upper && count(text, /[a-z]/g) >= POLICY.lower
    && count(text, /[0-9]/g) >= POLICY.digits && count(text, /[^A-Za-z0-9]/g) >= POLICY.symbols;
}

// One random index below n without modulo bias: bytes at or above the largest multiple of n are skipped.
function randomIndex(n, rand) {
  const limit = 256 - (256 % n);
  for (;;) {
    for (const b of rand(new Uint8Array(32))) if (b < limit) return b % n;
  }
}

// A new temporary password. Characters are drawn uniformly from the whole alphabet and the whole string is kept only when
// it meets the policy (rejection sampling), so every valid string is equally likely and nothing is biased toward a
// pattern. About one draw in eight is kept. `rand` fills a Uint8Array with random bytes (tests may replace it).
export function newTempPassword(rand = (a) => crypto.getRandomValues(a)) {
  for (;;) {
    let out = '';
    for (let i = 0; i < TEMP_LEN; i++) out += ALPHABET[randomIndex(ALPHABET.length, rand)];
    if (meetsPolicy(out)) return out;
  }
}
