// Where a counted value stands (the title's 70 characters, the excerpt's 120 to 160, 3 to 5 tags...), and the
// sentence a screen reader hears when that changes (ui/CountNote.svelte announces it only on a change of state).
export type Range = { min?: number; max: number; unit?: [string, string]; emptyIsUnder?: boolean };
export type RangeState = 'empty' | 'under' | 'ok' | 'over';

export function rangeState(n: number, r: Range): RangeState {
  if (n === 0 && !r.emptyIsUnder) return 'empty';
  if (r.min !== undefined && n < r.min) return 'under';
  if (n > r.max) return 'over';
  return 'ok';
}

export function rangeNote(label: string, n: number, r: Range): string {
  const st = rangeState(n, r);
  if (st === 'empty') return `${label}: empty.`;
  const [one, many] = r.unit ?? ['character', 'characters'];
  const count = `${n} ${n === 1 ? one : many}`;
  const span = r.min !== undefined ? `${r.min} to ${r.max}` : `${r.max}`;
  const where = st === 'under' ? `fewer than ${r.min}` : st === 'over' ? `more than ${r.max}` : `within ${span}`;
  return `${label}: ${count}, ${where}.`;
}
