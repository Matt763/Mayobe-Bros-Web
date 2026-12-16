// C3: the Page speed panel and the Overview's Cloudflare group as rendered (server-side rendering of the views): the
// source on every block, status as a word AND an icon, the visits block apart from the counter, no number in the
// not-connected and connected-empty states, the server's notes shown, the failing state, and the wording rules.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import SpeedView from '../src/renderer/screens/stats/SpeedView.svelte';
import type { SpeedLoad } from '../src/renderer/lib/statsSpeed';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (props: Record<string, unknown>) => ssr(SpeedView, { props }).body;
const text = (h: string) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

const DAYS = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
const day = (d: string, over: Record<string, unknown> = {}) => ({ day: d, visits: 80, pageviews: 150, sampled: true, sampleInterval: 1, lcp: 2400, inp: 180, cls: 0.08, ...over });
const gapDay = (d: string) => ({ day: d, visits: null, pageviews: null, sampled: null, sampleInterval: null, lcp: null, inp: null, cls: null });
const NOTES = [
  { id: 'p75', text: 'P75 sentence of the server.' },
  { id: 'today', text: 'Today sentence of the server.' },
  { id: 'sampled', text: 'Sampled sentence of the server.' },
  { id: 'no-events', text: 'No events sentence of the server.' },
];
const answer = (over: Record<string, unknown> = {}) => ({
  source: 'cloudflare-web-analytics', connected: true, tz: 'UTC', sampled: true, asked: 'week', state: 'ok', lastError: null,
  range: { from: '2026-12-04', to: '2026-12-10' }, since: '2026-11-01', estimated: [], gaps: [], states: [], partial: false, clamped: null,
  days: DAYS.map((d) => day(d)), totals: { visits: 560, pageviews: 1050 },
  latest: { lcp: { value: 3000, day: '2026-12-10' }, inp: { value: 180, day: '2026-12-10' }, cls: { value: 0.3, day: '2026-12-10' } },
  median: { lcp: { value: 2350, days: 7 }, inp: { value: 190, days: 7 }, cls: { value: 0.09, days: 7 } },
  vitalsNote: null, notes: NOTES, ...over,
});
const loaded = (data: unknown) => ({ state: 'ok' as const, data: data as Record<string, any> });
const props = (speed: SpeedLoad['speed'], range = 'week') => ({ load: { loading: false, speed } as SpeedLoad, range, onretry: () => {} });

