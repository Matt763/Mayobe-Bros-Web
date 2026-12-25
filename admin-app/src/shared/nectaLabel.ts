// The two texts of a new label under Results, as the website's server takes them (scripts/lib/results-exams.mjs there; test/nectaResults.test.ts
// compares the two copies). Main checks them before anything is sent (main/routes.ts); the form of NECTA Results says at the field what is wrong
// (renderer/lib/nectaResults.ts). `other`: a sign that cannot be used.
export const LABEL_RULES = Object.freeze({
  name: { min: 8, max: 90, first: /^[A-Za-z]/, other: /[^A-Za-z0-9 '’(),.&/-]/u },
  about: { min: 40, max: 180, first: /^[A-Za-z0-9]/, other: /[^A-Za-z0-9 '’(),.&/:;-]/u },
});
export type LabelText = keyof typeof LABEL_RULES;
export function fitsLabel(which: LabelText, v: string): boolean {
  const r = LABEL_RULES[which];
  return v.length >= r.min && v.length <= r.max && r.first.test(v) && !r.other.test(v) && v === v.trim() && !v.includes('  ');
}
