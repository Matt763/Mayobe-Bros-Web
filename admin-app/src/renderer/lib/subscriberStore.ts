// The subscriber numbers for the menu, the bell and the "new subscriber" moment. The main process keeps them
// (src/main/subscriberWatch.ts) and tells the window when they move; this store only reads them. Numbers only: never an address.
import { writable } from 'svelte/store';
import type { SubscriberCounts } from '../../shared/ipc';
import { ofOneSite } from './sites';

const NONE: SubscriberCounts = { state: 'none', fresh: 0, total: 0, arrived: 0, seq: 0 };
export const subscriberCounts = writable<SubscriberCounts>(NONE);

interface Bridge {
  subscriberCounts(op?: 'refresh' | 'seen'): Promise<unknown>;
  on(event: 'app:subscribers-changed' | 'app:open-subscribers', cb: () => void): () => void;
}

const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** What main answered, read defensively. */
export function asSubscriberCounts(v: unknown): SubscriberCounts {
  if (!v || typeof v !== 'object') return NONE;
  const d = v as Record<string, unknown>;
  const state = d.state === 'ok' || d.state === 'not_connected' || d.state === 'unavailable' ? d.state : 'none';
  const n = (x: unknown) => (whole(x) ? x : 0);
  return { state, fresh: n(d.fresh), total: n(d.total), arrived: n(d.arrived), seq: n(d.seq) };
}

/** Reads the numbers now into the store ('refresh': ask the server first; 'seen': the list was looked at). A failure leaves what was there. */
export async function loadSubscriberCounts(b: Bridge, op?: 'refresh' | 'seen'): Promise<void> {
  try {
    subscriberCounts.set(asSubscriberCounts(await b.subscriberCounts(op)));
  } catch {
    /* the numbers stay as they were */
  }
}

/** Follows the main process: loads once, then on every change. Returns the stop function. */
export function watchSubscriberCounts(b: Bridge): () => void {
  void loadSubscriberCounts(b);
  return b.on('app:subscribers-changed', () => void loadSubscriberCounts(b));
}

export function clearSubscriberCounts(): void {
  subscriberCounts.set(NONE);
}
// The numbers are of ONE website: they go to nothing before the page hears of another one, so one website's subscribers are
// never shown under the other's name.
ofOneSite(clearSubscriberCounts);

/** Which arrival the page should show now, if any: the store's when its number went up since `shown`. Pure, for the tests. */
export function arrivalToShow(c: SubscriberCounts, shown: number): { arrived: number; total: number } | null {
  return c.state === 'ok' && c.seq > shown && c.arrived > 0 ? { arrived: c.arrived, total: c.total } : null;
}
