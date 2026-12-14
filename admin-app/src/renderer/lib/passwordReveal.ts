// Which password rules are shown, and the queue that draws and collapses them (pure: no DOM, timers are injectable, so the unit tests
// run in Node with fake timers). Owner's design (2026-12-14): the five compulsory rules appear ONE BY ONE as the person types, in a fixed
// order (2 uppercase, 2 lowercase, 3 numbers, 1 symbol, 10 characters), and everything plays in REVERSE when the person deletes.
//
// Visibility is DERIVED from the current input, never remembered: row 1 is visible iff the new-password field is not empty; row k+1 is
// visible iff row k is currently satisfied; the "Passwords match" row (the sixth) is visible iff all five rules are satisfied AND the
// confirm field is not empty. `target` is that number of rows. The DRAWING is a layer that moves `revealed` toward `target`:
//   - UP: a row is shown only when the one before it is completely drawn (ring, then check); a pasted strong password is drawn rule
//     by rule (first slot 400 ms, later 250 ms, the whole queue within 1.6 s); one ring at a time;
//   - DOWN: when a rule stops being satisfied its check un-draws at once, and every row after it collapses, deepest first, one at a
//     time (250 ms each; a long chain, such as clearing the whole field, is squeezed to about 140 ms each and 0.9 s in all), but only
//     after the rows have been too many for 120 ms (anti-thrash: delete-then-retype does not flicker); a reveal that is already
//     in flight is not cancelled by a change that keeps it valid.
// The LOGIC (is the password valid, may the button be pressed, the summary) never waits for this. Nothing depends on an animation end:
// the timers here are the clock, `settle()` jumps to the final state, reduced motion does it on every update.

export const RULE_COUNT = 5;
/** Rows in all: the five rules and the match row. */
export const ROW_COUNT = 6;
/** The time the first rule of a burst takes to be drawn (ring sweep 260, then check 140), in ms. */
export const SLOT_MS = 400;
/** Every later rule of the same burst (a paste of a strong password): ring sweep 160 + check 90. */
export const LATER_SLOT_MS = 250;
/** The whole drawing queue takes at most this long: the later slots shrink to fit. */
export const QUEUE_CAP_MS = 1600;
/** The shortest a slot is ever made when the queue is squeezed. */
export const SLOT_MIN_MS = 120;
/** The rows must stay too many this long before anything collapses. */
export const COLLAPSE_DELAY_MS = 120;
/** One row collapses in this long; a chain of several is squeezed to COLLAPSE_FAST_MS each, within COLLAPSE_CAP_MS. */
export const COLLAPSE_MS = 250;
export const COLLAPSE_FAST_MS = 140;
export const COLLAPSE_CAP_MS = 900;

export type Reveal = {
  /** How many rows are visible (0 to 6): the first `revealed` rows, in order (the sixth is the match row). */
  revealed: number;
  /** Per rule: its check is drawn (the sweep and the check are finished). */
  drawn: boolean[];
  /** The rule being drawn right now (its sweep is running), or -1. */
  playing: number;
  /** The speed of the slot being drawn, as a share of SLOT_MS (1 = full; less when the queue is squeezed). */
  speed: number;
  /** The row that started to collapse last (0 to 5), or -1, and how long its collapse takes in ms. */
  collapsing: number;
  collapseMs: number;
};

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** The length of one drawing slot: the first of a burst gets SLOT_MS, each later one LATER_SLOT_MS, squeezed so that the whole
 * queue (`pending` rules still to draw, this one included) stays within QUEUE_CAP_MS. */
export function slotFor(pending: number, first: boolean): number {
  if (first) return SLOT_MS;
  const later = Math.max(1, pending);
  return Math.round(Math.min(LATER_SLOT_MS, Math.max(SLOT_MIN_MS, (QUEUE_CAP_MS - SLOT_MS) / later)));
}

/** How long each collapse takes when `pending` rows still have to go (this one included). */
export function collapseSlot(pending: number): number {
  if (pending <= 1) return COLLAPSE_MS;
  return Math.round(Math.min(COLLAPSE_FAST_MS, Math.max(80, COLLAPSE_CAP_MS / pending)));
}

/** How many rows should be visible for this input (the rule above). */
export function targetOf(mets: boolean[], hasInput: boolean, matchWanted: boolean): number {
  if (!hasInput) return 0;
  let k = 0;
  while (k < RULE_COUNT && mets[k]) k++;
  if (k === RULE_COUNT) return matchWanted ? ROW_COUNT : RULE_COUNT;
  return k + 1;
}

