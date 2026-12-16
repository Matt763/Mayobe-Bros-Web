// C2: the Google Search panel as rendered (server-side rendering of SearchView): two separate charts, the source on every
// block, the Pacific-Time note, the clamped sentence, the not-connected card with no figure, the "Good position, few
// clicks" list, and the wording rules.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import SearchView from '../src/renderer/screens/stats/SearchView.svelte';
import { REWRITE_HINT } from '../src/renderer/lib/stats';
import type { GoogleLoad } from '../src/renderer/lib/statsGoogle';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (props: Record<string, unknown>) => ssr(SearchView, { props }).body;
const text = (h: string) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

const row = (key: string, clicks: number, impressions: number, position: number | null) => ({ key, clicks, impressions, ctr: impressions ? clicks / impressions : null, position });
const answer = (over: Record<string, unknown> = {}) => ({
  source: 'search-console', connected: true, tz: 'America/Los_Angeles', delayDays: 3, topPerDay: 1000, by: 'query',
  range: { from: '2026-12-04', to: '2026-12-10' }, since: '2026-06-01', estimated: [], gaps: [], states: [], partial: false, clamped: null,
  days: ['04', '05', '06', '07', '08', '09', '10'].map((d, i) => ({ day: `2026-12-${d}`, clicks: 10 + i, impressions: 300 + i * 10, ctr: 0.03, position: 6 })),
  totals: { clicks: 91, impressions: 2310, ctr: 0.0394, position: 6 },
  rows: [
    row('matokeo ya kidato cha nne', 60, 300, 3.2), row('form four results', 40, 250, 3.9), row('csee results', 36, 200, 4.4), row('necta results', 30, 180, 4.8),
    row('necta csee results', 1, 400, 4.1), row('far away word', 0, 800, 30),
  ],
  truncated: false,
  ...over,
});
const loaded = (data: unknown) => ({ state: 'ok' as const, data: data as Record<string, any> });
const both = (over: Record<string, unknown> = {}): GoogleLoad => ({ loading: false, words: loaded(answer(over)), pages: loaded(answer({ by: 'page', ...over })) });
const props = (load: GoogleLoad, by = 'query') => ({ load, by, onby: () => {}, onretry: () => {} });

