// The live parts of the Real time screen (lib/statsLive.ts), from the server's answer GET /v1/stats/realtime
// (cms-worker/src/stats/routes.js, section 1 of the SERVER-CONTRACT in docs/superpowers/specs/2026-12-16-stats-live-and-redesign.md).
// Rules under test: a figure the server could not read is null, never 0; visitors are a lower figure; an estimated view is said
// apart and never added to a counted one; an arrival carries only time, page, country, channel and device; a view that was in the
// last answer does not slide in again, and the first answer slides nothing.
import { describe, it, expect } from 'vitest';
import {
  liveFigures, livePeople, peopleNowText, countingText, readersText, arrivalRows, newKeys, clockWithSeconds, deviceName, namedRows, channelRows, deviceRows, browserRows, unavailableSections,
} from '../src/renderer/lib/statsLive';

const minutes = (n: number[]) => n.map((views, i) => ({ at: `2026-12-16T06:${String(i).padStart(2, '0')}:00.000Z`, views, viewsEst: 0 }));

describe('liveFigures', () => {
  it('reads last30 and today from the answer', () => {
    const f = liveFigures({
      last30: { views: 12, viewsEst: 3, visitors: 7 },
      today: { day: '2026-12-16', since: '2026-12-15T21:00:00.000Z', until: '09:12', views: 140, viewsEst: 0, visitors: 61 },
      minutes: minutes([1, 2]),
    });
    expect(f).toEqual({ views30: 12, est30: 3, readers30: 7, today: { views: 140, est: 0, readers: 61, until: '09:12' } });
  });
  it('without last30 the minutes give the views (the older answer)', () => {
    expect(liveFigures({ minutes: minutes([1, 2, 3]) })).toMatchObject({ views30: 6, readers30: null, today: null });
  });
  it('a failed question is null, never 0', () => {
    const f = liveFigures({ last30: { views: 5, viewsEst: 0, visitors: null }, today: null, minutes: minutes([5]) });
    expect(f?.readers30).toBeNull();
    expect(f?.today).toBeNull();
    expect(readersText(f!.readers30)).toBe('Not available');
  });
  it('a real zero stays a zero', () => {
    const f = liveFigures({ last30: { views: 0, viewsEst: 0, visitors: 0 }, minutes: minutes([0, 0]) });
    expect(f).toMatchObject({ views30: 0, readers30: 0 });
    expect(readersText(0)).toBe('at least 0');
  });
  it('today without a clock time is not drawn (it could not be named)', () => {
    expect(liveFigures({ last30: { views: 1 }, today: { views: 4, until: 'soon' } })?.today).toBeNull();
  });
  it('nothing to say: null', () => {
    expect(liveFigures({})).toBeNull();
    expect(liveFigures(null)).toBeNull();
  });
  it('readers are a lower figure', () => {
    expect(readersText(1234)).toBe('at least 1,234');
  });
});

describe('arrivals', () => {
  const A = [
    { t: '2026-12-16T06:12:31.482Z', path: '/post/a/', title: 'A post', country: 'TZ', channel: 'whatsapp', device: 'phone' },
    { t: '2026-12-16T06:12:30.000Z', path: '/post/b/', title: null, country: 'KE', channel: 'search', device: 'laptop', hash: 'secret', ip: '1.2.3.4' },
  ];
  it('lists time (Dar es Salaam, with seconds), page, country, channel, device, and nothing else', () => {
    const rows = arrivalRows(A);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ key: rows[0].key, time: '09:12:31', title: 'A post', path: '/post/a/', country: 'Tanzania', channel: 'WhatsApp', device: 'Phone' });
    expect(rows[1]).toMatchObject({ title: '/post/b/', country: 'Kenya', channel: 'Search engines', device: 'Laptop' });
    expect(JSON.stringify(rows)).not.toMatch(/secret|1\.2\.3\.4/);
  });
  it('a row with no time or no page is left out', () => {
    expect(arrivalRows([{ t: 'x', path: '/a/' }, { t: '2026-12-16T06:00:00.000Z' }, null, 3])).toEqual([]);
  });
  it('two identical views in one instant get different keys', () => {
    const one = { t: '2026-12-16T06:12:31.482Z', path: '/a/', country: 'TZ', channel: 'direct', device: 'phone' };
    const [a, b] = arrivalRows([one, one]);
    expect(a.key).not.toBe(b.key);
    // and the same two views on the next answer have the same keys, so neither slides in again
    const next = arrivalRows([one, one]);
    expect(newKeys(new Set([a.key, b.key]), next).size).toBe(0);
  });
  it('the first answer slides nothing in; later only the views that were not listed before', () => {
    const first = arrivalRows(A);
    expect(newKeys(null, first).size).toBe(0);
    const newer = arrivalRows([{ t: '2026-12-16T06:12:45.000Z', path: '/post/c/', country: 'UG', channel: 'direct', device: 'tablet' }, ...A]);
    const fresh = newKeys(new Set(first.map((x) => x.key)), newer);
    expect([...fresh]).toEqual([newer[0].key]);
  });
  it('the clock', () => {
    expect(clockWithSeconds('2026-12-16T21:00:05.000Z')).toBe('00:00:05');
    expect(clockWithSeconds('nope')).toBe('');
    expect(clockWithSeconds(3)).toBe('');
  });
  it('device words; an unknown one is shown as it came', () => {
    expect(deviceName('wide')).toBe('Wide screen');
    expect(deviceName('unknown')).toBe('Not known');
    expect(deviceName('watch')).toBe('watch');
    expect(deviceName('')).toBe('Not known');
  });
});

