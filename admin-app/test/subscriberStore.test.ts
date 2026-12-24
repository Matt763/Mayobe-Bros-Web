import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { arrivalToShow, asSubscriberCounts, clearSubscriberCounts, loadSubscriberCounts, subscriberCounts } from '../src/renderer/lib/subscriberStore';

const NONE = { state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 };

describe('the subscriber numbers in the window', () => {
  it('are read defensively', () => {
    expect(asSubscriberCounts(null)).toEqual(NONE);
    expect(asSubscriberCounts({ state: 'ok', fresh: -1, total: '9', arrived: 1.5, seq: 2 })).toEqual({ ...NONE, state: 'ok', seq: 2 });
  });
  it('a failure leaves what was there; clearing empties', async () => {
    const on = () => () => {};
    await loadSubscriberCounts({ subscriberCounts: async () => ({ state: 'ok', fresh: 1, total: 9, arrived: 1, seq: 1 }), on });
    await loadSubscriberCounts({ subscriberCounts: async () => { throw new Error('gone'); }, on });
    expect(get(subscriberCounts).total).toBe(9);
    clearSubscriberCounts();
    expect(get(subscriberCounts)).toEqual(NONE);
  });
  it('each arrival is shown once, and only while the numbers are good', () => {
    const c = { state: 'ok' as const, fresh: 2, total: 42, arrived: 2, seq: 3 };
    expect(arrivalToShow(c, 2)).toEqual({ arrived: 2, total: 42 });
    expect(arrivalToShow(c, 3)).toBeNull();
    expect(arrivalToShow({ ...c, state: 'unavailable' }, 2)).toBeNull();
  });
});