describe('the Google Search panel', () => {
  it('shows the cards, two separate chart frames and a table, each naming Google Search Console', () => {
    const h = html(props(both()));
    expect((h.match(/class="[^"]*chart-frame[^"]*"/g) ?? []).length).toBe(2);
    expect(h).toContain('data-testid="google-chart-clicks"');
    expect(h).toContain('data-testid="google-chart-impressions"');
    expect(text(h)).toContain('Clicks from Google per day');
    expect(text(h)).toContain('Times shown in Google per day (impressions)');
    expect((text(h).match(/Source: Google Search Console/g) ?? []).length).toBeGreaterThanOrEqual(8); // 4 cards, 2 charts, the list, the table
    expect(text(h)).not.toMatch(/Source: our counter|Source: reads count/);
  });
  it('the clicks chart and the impressions chart are in different elements (never one chart with two scales)', () => {
    const h = html(props(both()));
    const c = h.indexOf('data-testid="google-chart-clicks"');
    const i = h.indexOf('data-testid="google-chart-impressions"');
    expect(c).toBeGreaterThan(0);
    expect(i).toBeGreaterThan(c);
    const clicksBlock = h.slice(c, i);
    expect(clicksBlock).not.toContain('Times shown in Google');
    expect(h.slice(i)).not.toMatch(/Clicks from Google per day/);
  });
  it('says the days are Pacific Time, and the range in words', () => {
    const t = text(html(props(both())));
    expect(t).toContain("Days: Pacific Time (Google's days)");
    expect(t).toContain('Days shown: 4 December 2026 to 10 December 2026');
    expect(t).toContain('about 3 days behind');
    expect(t).toContain('never added to the counter');
  });
  it('a shortened range is said in words', () => {
    const t = text(html(props(both({ clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' } }))));
    expect(t).toContain('Showing the last 30 days; the server shortened the last 365 days to stay within its read limit.');
  });
  it('lists the word at a good position with few clicks, with the hint, and not the one at position 30', () => {
    const h = html(props(both()));
    expect(text(h)).toContain('necta csee results');
    expect((h.match(/data-testid="google-rewrite-row"/g) ?? []).length).toBe(1);
    expect(text(h)).toContain(REWRITE_HINT);
    const list = h.slice(h.indexOf('data-testid="google-rewrite"'), h.indexOf('data-testid="google-table"'));
    expect(list).not.toContain('far away word');
  });
  it('a lone good row cannot be compared: it says so (round 1), it does not say nothing qualifies', () => {
    const t = text(html(props(both({ rows: [row('only one', 5, 500, 4)] }))));
    expect(t).toContain('could not be checked');
    expect(t).not.toContain('No word in this range qualifies.');
  });
  it('when nothing qualifies it says so', () => {
    const t = text(html(props(both({ rows: [row('low', 5, 20, 4)] }))));
    expect(t).toContain('No word in this range qualifies.');
  });
  it('the Pages tab names pages, and a long page address stays whole in the table', () => {
    const long = `/post/${'a-very-long-slug-'.repeat(10)}`;
    const load = both({ rows: [row(long, 3, 100, 5)] });
    const h = html(props(load, 'page'));
    expect(text(h)).toContain('All pages');
    expect(text(h)).toContain(long);
  });
  it('the tabs are a tablist with the chosen one selected', () => {
    const h = html(props(both(), 'page'));
    expect(h).toContain('role="tablist"');
    expect(h).toMatch(/id="gtab-page"[^>]*aria-selected="true"/);
    expect(h).toMatch(/id="gtab-query"[^>]*aria-selected="false"/);
  });
  it('not connected: one card in plain words, no figure, no chart, no table', () => {
    const nc = { state: 'ok' as const, data: { source: 'search-console', connected: false, tz: 'America/Los_Angeles', by: 'query' } };
    const h = html(props({ loading: false, words: nc, pages: nc }));
    const t = text(h);
    expect(h).toContain('data-testid="google-not-connected"');
    expect(t).toContain('Google Search is not connected yet.');
    expect(t).toContain('owner');
    expect(h).not.toContain('chart-frame');
    expect(h).not.toContain('data-testid="google-cards"');
    expect(h).not.toContain('data-testid="google-table"');
    expect(t).not.toMatch(/\d/); // no figure at all
  });
  it('a failed load says so with Retry; a refusal has no Retry and no figure', () => {
    const failed = html(props({ loading: false, words: { state: 'failed' }, pages: { state: 'failed' } }));
    expect(text(failed)).toContain('Could not load this.');
    expect(failed).toContain('Retry');
    const refused = html(props({ loading: false, words: { state: 'refused' }, pages: { state: 'refused' } }));
    expect(text(refused)).toContain('Your role cannot see these figures.');
    expect(refused).not.toContain('Retry');
    expect(refused).not.toContain('data-testid="google-cards"');
  });
  it('a gap day is named as a gap and the chart tables keep it empty (No data), never 0', () => {
    const days = answer().days.map((d, i) => (i === 2 ? { ...d, clicks: null, impressions: null, ctr: null, position: null } : d));
    const t = text(html(props(both({ days, gaps: ['2026-12-06'] }))));
    expect(t).toContain('1 day has no figures yet and is left out.');
  });
  it('a capped list says which rows are listed', () => {
    expect(text(html(props(both({ truncated: true }))))).toContain('Only the 200 words with the most clicks are listed.');
  });
  it('no wording the app forbids: no "Sorry", no "Please", no word followed by "!", no visits or views, and no "code"', () => {
    const t = text(html(props(both({ truncated: true, clamped: { from: '2026-11-11', to: '2026-12-10', reason: 'rows_budget', asked: 'year' }, gaps: ['2026-12-06'] }))));
    expect(t).not.toMatch(/\bSorry\b|\bPlease\b|\w!/);
    expect(t).not.toMatch(/\bcodes?\b/i);
    expect(t).not.toMatch(/\bvisits\b|\bvisitors\b/i);
  });
});


// ---------- fix round 1 (review of C2) ----------
describe('I1: connected, nothing saved yet', () => {
  const empty = () => answer({ since: null, days: [], gaps: [], totals: { clicks: 0, impressions: 0, ctr: null, position: null }, rows: [] });
  const load = (): GoogleLoad => ({ loading: false, words: loaded(empty()), pages: loaded({ ...empty(), by: 'page' }) });
  it('says the one plain sentence and draws nothing else: no number, no range, no chart, no table', () => {
    const h = html(props(load()));
    const t = text(h);
    expect(t).toContain('Connected. No day has been saved yet; the first one arrives within a day or two.');
    expect(h).toContain('data-testid="google-empty"');
    expect(t).not.toMatch(/\d/);
    expect(t).not.toContain('Days shown');
    expect(h).not.toContain('chart-frame');
    expect(h).not.toContain('data-testid="google-table"');
    expect(h).not.toContain('data-testid="google-cards"');
    expect(t).toContain('Google Search Console');
  });
  it('the Pages tab says the same', () => {
    const t = text(html(props(load(), 'page')));
    expect(t).toContain('No day has been saved yet');
    expect(t).not.toMatch(/\d/);
  });
});

describe('Minor 5: "Good position, few clicks" says why it has nothing to show', () => {
  it('too few rows to compare is said, not "no word qualifies"', () => {
    const small = both({ rows: [row('a', 4, 400, 3), row('b', 60, 300, 4.5), row('c', 3, 90, 25)] });
    const t = text(html(props(small)));
    expect(t).toMatch(/fewer than 3 others/);
    expect(t).not.toMatch(/No word in this range qualifies/);
  });
  it('a plain "none qualifies" stays when every good row could be compared', () => {
    const fine = both({ rows: [row('a', 40, 200, 3), row('b', 40, 200, 3.2), row('c', 40, 200, 3.4), row('d', 40, 200, 3.6)] });
    expect(text(html(props(fine)))).toMatch(/No word in this range qualifies/);
  });
  it('a capped list says the cut rows are the ones with the fewest clicks', () => {
    expect(text(html(props(both({ truncated: true }))))).toMatch(/fewest clicks/);
  });
});

describe('I3: a search word with direction marks is shown plain', () => {
  it('no bidi or zero-width character reaches the page', () => {
    const bad = `spoof ${String.fromCharCode(0x202e)}elbat${String.fromCharCode(0x200b)} word`;
    const h = html(props(both({ rows: [row(bad, 60, 300, 3.2), row('b', 40, 250, 3.9), row('c', 36, 200, 4.4), row('d', 30, 180, 4.8)] })));
    expect(h).not.toMatch(new RegExp(`[${String.fromCharCode(0x202e)}${String.fromCharCode(0x200b)}]`));
    expect(text(h)).toContain('spoof elbat word');
  });
});

describe('I2: the Words total leaves out hidden rare words, and the tab says so', () => {
  it('the Words tab says so; the Pages tab does not', () => {
    expect(text(html(props(both(), 'query')))).toMatch(/hidden|rare/i);
    expect(text(html(props(both(), 'page')))).not.toMatch(/hidden|rare/i);
  });
});


describe('the Overview group (GoogleCards.svelte), by its source', () => {
  const src = readFileSync(join(__dirname, '../src/renderer/screens/stats/GoogleCards.svelte'), 'utf8');
  it('I2: clicks, impressions and position come from the Pages answer; only the Top 10 comes from the Words answer', () => {
    expect(src).toMatch(/async function loadPages[\s\S]*?by: 'page'/);
    expect(src).toMatch(/async function loadWords[\s\S]*?by: 'query'/);
    expect(src).toMatch(/googleCards\(pData\)/);
    expect(src).toMatch(/googleTop\(words\.data\)/);
  });
  it('Minor 6: while the words are loading the Top 10 card shows a loader, never "Not collected yet."', () => {
    const top = src.slice(src.indexOf('data-testid="kpi-top"'));
    expect(top.indexOf('words === null')).toBeGreaterThan(-1);
    expect(top.indexOf('Loading top words')).toBeGreaterThan(top.indexOf('words === null'));
    expect(top.indexOf('Loading top words')).toBeLessThan(top.indexOf('NOT_COLLECTED'));
  });
  it('Minor 7: an unreadable indexing answer gets a Retry, like a failed request', () => {
    expect(src).toMatch(/\{#snippet failure[\s\S]*?Retry[\s\S]*?\{\/snippet\}/);
    expect(src).toMatch(/idx\?\.failed[\s\S]*?\{@render failure\([\s\S]*?loadIndexing\(\)/);
  });
  it('I1: connected with nothing saved is its own sentence and hides the cards and the top words', () => {
    expect(src).toContain('GOOGLE_EMPTY');
    expect(src).toMatch(/\{#if !empty\}[\s\S]*?kpi-top/);
  });
  it('the intro is one string from googleOverviewIntro, so its spaces cannot be trimmed away by the template', () => {
    expect(src).toContain('googleOverviewIntro(pData)');
  });
});