describe('the Page speed panel', () => {
  it('draws three vital cards, three separate charts and a visits block, each naming Cloudflare Web Analytics (sampled)', () => {
    const h = html(props(loaded(answer())));
    for (const id of ['lcp', 'inp', 'cls']) {
      expect(h).toContain(`data-testid="speed-card-${id}"`);
      expect(h).toContain(`data-testid="speed-chart-${id}"`);
    }
    expect((h.match(/class="[^"]*chart-frame[^"]*"/g) ?? []).length).toBe(4); // three vitals and the visits
    expect((text(h).match(/Source: Cloudflare Web Analytics \(sampled\)/g) ?? []).length).toBeGreaterThanOrEqual(9);
    expect(text(h)).not.toMatch(/Source: our counter|Source: reads count|Source: Google/);
  });
  it('the status is a word AND an icon, never a colour alone', () => {
    const h = html(props(loaded(answer())));
    const lcp = h.slice(h.indexOf('data-testid="speed-lcp-latest-status"'), h.indexOf('data-testid="speed-lcp-median"'));
    expect(lcp).toContain('<svg');
    expect(text(lcp)).toContain('Needs work'); // 3000 ms
    const cls = h.slice(h.indexOf('data-testid="speed-cls-latest-status"'), h.indexOf('data-testid="speed-cls-median"'));
    expect(text(cls)).toContain('Poor');
    expect(cls).toContain('<svg');
    const inp = h.slice(h.indexOf('data-testid="speed-inp-latest-status"'), h.indexOf('data-testid="speed-inp-median"'));
    expect(text(inp)).toContain('Good');
  });
  it('shows the newest day and the typical day, labelled apart, with the units', () => {
    const t = text(html(props(loaded(answer()))));
    expect(t).toContain('Latest day, 10 December 2026');
    expect(t).toContain('Typical day, 7 days');
    // what the two readings are lives in the card's "i" (always in the page text), the honesty rule included
    expect(t).toContain('Latest day: the newest day with a value, as its daily 75th percentile.');
    expect(t).toContain('Typical day: the middle of the daily 75th percentiles in this range. It is not the 75th percentile of the whole range.');
    expect(t).toContain('3.00 s');
    expect(t).toContain('2.35 s');
    expect(t).toContain('180 ms');
    expect(t).toContain('0.300');
    expect(t).toContain('Good: 2.5 s or less. Poor: over 4 s.');
  });
  it('shows every note of the server under "About these numbers"', () => {
    const h = html(props(loaded(answer())));
    const about = text(h.slice(h.indexOf('data-testid="speed-about"')));
    for (const n of NOTES) expect(about).toContain(n.text);
    for (const id of ['p75', 'today', 'sampled', 'no-events']) expect(h).toContain(`data-testid="speed-note-${id}"`);
  });
  it('the visits block is its own labelled block: sampled, UTC, never added to the counter', () => {
    const h = html(props(loaded(answer())));
    const v = h.slice(h.indexOf('data-testid="speed-visits"'), h.indexOf('data-testid="speed-about"'));
    expect(text(v)).toContain('Visits seen by Cloudflare (sampled)');
    expect(text(v)).toContain('never added to the counter');
    expect(text(v)).toContain('7 of 7 days');
    expect(text(v)).toContain('560');
    expect(text(v)).toContain('1,050');
    // no vital card or chart sits inside it
    expect(v).not.toContain('speed-card-');
    expect(v).not.toContain('speed-chart-');
  });
  it('a gap day: the coverage says so, the gap sentence is shown, the table says "No data" for it (never 0)', () => {
    const a = answer({ gaps: ['2026-12-06'], days: DAYS.map((d) => (d === '2026-12-06' ? gapDay(d) : day(d))) });
    const t = text(html(props(loaded(a))));
    expect(t).toContain('6 of 7 days, one day has no data');
    expect(t).toContain('1 day has no figures yet and is left out.');
    expect(t).toContain('No data');
    const h = html(props(loaded(a)));
    const table = h.slice(h.indexOf('data-testid="speed-table"'));
    expect(text(table)).not.toMatch(/6 December 2026 0 0 0/);
  });
  it('missing page views say "No data" in the visits block, the same words as the Overview card and the table', () => {
    const a = answer({ days: DAYS.map((d) => day(d, { pageviews: null })) });
    const h = html(props(loaded(a)));
    const block = h.slice(h.indexOf('data-testid="speed-visits-pageviews"'), h.indexOf('data-testid="speed-visits-coverage"'));
    expect(text(block)).toContain('Page views No data');
    expect(text(h)).not.toContain('Not collected');
  });
  it('a shortened range: the sentence and the label follow the real range', () => {
    const a = answer({ asked: 'year', range: { from: '2026-11-11', to: '2026-12-10' }, clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } });
    const t = text(html(props(loaded(a), 'year')));
    expect(t).toContain('Showing the last 30 days; the server shortened the last 365 days to stay within its read limit.');
    expect(t).toContain('Last 30 days: ');
    expect(t).not.toContain('Last 365 days: ');
  });
  it('asked "today": it says it is yesterday', () => {
    const t = text(html(props(loaded(answer({ asked: 'today', range: { from: '2026-12-10', to: '2026-12-10' }, days: [day('2026-12-10')] })), 'today')));
    expect(t).toContain('Yesterday (the newest day saved)');
    expect(t).toContain('Today sentence of the server.');
  });
  it('the range line keeps its spaces', () => {
    const t = text(html(props(loaded(answer()))));
    expect(t).toContain('Last 7 days: 4 December 2026 to 10 December 2026');
  });
  it('the days are UTC and the footer says so on every chart', () => {
    const h = html(props(loaded(answer())));
    expect((text(h).match(/Days: UTC, as Cloudflare counts them/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
});

describe('states without figures', () => {
  it('not connected: says what is missing, names the source, and has no digit and no chart', () => {
    const h = html(props(loaded({ source: 'cloudflare-web-analytics', connected: false, tz: 'UTC' })));
    expect(h).toContain('data-testid="speed-not-connected"');
    expect(text(h)).toContain('Page speed is not connected yet.');
    expect(text(h)).toContain('The owner connects Cloudflare Web Analytics on the server');
    expect(text(h)).toContain('Source: Cloudflare Web Analytics (sampled)');
    expect(text(h)).not.toMatch(/\d/);
    expect(h).not.toContain('chart-frame');
  });
  it('connected, nothing saved yet: one plain sentence, no digit, no zero, no chart', () => {
    const h = html(props(loaded(answer({ state: 'empty', since: null, days: [], totals: null, latest: { lcp: null, inp: null, cls: null }, median: { lcp: null, inp: null, cls: null } }))));
    expect(h).toContain('data-testid="speed-empty"');
    expect(text(h)).toContain('Connected. No day has been saved yet; the first one arrives within a day or two.');
    expect(text(h)).not.toMatch(/\d/);
    expect(h).not.toContain('chart-frame');
    expect(h).not.toContain('speed-cards');
  });
  it('a failure has Retry, a refusal has none', () => {
    const f = html(props({ state: 'failed' }));
    expect(text(f)).toContain('Could not load this.');
    expect(f).toContain('Retry');
    const r = html(props({ state: 'refused' }));
    expect(text(r)).toContain('Your role cannot see these figures.');
    expect(r).not.toContain('Retry');
  });
});

describe('a failing sync', () => {
  const failing = (over: Record<string, unknown> = {}) => answer({ state: 'failing', lastError: 'Cloudflare refused the token for Web Analytics', ...over });
  it('shows the server\'s sentence plainly with Retry, not as a connected answer', () => {
    const h = html(props(loaded(failing())));
    expect(h).toContain('data-testid="speed-failing"');
    expect(text(h)).toContain('The latest update from Cloudflare did not work.');
    expect(text(h)).toContain('Cloudflare refused the token for Web Analytics');
    expect(h.slice(h.indexOf('data-testid="speed-failing"'), h.indexOf('speed-range-label'))).toContain('Retry');
  });
  it('older numbers still shown are labelled with the last-saved date', () => {
    const h = html(props(loaded(failing())));
    expect(text(h)).toContain('The figures below were saved up to 10 December 2026. They are not the newest.');
    expect(h).toContain('data-testid="speed-card-lcp"');
  });
  it('with nothing saved: the sentence and no figure at all', () => {
    const h = html(props(loaded(failing({ since: null, days: [], totals: null, latest: { lcp: null, inp: null, cls: null }, median: { lcp: null, inp: null, cls: null } }))));
    expect(h).toContain('data-testid="speed-failing"');
    expect(text(h)).toContain('No day has been saved, so there are no figures to show.');
    expect(h).not.toContain('speed-card-');
    expect(h).not.toContain('chart-frame');
  });
});

describe('wording and theme rules of the new screens', () => {
  const files = ['Speed.svelte', 'SpeedView.svelte', 'CloudflareCard.svelte'].map((f) => readFileSync(join(__dirname, '../src/renderer/screens/stats', f), 'utf8'));
  const lib = readFileSync(join(__dirname, '../src/renderer/lib/statsSpeed.ts'), 'utf8');
  it('uses no hard-coded colour', () => {
    for (const src of [...files, lib]) {
      const style = src.includes('<style>') ? src.slice(src.indexOf('<style>')) : '';
      expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    }
  });
  it('rendered text has no "Sorry", "Please", exclamation after a word, or the word code', () => {
    const states = [
      loaded(answer()), loaded({ connected: false }), loaded(answer({ state: 'empty', since: null, days: [] })),
      loaded(answer({ state: 'failing', lastError: 'Cloudflare refused the token for Web Analytics' })), { state: 'failed' as const }, { state: 'refused' as const },
    ];
    for (const s of states) {
      const t = text(html(props(s)));
      expect(t).not.toMatch(/\bsorry\b|\bplease\b|\w!/i);
      expect(t).not.toMatch(/\bcodes?\b/i);
    }
  });
  it('no raw HTML from data is injected in the new screens', () => {
    for (const src of files) expect(src).not.toContain('{@html');
  });
});
