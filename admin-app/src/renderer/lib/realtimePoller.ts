// The timing of Stats > Real time, apart from the component so it can be tested with fake timers (test/realtimePoller.test.ts).
// One request at a time. It asks again `intervalMs` (5 s) after the last call while the window has the focus and
// `unfocusedMs` (120 s) while the page is visible without the focus; a hidden page and a locked app ask nothing. With the
// focus it stops after IDLE_STOP_MS without input (refresh() starts it again). A call that is
// blocked (locked, closed, already one on its way) is never counted against the daily budget: `take` runs only right
// before a real request. After destroy() nothing more happens: no timer, no request, no answer applied, no budget used.
import { REFRESH_MS, UNFOCUSED_REFRESH_MS, mayAutoRefresh } from './stats';

export interface PollerDeps<R> {
  /** The one request. */
  fetch: () => Promise<R>;
  /** Puts an answer on screen. Never called after destroy(). */
  apply: (r: R) => void;
  /** The daily budget: counts one call and says whether it may be made. */
  take: () => boolean;
  onLimited?: (limited: boolean) => void;
  onStopped?: (stopped: boolean) => void;
  onLoading?: (loading: boolean) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  visible?: boolean;
  focused?: boolean;
  locked?: boolean;
  /** The wait between asks while the window has the focus (default REFRESH_MS); a function is asked before every wait. */
  intervalMs?: number | (() => number);
  /** The wait while the page is visible without the focus (default UNFOCUSED_REFRESH_MS). */
  unfocusedMs?: number;
}

/** The least time between two asks to the server, whoever asks (the timer, the Refresh button): the server keeps an answer for about this long. */
export const MIN_CALL_GAP_MS = 5_000;

export function createPoller<R>(d: PollerDeps<R>) {
  const now = d.now ?? (() => Date.now());
  const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let visible = d.visible ?? true;
  let focused = d.focused ?? true;
  let locked = d.locked ?? false;
  let lastInput = now();
  let lastCall = 0;
  let timer: unknown = null;
  let destroyed = false;
  let busy = false;
  let limited = false;
  let stopped = false;

  const setLimited = (v: boolean) => {
    if (v !== limited) d.onLimited?.((limited = v));
  };
  const setStopped = (v: boolean) => {
    if (v !== stopped) d.onStopped?.((stopped = v));
  };
  function stopTimer() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  const may = () => !destroyed && !locked && visible;
  const every = () => (focused ? (typeof d.intervalMs === 'function' ? d.intervalMs() : d.intervalMs ?? REFRESH_MS) : d.unfocusedMs ?? UNFOCUSED_REFRESH_MS);

  async function call(): Promise<void> {
    if (destroyed || locked || busy) return; // blocked: nothing is sent and nothing is counted
    if (!d.take()) {
      setLimited(true);
      return;
    }
    setLimited(false);
    busy = true;
    lastCall = now();
    d.onLoading?.(true);
    let r: R;
    try {
      r = await d.fetch();
    } finally {
      busy = false;
    }
    if (destroyed) return; // a late answer after the panel closed changes nothing
    d.onLoading?.(false);
    d.apply(r);
  }
  function schedule() {
    stopTimer();
    if (!may() || limited || stopped) return;
    timer = setTimer(tick, Math.max(1000, lastCall + every() - now()));
  }
  async function tick() {
    timer = null;
    if (!may()) return; // asked again when the page shows or the app unlocks
    if (!mayAutoRefresh({ visible, focused, lastInput, now: now() })) {
      setStopped(true);
      return;
    }
    await call();
    schedule();
  }
  function resume() {
    if (!may() || stopped || limited) return;
    if (now() - lastCall >= every()) void tick();
    else schedule();
  }

  return {
    /** The first look when the panel opens (blocked while locked: the first unlocked moment asks instead). */
    async start() {
      await call();
      schedule();
    },
    /** The panel made its own first request (not counted): the next ask is one interval later. */
    markCalled() {
      lastCall = now();
      schedule();
    },
    /** The Refresh button: counts as input and starts the updates again. Nothing is sent while locked. */
    async refresh() {
      lastInput = now();
      setStopped(false);
      // the server keeps the answer for about 5 s: a second press inside that time asks nothing (the figures on screen are that fresh)
      if (lastCall === 0 || now() - lastCall >= MIN_CALL_GAP_MS) await call();
      schedule();
    },
    setVisible(v: boolean) {
      visible = v;
      if (v) resume();
      else stopTimer();
    },
    setFocused(f: boolean) {
      focused = f;
      if (f) {
        lastInput = now(); // coming back to the window is use of the app
        resume();
      } else {
        stopTimer();
        if (may() && !stopped && !limited) schedule(); // without the focus: the slow rhythm
      }
    },
    setLocked(l: boolean) {
      if (l === locked) return;
      locked = l;
      if (l) stopTimer();
      else {
        lastInput = now(); // unlocking is use of the app
        resume();
      }
    },
    input() {
      lastInput = now();
    },
    destroy() {
      destroyed = true;
      stopTimer();
    },
    /** For tests: whether a timer is armed. */
    get armed() {
      return timer !== null;
    },
  };
}
