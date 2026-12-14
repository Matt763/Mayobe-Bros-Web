// What the password checklist shows and says (pure: no DOM, so the unit tests run in Node). The component
// (ui/PasswordChecklist.svelte) only draws these rows; the policy itself is lib/passwordPolicy.ts.
import { checkPassword, HIDDEN_TEXT, type RuleId } from './passwordPolicy';

export type RowId = RuleId | 'match';
/** `met`: the value satisfies the rule. `shown`: the check is EARNED, i.e. met AND the field it belongs to has been typed in
 * (a check is never a default). `emph`: the field lost focus with this row still unmet: a subtle emphasis, never a cross. */
export type Row = {
  id: RowId; label: string; met: boolean; shown: boolean; emph: boolean; have: number; need: number;
  /** The words of this row are visible (the rules appear one by one; the match row only once all five rules are met). */
  revealed: boolean;
  /** The ring and check of this row are drawn (the drawing queue has finished it). */
  drawn: boolean;
};
/** What the reveal queue (lib/passwordReveal.ts) has shown so far. Without it every row counts as revealed, and drawn when earned. */
export type Visual = { revealed: number; drawn: boolean[] };

/** The whole requirement in one sentence, for a screen reader from the first render (the rules are only SHOWN one by one). */
export const REQUIREMENT_TEXT = 'Password needs at least 10 characters, with 2 uppercase letters, 2 lowercase letters, 3 numbers and 1 symbol.';
/** The visible one-line outline above the list, always shown (NN/g: rules must stay findable). No counts: those appear one by one. */
export const OUTLINE_TEXT = 'Use uppercase and lowercase letters, numbers, a symbol and at least 10 characters.';
export type RowState = { id: RowId; label: string; met: boolean; /** Shown to the reader (default true). */ revealed?: boolean };

/** What this screen visit knows about the two fields. "Used" = at least one input event (focus alone does not count; a
 * paste and a password manager's autofill both fire input events). "Blurred" = left again while still unmet; cleared by typing. */
export type Flags = { used?: boolean; confirmUsed?: boolean; blurred?: boolean; confirmBlurred?: boolean };

/** The five rules, and, when the screen has a confirm field (`confirm` is a string), a "Passwords match" row. */
export function checklistRows(pw: string, confirm: string | undefined, flags: Flags = {}, visual?: Visual): Row[] {
  const used = flags.used === true;
  const policy = checkPassword(pw);
  // Only the FIRST unmet row that is visible is emphasised (after the field was left): one calm pointer, not a wall of red.
  let firstUnmet = true;
  const rows: Row[] = policy.rules.map((r, i) => {
    const revealed = visual ? i < visual.revealed : true;
    const drawn = visual ? revealed && visual.drawn[i] === true : used && r.met;
    const emph = flags.blurred === true && used && revealed && !r.met && firstUnmet;
    if (revealed && !r.met) firstUnmet = false;
    return { id: r.id, label: r.label, met: r.met, shown: used && r.met, emph, have: Math.min(r.have, r.need), need: r.need, revealed, drawn };
  });
  if (confirm !== undefined) {
    const met = confirm.length > 0 && confirm === pw;
    const cu = flags.confirmUsed === true;
    // The match row belongs to the confirm field: it appears once that field has input AND all five rules are met (the logic, not the
    // drawing), and ticks while the two are equal. A mismatch is said ONCE, by the confirm field's own message ("Passwords do not
    // match."): the row never takes the emphasis.
    // (with the drawing: the queue shows it once all five rules above it are drawn and the confirm field has input, and takes it away
    // again when a rule breaks or the confirm field is emptied: visibility follows the current input, see lib/passwordReveal.ts)
    const revealed = visual ? visual.revealed >= 6 : true;
    rows.push({ id: 'match', label: 'Passwords match', met, shown: cu && met, emph: false, have: met ? 1 : 0, need: 1, revealed, drawn: revealed && cu && met });
  }
  return rows;
}

const NOUN: Record<RuleId, [string, string]> = {
  upper: ['uppercase letter', 'uppercase letters'],
  lower: ['lowercase letter', 'lowercase letters'],
  digit: ['number', 'numbers'],
  symbol: ['symbol', 'symbols'],
  length: ['character', 'characters'],
};

/** "Add 2 uppercase letters." or, once some are there, "Add 1 more number." */
export function moreText(id: RuleId, have: number, need: number): string {
  const left = Math.max(1, need - have);
  const noun = NOUN[id][left === 1 ? 0 : 1];
  return `Add ${left}${have > 0 ? ' more' : ''} ${noun}.`;
}

/** The calm sentence under the list (visible): once the field was left, what to add NEXT (the first unmet rule that is shown; a
 * rule that has not appeared yet is never named here), or why a value is refused. Empty otherwise. */
export function calmText(pw: string, flags: Flags = {}, revealed?: number): string {
  const r = checkPassword(pw);
  if (flags.used !== true) return '';
  if (r.hasControl) return HIDDEN_TEXT;
  if (r.tooLong) return 'Use at most 128 characters.';
  if (flags.blurred !== true) return '';
  const shown = revealed === undefined ? r.rules : r.rules.slice(0, revealed);
  const next = shown.find((x) => !x.met);
  return next ? moreText(next.id as RuleId, next.have, next.need) : '';
}

/** The id of the field that needs attention first when the button is pressed too early: the password field while a rule is
 * unmet, otherwise the confirm field. */
export function firstFieldToFix(pw: string, confirm: string, ids: { password: string; again: string }): string {
  return checkPassword(pw).allMet ? ids.again : ids.password;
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
  const before = new Map(prev.map((r) => [r.id, r]));
  const vis = (r: RowState | undefined) => (r ? r.revealed !== false : false);
  const changed = next.filter((r) => vis(r) && before.get(r.id)?.met !== r.met && (vis(before.get(r.id)) || r.met));
  // a rule that has just appeared: the reader is told which one to do next
  const appeared = next.find((r) => vis(r) && !vis(before.get(r.id)) && !r.met && r.id !== 'match');
  if (!changed.length && !appeared) return null;
  if (changed.length > 1 && next.every((r) => r.met)) return 'All rules are met.';
  const parts: string[] = [];
  if (changed.length) parts.push(`${changed[0].label}: ${changed[0].met ? 'done' : 'not done'}`);
  if (appeared) parts.push(`Next: ${appeared.label}`);
  return parts.join('. ');
}

/** Debounced announcements: typing says nothing until it pauses; then ONE sentence for what differs from what was last
 * said. The first state given is only remembered. `say` writes the sentence into the polite live region. */
export function createAnnouncer(say: (text: string) => void, delay = 500) {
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
