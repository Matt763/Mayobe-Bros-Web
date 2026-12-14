// The reveal queue: rules appear one by one in a fixed order, each only when the one before is completely drawn, and everything plays
// in reverse when the person deletes: visibility is derived from the CURRENT input. One ring at a time, one collapse at a time (deepest
// first), a 120 ms anti-thrash before any collapse; the logic never waits; the final state never depends on a timer. Fake timers, no DOM.
import { describe, it, expect } from 'vitest';
import {
  createReveal, slotFor, collapseSlot, targetOf, SLOT_MS, LATER_SLOT_MS, QUEUE_CAP_MS, COLLAPSE_DELAY_MS, COLLAPSE_MS, COLLAPSE_CAP_MS,
  type Reveal, type Timers,
} from '../src/renderer/lib/passwordReveal';
import { checkPassword } from '../src/renderer/lib/passwordPolicy';

function rig(reduced = false) {
  let now = 0;
  const q: { at: number; fn: () => void; id: number }[] = [];
  let n = 0;
  const timers: Timers = {
    set: (fn, ms) => { const id = ++n; q.push({ at: now + ms, fn, id }); return id; },
    clear: (h) => { const i = q.findIndex((t) => t.id === h); if (i >= 0) q.splice(i, 1); },
  };
  const seen: Reveal[] = [];
  const r = createReveal({ onChange: (s) => seen.push(s), reduced: () => reduced, timers });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      q.sort((a, b) => a.at - b.at);
      if (!q.length || q[0].at > end) break;
      const t = q.shift()!;
      now = t.at;
      t.fn();
    }
    now = end;
  };
  /** Type (or delete down to) this password, with this confirm text. */
  const set = (pw: string, confirm = '') => r.update(checkPassword(pw).rules.map((x) => x.met), pw.length > 0, confirm.length > 0);
  return { r, set, advance, seen, pending: () => q.length, at: () => now };
}
const STRONG = 'TesT.Pass123';

describe('target: visibility is derived from the current input', () => {
  const m = (pw: string) => checkPassword(pw).rules.map((x) => x.met);
  it('row 1 iff the field is not empty; row k+1 iff row k is satisfied; the match row iff all five and the confirm field has input', () => {
    expect(targetOf(m(''), false, false)).toBe(0);
    expect(targetOf(m('a'), true, false)).toBe(1);
    expect(targetOf(m('AB'), true, false)).toBe(2);
    expect(targetOf(m('ABab'), true, false)).toBe(3);
    expect(targetOf(m('ab123'), true, false)).toBe(1); // upper unmet: nothing after it
    expect(targetOf(m(STRONG), true, false)).toBe(5);
    expect(targetOf(m(STRONG), true, true)).toBe(6);
    expect(targetOf(m('ABab123!x'), true, true)).toBe(5); // 9 characters: the match row is not wanted yet
  });
});

describe('reveal order (going up)', () => {
  it('shows nothing before the first input; the first input shows the first rule only', () => {
    const t = rig();
    t.set('');
    expect(t.r.state().revealed).toBe(0);
    t.set('a');
    expect(t.r.state().revealed).toBe(1);
    expect(t.r.state().drawn).toEqual([false, false, false, false, false]);
  });
  it('rule b appears only when a is completely drawn, not when it is merely met', () => {
    const t = rig();
    t.set('AB');
    expect(t.r.state()).toMatchObject({ revealed: 1, playing: 0 });
    t.advance(SLOT_MS - 1);
    expect(t.r.state().revealed).toBe(1);
    t.advance(1);
    expect(t.r.state()).toMatchObject({ revealed: 2, playing: -1 });
    expect(t.r.state().drawn[0]).toBe(true);
  });
  it('c after b, d after c, e after d, the match row after e: never two steps at once, one ring at a time', () => {
    const t = rig();
    t.set(STRONG, 'x');
    let last = 0;
    let maxTimers = 0;
    for (let ms = 0; ms < 3000; ms += 5) {
      t.advance(5);
      const s = t.r.state();
      expect(s.revealed - last).toBeLessThanOrEqual(1);
      last = Math.max(last, s.revealed);
      maxTimers = Math.max(maxTimers, t.pending());
    }
    expect(last).toBe(6);
    expect(maxTimers).toBeLessThanOrEqual(1);
  });
  it('a pasted strong password is drawn within the cap, the match row last', () => {
    const t = rig();
    t.set(STRONG);
    let done = 0;
    for (let ms = 5; ms <= QUEUE_CAP_MS + 100; ms += 5) {
      t.advance(5);
      if (!done && t.r.state().drawn.every(Boolean)) done = ms;
    }
    expect(done).toBeGreaterThan(0);
    expect(done).toBeLessThanOrEqual(QUEUE_CAP_MS);
    expect(t.r.state().revealed).toBe(5);
  });
  it('slots: the first of a burst is 400, later ones 250, squeezed to fit the cap', () => {
    expect(slotFor(5, true)).toBe(SLOT_MS);
    expect(slotFor(1, false)).toBe(LATER_SLOT_MS);
    expect(SLOT_MS + 4 * slotFor(4, false)).toBeLessThanOrEqual(QUEUE_CAP_MS);
  });
});