describe('short lists', () => {
  it('channels have words, estimated views are their own column and one total, never in the bars', () => {
    const r = channelRows([{ channel: 'whatsapp', views: 23, viewsEst: 4 }, { channel: '', views: 2, viewsEst: 0 }]);
    expect(r.bars.map((b) => [b.label, b.value])).toEqual([['WhatsApp', 23], ['(direct or not known)', 2]]);
    expect(r.estimated).toBe(4);
    expect(r.table.rows[0]).toEqual({ name: 'WhatsApp', views: 23, est: 4 });
    expect(r.table.columns.map((c) => c.label)).toEqual(['Channel', 'Counted views', 'Estimated views']);
  });
  it('devices and browsers', () => {
    expect(deviceRows([{ device: 'phone', views: 6 }]).bars[0].label).toBe('Phone');
    expect(browserRows([{ browser: 'Chrome', views: 6 }, { browser: '', views: 1 }]).bars.map((b) => b.label)).toEqual(['Chrome', '(not known)']);
  });
  it('a list that is not a list is empty (null from the server is handled by sectionsUnavailable)', () => {
    expect(namedRows(null, 'X', () => 'x').bars).toEqual([]);
    expect(namedRows('nope', 'X', () => 'x').table.rows).toEqual([]);
  });
  it('names the lists the server could not read', () => {
    expect([...unavailableSections({ sectionsUnavailable: ['arrivals'], arrivals: null, devices: [] })]).toEqual(['arrivals']);
    expect([...unavailableSections({ devices: null, browsers: [] })]).toEqual(['devices']);
    expect(unavailableSections({}).size).toBe(0);
  });
});

describe('real readers', () => {
  it('reads the people counts, and nothing from an older server', () => {
    expect(livePeople({ now: { minutes: 5, people: 3 }, last30: { people: 11 }, automated30: 4200 })).toEqual({ now: 3, last30: 11, automated: 4200 });
    expect(livePeople({ now: { people: null }, last30: {} })).toEqual({ now: null, last30: null, automated: null });
    expect(livePeople({ last30: { views: 4 } })).toBeNull();
    expect(livePeople(null)).toBeNull();
  });
  it('says who is reading in plain words', () => {
    expect(peopleNowText(0)).toBe('No one was reading in the last 5 minutes.');
    expect(peopleNowText(1)).toBe('person reading in the last 5 minutes.');
    expect(peopleNowText(1234)).toBe('people reading in the last 5 minutes.');
    expect(peopleNowText(null)).toBe('Could not count the readers this time.');
  });
  it('warns only when the counter is not counting every visit', () => {
    expect(countingText({ counting: { rate: 1 } })).toBe('');
    expect(countingText({ counting: { rate: null } })).toBe('');
    expect(countingText({})).toBe('');
    expect(countingText({ counting: { rate: 4 } })).toContain('1 visit in 4');
    expect(countingText({ counting: { rate: 0 } })).toContain('Counting is off until 03:00');
    for (const rate of [0, 2, 4]) expect(countingText({ counting: { rate } })).not.toMatch(/\bcode\b|sorry|please|!/i);
  });
});