export function createReveal(opts: {
  onChange: (s: Reveal) => void;
  /** Reduced motion: do everything at once (asked on every update, so a changed setting is honoured). */
  reduced?: () => boolean;
  timers?: Timers;
}) {
  const timers = opts.timers ?? realTimers;
  let revealed = 0;
  const drawn: boolean[] = Array(RULE_COUNT).fill(false);
  let playing = -1;
  let speed = 1;
  let collapsing = -1;
  let collapseMs = COLLAPSE_MS;
  let played = 0; // slots drawn in this burst (a burst ends when nothing is left to draw)
  let drawTimer: unknown = null;
  let collapseTimer: unknown = null;
  let mets: boolean[] = Array(RULE_COUNT).fill(false);
  let hasInput = false;
  let matchWanted = false;
  let stopped = false;

  const target = () => targetOf(mets, hasInput, matchWanted);
  const snapshot = (): Reveal => ({ revealed, drawn: [...drawn], playing, speed, collapsing, collapseMs });
  const emit = () => {
    if (!stopped) opts.onChange(snapshot());
  };
  const clearDraw = () => {
    if (drawTimer !== null) timers.clear(drawTimer);
    drawTimer = null;
  };
  const clearCollapse = () => {
    if (collapseTimer !== null) timers.clear(collapseTimer);
    collapseTimer = null;
  };

  /** Rules that still have to be drawn from `from` on: the unbroken run of satisfied rules. */
  const pendingFrom = (from: number) => {
    let n = 0;
    for (let i = from; i < RULE_COUNT && mets[i]; i++) if (!drawn[i]) n++;
    return n;
  };

  function finish(i: number) {
    drawTimer = null;
    playing = -1;
    if (mets[i] && i < revealed) drawn[i] = true;
    pump();
    emit();
  }

  /** Move toward the target going UP: draw what is visible and satisfied, one ring at a time; show the next row when the one before is drawn. */
  function pump() {
    if (stopped) return;
    if (opts.reduced?.()) {
      settleNow();
      return;
    }
    for (let guard = 0; guard < 8; guard++) {
      if (playing !== -1) return;
      for (let i = 0; i < Math.min(revealed, RULE_COUNT); i++) {
        if (mets[i] && !drawn[i]) {
          const ms = slotFor(pendingFrom(i), played === 0);
          played++;
          playing = i;
          speed = ms / SLOT_MS;
          drawTimer = timers.set(() => finish(i), ms);
          return;
        }
      }
      // nothing to draw: show the next row if there is room for it and the one before is drawn (the burst goes on); else the burst is over
      if (revealed >= target()) {
        played = 0;
        return;
      }
      if (revealed === 0) revealed = 1;
      else if (revealed < RULE_COUNT && drawn[revealed - 1]) revealed++;
      else if (revealed === RULE_COUNT && drawn[RULE_COUNT - 1]) revealed = ROW_COUNT;
      else {
        played = 0;
        return;
      }
    }
  }

  /** The final state at once: both directions, no timers. */
  function settleNow() {
    clearDraw();
    clearCollapse();
    playing = -1;
    played = 0;
    collapsing = -1;
    revealed = target();
    for (let i = 0; i < RULE_COUNT; i++) drawn[i] = i < revealed && mets[i];
  }

  /** One row goes (the deepest); the next one after its slot, or none. */
  function startCollapse() {
    collapseTimer = null;
    if (stopped) return;
    const t = target();
    if (revealed <= t) return;
    const ms = collapseSlot(revealed - t);
    revealed--;
    const idx = revealed; // 0..5: the row that went
    collapsing = idx;
    collapseMs = ms;
    if (idx < RULE_COUNT) {
      drawn[idx] = false; // its check un-draws (hidden by the collapse); it is drawn again when the row comes back
      if (playing === idx) {
        clearDraw();
        playing = -1;
      }
    }
    if (revealed > t) collapseTimer = timers.set(startCollapse, ms);
    emit();
  }

  return {
    /** Tell the queue what is true now (immediately, from the policy): which rules the password satisfies, whether the new-password
     * field has any input, and whether the match row is wanted (the confirm field has input). */
    update(next: boolean[], nowHasInput: boolean, nowMatchWanted = false): void {
      mets = Array.from({ length: RULE_COUNT }, (_, i) => next[i] === true);
      hasInput = nowHasInput;
      matchWanted = nowMatchWanted;
      // a rule that stopped being satisfied un-draws at once (the check, then the ring, go back to the hollow ring)
      for (let i = 0; i < RULE_COUNT; i++) {
        if (!mets[i] && drawn[i]) drawn[i] = false;
        if (!mets[i] && playing === i) {
          clearDraw();
          playing = -1;
        }
      }
      if (opts.reduced?.()) {
        settleNow();
        emit();
        return;
      }
      // anti-thrash: a collapse starts only after the rows have been too many for 120 ms; a change that makes them valid again cancels it
      if (revealed > target()) {
        if (collapseTimer === null) collapseTimer = timers.set(startCollapse, COLLAPSE_DELAY_MS);
      } else clearCollapse();
      pump();
      emit();
    },
    /** Cancel whatever is being drawn or collapsed and show the final state at once (a field left, the app locked, a new screen).
     * Never waits for a timer or an animation end. */
    settle(): void {
      settleNow();
      emit();
    },
    state: snapshot,
    stop(): void {
      stopped = true;
      clearDraw();
      clearCollapse();
    },
  };
}
