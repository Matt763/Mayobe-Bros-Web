import { describe, it, expect } from 'vitest';
import { asLive, liveOff, liveNoteText, readerDays } from '../src/renderer/lib/wildLive';

const good = { now: 2, last30: 5, today: 12, pages: [{ path: '/', title: 'Home page', readers: 2 }], days: [{ day: '2026-12-22', readers: 30 }] };

describe('who is reading a website with its own count', () => {
  it('reads the agreed answer', () => {
    expect(asLive(good)).toEqual(good);
  });

  it('reads the page views when the server counts them, and does without when it does not', () => {
    const views = { today: 7, pages: [{ path: '/', title: 'Home page', views: 5 }], days: [{ day: '2026-12-25', views: 300 }] };
    expect(asLive({ ...good, views })).toEqual({ ...good, views });
    expect(asLive(good)!.views).toBeUndefined();
    for (const bad of ['x', { ...views, today: -1 }, { ...views, pages: null }, { ...views, pages: [{ path: '/', views: 1 }] }, { ...views, days: [{ day: 'x', views: 1 }] }])
      expect(asLive({ ...good, views: bad })).toBeNull();
  });

  it('refuses anything else whole', () => {
    for (const bad of [null, 'x', [], {}, { ...good, now: -1 }, { ...good, today: 1.5 }, { ...good, pages: null }, { ...good, pages: [{ path: '/', readers: 1 }] }, { ...good, days: [{ day: 'x', readers: 1 }] }])
      expect(asLive(bad)).toBeNull();
  });

  it('cleans a title and caps its length', () => {
    const a = asLive({ ...good, pages: [{ path: '/a/', title: 'A\u202e\nB' + 'c'.repeat(300), readers: 1 }] });
    expect(a!.pages[0].title.startsWith('A  B')).toBe(true);
    expect(a!.pages[0].title.length).toBe(200);
  });

  it('says nothing for a website or a server that does not count yet', () => {
    expect(liveOff({ ok: false, status: 503, error: 'live_off' })).toBe(true);
    expect(liveOff({ ok: false, status: 404, error: 'not_found' })).toBe(true);
    expect(liveOff({ ok: false, status: 404, error: 'not_for_this_site' })).toBe(true);
    expect(liveOff({ ok: false, status: 502, error: 'comments_unavailable' })).toBe(false);
    expect(liveOff({ ok: false, status: 0, error: 'offline' })).toBe(false);
  });

  it('says the half hour and today in one line', () => {
    expect(liveNoteText({ ...good })).toBe('5 in the last 30 minutes. 12 today.');
  });

  it('fills a day without readers with zero, up to yesterday', () => {
    const days = [{ day: '2026-12-20', readers: 3 }, { day: '2026-12-22', readers: 7 }];
    expect(readerDays(days, '2026-12-24')).toEqual([
      { day: '2026-12-20', readers: 3 },
      { day: '2026-12-21', readers: 0 },
      { day: '2026-12-22', readers: 7 },
      { day: '2026-12-23', readers: 0 },
    ]);
    expect(readerDays([], '2026-12-24')).toEqual([]);
    expect(readerDays([{ day: '2027-01-01', readers: 1 }], '2026-12-24')).toEqual([]);
  });
});
