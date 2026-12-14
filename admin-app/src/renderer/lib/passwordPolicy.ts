// The password policy (spec 2026-12-14, decision 6). Pure and DOM-free: the checklist shows it, and the main process
// re-checks it before it derives a key for a NEW password. The server never sees a password, so this is where the format
// is enforced. It gates only where a password is CREATED (first run, a reset, "change password", an invitation); it never
// gates the sign-in button, because the CEO's first password is a number and a sign-in must not say what a password looks like.
//
// Counting is simple on purpose: A-Z, a-z and 0-9 are the three letter and digit rules; every other printable character
// (space, accents, other alphabets, emoji) is a symbol; control characters count as nothing and are refused.

export const POLICY = Object.freeze({ upper: 2, lower: 2, digit: 3, symbol: 1, min: 10, max: 128 });
export const PASSWORD_MAX = POLICY.max;
/** The plain sentence for a password with a hidden or line-break character. */
export const HIDDEN_TEXT = 'No hidden or line-break characters.';

export type RuleId = 'upper' | 'lower' | 'digit' | 'symbol' | 'length';
export type Rule = { id: RuleId; label: string; need: number; have: number; met: boolean };
export type PolicyResult = {
  rules: Rule[];
  /** Every rule met, no more than 128 characters, no control character. */
  allMet: boolean;
  tooLong: boolean;
  hasControl: boolean;
};

// Hidden characters are refused, not counted: control, format (zero-width, bidi, BOM), line and paragraph separators,
// lone surrogates, private use and unassigned code points. A symbol is punctuation, a symbol or a space separator only, so
// a combining mark or a letter of another alphabet counts as nothing. Counting is done on the NFC form, the same string
// main's key derivation uses, and length is code points of that form (an emoji is one).
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}]/u;
const SYMBOL = /[\p{P}\p{S}\p{Zs}]/u;

/** The length the password counts as: code points of its NFC form. */
export const passwordLength = (pw: string): number => [...pw.normalize('NFC')].length;

export function checkPassword(raw: string): PolicyResult {
  const pw = raw.normalize('NFC');
  let upper = 0;
  let lower = 0;
  let digit = 0;
  let symbol = 0;
  let length = 0;
  let hasControl = false;
  for (const ch of pw) {
    length++;
    if (ch >= 'A' && ch <= 'Z') upper++;
    else if (ch >= 'a' && ch <= 'z') lower++;
    else if (ch >= '0' && ch <= '9') digit++;
    else if (HIDDEN.test(ch)) hasControl = true;
    else if (SYMBOL.test(ch)) symbol++;
  }
  const tooLong = length > POLICY.max;
  const rules: Rule[] = [
    { id: 'upper', label: '2 uppercase letters', need: POLICY.upper, have: upper, met: upper >= POLICY.upper },
    { id: 'lower', label: '2 lowercase letters', need: POLICY.lower, have: lower, met: lower >= POLICY.lower },
    { id: 'digit', label: '3 numbers', need: POLICY.digit, have: digit, met: digit >= POLICY.digit },
    { id: 'symbol', label: '1 symbol', need: POLICY.symbol, have: symbol, met: symbol >= POLICY.symbol },
    { id: 'length', label: '10 characters', need: POLICY.min, have: length, met: length >= POLICY.min && !tooLong },
  ];
  return { rules, allMet: rules.every((r) => r.met) && !tooLong && !hasControl, tooLong, hasControl };
}

/** How many of the five rules are met (0 to 5): the slim track under the field. */
export function passwordStrength(pw: string): number {
  return checkPassword(pw).rules.filter((r) => r.met).length;
}

/** The first problem in plain words (for a refusal that names one thing), or null when the password passes. */
export function firstMissing(pw: string): string | null {
  const r = checkPassword(pw);
  if (r.tooLong) return 'Password can have at most 128 characters.';
  if (r.hasControl) return HIDDEN_TEXT;
  const miss = r.rules.find((x) => !x.met);
  return miss ? `Password needs ${miss.label}.` : null;
}