describe('the reverse (deleting)', () => {
  function typed(t: ReturnType<typeof rig>, pw: string, confirm = '') {
    t.set(pw, confirm);
    t.advance(3000);
  }
  it('a rule that stops being satisfied un-draws its check AT ONCE; rows after it wait 120 ms, then collapse deepest first, one at a time', () => {
    const t = rig();
    typed(t, STRONG, 'x');
    expect(t.r.state()).toMatchObject({ revealed: 6 });
    t.set('TesT.Pass12', 'x'); // 3 numbers -> 2: rules 3, 4, 5 and the match row are too many
    expect(t.r.state().drawn).toEqual([true, true, false, true, true]); // the broken rule's check un-draws now; the rows after it keep theirs until they collapse
    expect(t.r.state().revealed).toBe(6); // nothing collapsed yet
    t.advance(COLLAPSE_DELAY_MS - 1);
    expect(t.r.state().revealed).toBe(6);
    t.advance(1);
    expect(t.r.state()).toMatchObject({ revealed: 5, collapsing: 5 }); // the match row goes first
    const order: number[] = [t.r.state().collapsing];
    for (let ms = 0; ms < 2000; ms += 5) {
      t.advance(5);
      const c = t.r.state().collapsing;
      if (c !== order[order.length - 1]) order.push(c);
    }
    expect(order).toEqual([5, 4, 3]); // deepest first: match, 10 characters, 1 symbol; row 3 (numbers) stays: it is the rule that broke
    expect(t.r.state().revealed).toBe(3);
  });
  it('deleting one character at a time hides the rows in reverse order and un-draws the checks', () => {
    const t = rig();
    typed(t, 'ABab123!x1');
    expect(t.r.state().revealed).toBe(5);
    const seenRevealed: number[] = [];
    let pw = 'ABab123!x1';
    while (pw.length) {
      pw = pw.slice(0, -1);
      t.set(pw);
      t.advance(600);
      seenRevealed.push(t.r.state().revealed);
    }
    for (let i = 1; i < seenRevealed.length; i++) expect(seenRevealed[i]).toBeLessThanOrEqual(seenRevealed[i - 1]);
    expect(seenRevealed.at(-1)).toBe(0);
    expect(t.r.state().drawn.every((x) => !x)).toBe(true);
  });
  it('clearing the whole field collapses every row, deepest first, within 0.9 s, ending with none', () => {
    const t = rig();
    typed(t, STRONG, 'x');
    t.set('', 'x');
    expect(t.r.state().drawn.every((x) => !x)).toBe(true);
    const order: number[] = [];
    let end = 0;
    for (let ms = 5; ms <= 2000; ms += 5) {
      t.advance(5);
      const c = t.r.state().collapsing;
      if (c !== -1 && order[order.length - 1] !== c) order.push(c);
      if (!end && t.r.state().revealed === 0) end = ms;
    }
    expect(order).toEqual([5, 4, 3, 2, 1, 0]);
    expect(end).toBeLessThanOrEqual(COLLAPSE_DELAY_MS + COLLAPSE_CAP_MS + 10);
    expect(t.r.state().revealed).toBe(0);
  });
  it('a collapse takes about 250 ms alone and is squeezed to about 140 ms in a chain, within the cap', () => {
    expect(collapseSlot(1)).toBe(COLLAPSE_MS);
    expect(collapseSlot(6)).toBe(140);
    expect(6 * collapseSlot(6)).toBeLessThanOrEqual(COLLAPSE_CAP_MS);
  });
  it('anti-thrash: delete then retype within 120 ms causes no collapse at all', () => {
    const t = rig();
    typed(t, STRONG);
    const before = t.seen.length;
    t.set('TesT.Pass12');
    t.advance(80);
    t.set(STRONG);
    t.advance(2000);
    expect(t.r.state().revealed).toBe(5);
    expect(t.seen.slice(before).every((s) => s.revealed === 5)).toBe(true); // no row ever left
    expect(t.r.state().drawn[2]).toBe(true); // the broken rule was redrawn
  });
  it('a change during a collapse retargets: rows that are valid again stop the chain; the rest of the chain goes on', () => {
    const t = rig();
    typed(t, STRONG);
    t.set('TesT.Pass');
    t.advance(COLLAPSE_DELAY_MS);
    expect(t.r.state().revealed).toBeLessThan(5);
    t.set(STRONG); // fixed again mid-collapse
    t.advance(3000);
    expect(t.r.state().revealed).toBe(5);
    expect(t.r.state().drawn.every(Boolean)).toBe(true);
  });
  it('the match row goes when a rule breaks and when the confirm field is emptied', () => {
    const t = rig();
    typed(t, STRONG, 'x');
    expect(t.r.state().revealed).toBe(6);
    t.set(STRONG, '');
    t.advance(COLLAPSE_DELAY_MS + 10);
    expect(t.r.state().revealed).toBe(5);
    t.set(STRONG, 'x');
    t.advance(3000);
    expect(t.r.state().revealed).toBe(6);
    t.set('TesT.Pass12', 'x');
    t.advance(COLLAPSE_DELAY_MS + 10);
    expect(t.r.state().revealed).toBe(5);
  });
  it('typing again after clearing reveals in order as before', () => {
    const t = rig();
    typed(t, STRONG);
    t.set('');
    t.advance(2000);
    expect(t.r.state().revealed).toBe(0);
    t.set('A');
    expect(t.r.state().revealed).toBe(1);
    t.set(STRONG);
    t.advance(3000);
    expect(t.r.state()).toMatchObject({ revealed: 5 });
    expect(t.r.state().drawn.every(Boolean)).toBe(true);
  });
});

