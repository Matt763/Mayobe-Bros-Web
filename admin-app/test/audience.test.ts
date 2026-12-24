// The audience of a website counted by Cloudflare (src/renderer/lib/audience.ts).
import { describe, it, expect } from 'vitest';
import { asAudience, audienceView, barsOf, whyText, canRetry, AUDIENCE_TEXT } from '../src/renderer/lib/audience';

const ANSWER = {
  connected: true, range: 'week', asOf: 1,
  days: [{ day: '2026-12-22', visits: 4, views: 10 }, { day: '2026-12-23', visits: 2, views: 5 }],
  totals: { visits: 999, views: 999 },
  pages: [{ key: '/animals/lion/', visits: 3, views: 8 }, { key: '/animals/lion/', visits: 1, views: 1 }],
  referrers: [{ key: '', visits: 2, views: 6 }, { key: 'google.com', visits: 1, views: 2 }],
  countries: [{ key: 'Tanzania', visits: 5, views: 9 }], devices: [{ key: 'mobile', visits: 4, views: 9 }], browsers: [],
};

describe('audience', () => {
  it('reads the answer and adds the days itself', () => {
    const a = asAudience(ANSWER);
    expect(a?.connected).toBe(true);
    if (!a?.connected) return;
    expect(a.totals).toEqual({ visits: 6, views: 15 });
    expect(a.browsers).toEqual([]);
  });
  it('an answer that is not one is refused; a bad number is 0', () => {
    expect(asAudience(null)).toBeNull();
    expect(asAudience({ connected: true })).toBeNull();
    expect(asAudience({ connected: true, days: [{ day: 'x' }] })).toBeNull();
    const a = asAudience({ connected: true, days: [{ day: '2026-12-23', visits: -3, views: 'n' }] });
    expect(a?.connected && a.totals).toEqual({ visits: 0, views: 0 });
  });
  it('not connected: the reason has a sentence, and only a network trouble offers a second try', () => {
    expect(asAudience({ connected: false, why: 'no_tag' })).toEqual({ connected: false, why: 'no_tag' });
    expect(whyText('no_key')).toBe(AUDIENCE_TEXT.why.no_key);
    expect(whyText('something')).toBe(AUDIENCE_TEXT.why.unreachable);
    expect(canRetry('unreachable')).toBe(true);
    expect(canRetry('something')).toBe(true);
    expect(canRetry('no_key')).toBe(false);
  });
  it('the figures, the chart with today still counting, and the table', () => {
    const a = asAudience(ANSWER);
    if (!a?.connected) throw new Error('not read');
    const v = audienceView(a, '2026-12-23');
    expect(v.empty).toBe(false);
    expect(v.figures).toEqual({ visits: '6', views: '15', perVisit: '2.5' });
    expect(v.chart.series.map((s) => s.points)).toEqual([[4, 2], [10, 5]]);
    expect(v.chart.partialDays).toEqual(['2026-12-23']);
    expect(v.chart.table.rows[0]).toEqual({ day: '2026-12-22', visits: 4, views: 10 });
    expect(audienceView(a, '2026-12-25').chart.partialDays).toEqual([]);
  });
  it('nothing recorded says so; no visit gives no ratio', () => {
    const a = asAudience({ connected: true, days: [{ day: '2026-12-23', visits: 0, views: 0 }] });
    if (!a?.connected) throw new Error('not read');
    const v = audienceView(a, '2026-12-23');
    expect(v.empty).toBe(true);
    expect(v.figures.perVisit).toBe('No data');
  });
  it('lists as bars: a visit with no referrer is named, device names start with a capital, a repeated key is drawn once', () => {
    const a = asAudience(ANSWER);
    if (!a?.connected) throw new Error('not read');
    expect(barsOf(a, 'pages')).toEqual([{ key: 'pages:/animals/lion/', label: '/animals/lion/', value: 8 }]);
    expect(barsOf(a, 'referrers').map((r) => r.label)).toEqual(['Direct (typed, bookmark or app)', 'google.com']);
    expect(barsOf(a, 'devices')[0].label).toBe('Mobile');
  });
});
