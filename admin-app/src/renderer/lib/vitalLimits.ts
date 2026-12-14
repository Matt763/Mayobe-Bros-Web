// Google's Core Web Vitals thresholds (LCP and INP in ms, CLS a score): good up to and including the first number, poor
// above the second. One place, read by the word (lib/stats.ts vitalStatus) and by the text (lib/format.ts formatVital),
// so the number on screen can never sit on the other side of a limit than the word beside it.
export type VitalMetric = 'lcp' | 'inp' | 'cls';
export const VITAL_THRESHOLDS: Readonly<Record<VitalMetric, readonly [number, number]>> = Object.freeze({ lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] });
/** Within this share of a threshold a value is shown at full precision (see formatVital). */
export const VITAL_EDGE = 0.01;
