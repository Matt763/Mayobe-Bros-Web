// What the password checklist shows and says (pure: no DOM, so the unit tests run in Node). The component
// (ui/PasswordChecklist.svelte) only draws these rows; the policy itself is lib/passwordPolicy.ts.
import { checkPassword, HIDDEN_TEXT, type RuleId } from './passwordPolicy';

export type RowId = RuleId | 'match';
/** `met`: the value satisfies the rule. `shown`: the check is EARNED, i.e. met AND the field it belongs to has been typed in
 * (a check is never a default). `emph`: the field lost focus with this row still unmet: a subtle emphasis, never a cross. */
export type Row = { id: RowId; label: string; met: boolean; shown: boolean; emph: boolean; have: number; need: number };
export type RowState = { id: RowId; label: string; met: boolean };

/** What this screen visit knows about the two fields. "Used" = at least one input event (focus alone does not count; a
 * paste and a password manager's autofill both fire input events). "Blurred" = left again while still unmet; cleared by typing. */
export type Flags = { used?: boolean; confirmUsed?: boolean; blurred?: boolean; confirmBlurred?: boolean };

/** The first draw rises in row by row, at most this far apart (ms). */
export const STAGGER_MS = 40;

/** The five rules, and, when the screen has a confirm field (`confirm` is a string), a "Passwords match" row. */
export function checklistRows(pw: string, confirm: string | undefined, flags: Flags = {}): Row[] {
  const used = flags.used === true;
  // Only the FIRST unmet row is emphasised (after the field was left): one calm pointer, not a wall of red.
  let firstUnmet = true;
  const rows: Row[] = checkPassword(pw).rules.map((r) => {
    const emph = flags.blurred === true && used && !r.met && firstUnmet;
    if (!r.met) firstUnmet = false;
    return { id: r.id, label: r.label, met: r.met, shown: used && r.met, emph, have: Math.min(r.have, r.need), need: r.need };
  });
  if (confirm !== undefined) {
    const met = confirm.length > 0 && confirm === pw;
    const cu = flags.confirmUsed === true;
    // a mismatch is said ONCE, by the confirm field's own message ("Passwords do not match."): the row never takes the emphasis
    rows.push({ id: 'match', label: 'Passwords match', met, shown: cu && met, emph: false, have: met ? 1 : 0, need: 1 });
  }
  return rows;
}

/** The calm sentence under the list (visible): what to add once the field was left, or why a value is refused. Empty otherwise. */
export function calmText(pw: string, flags: Flags = {}): string {
  const r = checkPassword(pw);
  if (flags.used !== true) return '';
  if (r.hasControl) return HIDDEN_TEXT;
  if (r.tooLong) return 'Use at most 128 characters.';
  if (flags.blurred !== true) return '';
  const miss = r.rules.filter((x) => !x.met).map((x) => x.label);
  return miss.length ? `Add ${miss.join(', ')}.` : '';
}

/** The id of the field that needs attention first when the button is pressed too early: the password field while a rule is
 * unmet, otherwise the confirm field. */
export function firstFieldToFix(pw: string, confirm: string, ids: { password: string; again: string }): string {
  return checkPassword(pw).allMet ? ids.again : ids.password;
}

/** The slim track: one segment per rule (the match row is not part of it), on as far as the rules are met. */
export function trackSegments(pw: string, used = true): boolean[] {
  return checkPassword(pw).rules.map((r) => used && r.met);
}

/** The sentence the gated button points to (aria-describedby): what to add. Nothing at all before the field has been used. */
export function summaryText(rows: Row[], flags: Flags = {}): string {
  const used = flags.used === true;
  const cu = flags.confirmUsed === true;
  if (!used && !cu) return '';
  const rules = used ? rows.filter((r) => r.id !== 'match' && !r.met).map((r) => r.label) : [];
  const mismatch = cu && rows.some((r) => r.id === 'match' && !r.met);
  const parts: string[] = [];
  if (rules.length) parts.push(`Add ${rules.join(', ')}.`);
  if (mismatch) parts.push('Passwords do not match.');
  return parts.length ? parts.join(' ') : 'All rules are met.';
}

/** The ONE short sentence for a change of state, or null. One rule changed: that rule. Several at once (a paste): the
 * whole set when all are met now, else the first that changed. */
export function diffAnnouncement(prev: RowState[], next: RowState[]): string | null {
  const before = new Map(prev.map((r) => [r.id, r.met]));
  const changed = next.filter((r) => before.get(r.id) !== r.met);
  if (!changed.length) return null;
  if (changed.length > 1 && next.every((r) => r.met)) return 'All rules are met.';
  const c = changed[0];
  return `${c.label}: ${c.met ? 'done' : 'not done'}`;
}

/** Debounced announcements: typing says nothing until it pauses; then ONE sentence for what differs from what was last
 * said. The first state given is only remembered. `say` writes the sentence into the polite live region. */
export function createAnnouncer(say: (text: string) => void, delay = 400) {
  let said: RowState[] | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    update(state: RowState[]): void {
      if (said === null) {
        said = state;
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const msg = diffAnnouncement(said!, state);
        said = state;
        if (msg) say(msg);
      }, delay);
    },
    stop(): void {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** When several rows turn on at once (a paste of a strong password) their ticks draw one after another: the position of each
 * NEWLY earned row among the newly earned ones, at most 4 (so five rows, 30 ms apart). Every other row draws at once (0). */
export const CASCADE_MS = 30;
export function cascadeSteps(before: Record<string, boolean>, rows: Row[]): Record<string, number> {
  const out: Record<string, number> = {};
  let k = 0;
  for (const r of rows) {
    const fresh = r.shown && !before[r.id];
    out[r.id] = fresh ? Math.min(k, 4) : 0;
    if (fresh) k++;
  }
  return out;
}