describe('the owners timing budget', () => {
  it('the drawing queue is capped at 1.6 s and a chain of collapses at 0.9 s', () => {
    expect(QUEUE_CAP_MS).toBe(1600);
    expect(COLLAPSE_CAP_MS).toBe(900);
    expect(collapseSlot(12) * 12).toBeLessThanOrEqual(COLLAPSE_CAP_MS * 1.2);
  });
});

describe('queue timing', () => {
  it('a burst of typing never queues more than one timer per kind', () => {
    const t = rig();
    let pw = '';
    for (const ch of 'ABab123.TesTPass') { pw += ch; t.set(pw); t.advance(6); expect(t.pending()).toBeLessThanOrEqual(2); }
  });
  it('a rule that stops being met before its turn is skipped', () => {
    const t = rig();
    t.set('AB');
    t.advance(100);
    t.set('A');
    expect(t.r.state().playing).toBe(-1);
    t.advance(2000);
    expect(t.r.state().drawn[0]).toBe(false);
  });
});

describe('the final state never depends on a timer or an animation end', () => {
  it('settle() jumps to the final state at once, up or down, and leaves no timer', () => {
    const t = rig();
    t.set(STRONG, 'x');
    t.r.settle();
    expect(t.r.state()).toMatchObject({ revealed: 6, playing: -1 });
    expect(t.r.state().drawn.every(Boolean)).toBe(true);
    expect(t.pending()).toBe(0);
    t.set('', '');
    t.r.settle();
    expect(t.r.state().revealed).toBe(0);
    expect(t.pending()).toBe(0);
  });
});

describe('reduced motion', () => {
  it('shows and hides everything at once, in both directions, with no timers', () => {
    const t = rig(true);
    t.set(STRONG, 'x');
    expect(t.r.state()).toMatchObject({ revealed: 6, playing: -1 });
    expect(t.r.state().drawn.every(Boolean)).toBe(true);
    expect(t.pending()).toBe(0);
    t.set('', '');
    expect(t.r.state().revealed).toBe(0);
    expect(t.pending()).toBe(0);
  });
});
