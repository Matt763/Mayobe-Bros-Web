// B7: the Data quality panel's shaping (pure) and its rendered pieces: sources, per-day accepted and set-aside counts
// by reason, failed and lost days, the send rate and its log, the UTC budget and the cap time, the fixed notes and the
// strip calendar (data, estimated, gap with its state, today so far).
import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import {
  qualitySources, qualityDays, qualityJobs, qualityRate, qualityBudget, capSentence, qualityNotes, capDay, capResumed, stripCalendar, SET_ASIDE_WORDS, plainError,
} from '../src/renderer/lib/statsQuality';
import { PANEL_PLAN } from '../src/renderer/lib/statsPanels';
import DataQualityView from '../src/renderer/screens/stats/DataQualityView.svelte';
import StripCalendar from '../src/renderer/screens/stats/StripCalendar.svelte';

const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const html = (c: unknown, props: Record<string, unknown>) => ssr(c, { props }).body;
const text = (h: string) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

const Q = () => ({
  source: 'counter', tz: 'Africa/Dar_es_Salaam', range: { from: '2026-12-07', to: '2026-12-13' },
  estimated: [{ day: '2026-12-09', hours: [14, 15], rate: 4 }],
  gaps: ['2026-12-10', '2026-12-13'],
  states: [{ day: '2026-12-10', state: 'lost' }, { day: '2026-12-13', state: 'not_rolled' }],
  partial: true, since: '2026-11-17',
  sources: [
    { id: 'counter', connected: true, lastSync: '2026-12-13T03:00:00.000Z', lastError: null },
    { id: 'engage', connected: true, lastSync: '2026-12-12T02:10:00.000Z', lastError: 'ae_failed (bad_number)' },
    { id: 'search-console', connected: false, lastSync: null, lastError: null },
  ],
  days: [
    { day: '2026-12-07', accepted: 120, setAside: { bot_ua: 9, flood: 0, bad_body: 1, unknown_event: 0 }, capped: 2, dnt: 6, consentAccept: 40 },
    { day: '2026-12-08', accepted: 3, setAside: { bot_ua: 0, flood: 0, bad_body: 0, unknown_event: 0 }, capped: 0, dnt: 0, consentAccept: 0 },
  ],
  jobs: [{ job: 'rollup', day: '2026-12-10', status: 'lost', tries: 3, at: '2026-12-11T01:00:00.000Z', error: 'ae_failed' }],
  truncated: false,
  rate: { now: 4, log: [{ at: '2026-12-13T09:12:00.000Z', utcDay: '2026-12-13', rate: 4, reason: 'counter 800 >= 80% of the share (800 of 1,000)', commit: 'abcdef1' }] },
  budget: { utcDay: '2026-12-13', counter: 900, account: 5000, share: 1000, shareDefault: false, at: '2026-12-13T09:12:00.000Z' },
  capHitAt: '2026-12-13T09:12:00.000Z',
});

describe('sources', () => {
  it('each source says connected or not, its last sync and its last error in plain words', () => {
    const rows = qualitySources(Q());
    expect(rows.map((r) => r.name)).toEqual(['our counter', 'reads count', 'Google Search Console']);
    expect(rows[0]).toMatchObject({ connected: 'Connected', error: null });
    expect(rows[0].sync).toContain('13 December 2026');
    expect(rows[1].error).toBe('The analytics query failed.');
    expect(rows[2]).toMatchObject({ connected: 'Not connected', sync: 'Never', error: null });
  });
  it('an unknown error id is shown as reported, never hidden', () => {
    expect(plainError('something_odd')).toBe('Reported by the server: something_odd.');
    expect(plainError(null)).toBeNull();
  });
});

describe('days: accepted and set aside by reason', () => {
  it('names every reason in words, with counts by reason only (no visitor figure)', () => {
    const d = qualityDays(Q(), 31);
    expect(d.rows[1]).toMatchObject({ day: '7 December 2026', accepted: 120, bot_ua: 9, bad_body: 1, capped: 2, dnt: 6 });
    expect(Object.values(SET_ASIDE_WORDS)).toContain('Known bots');
    expect(JSON.stringify(d)).not.toMatch(/visitor|hash/i);
  });
  it('a small count says fewer than 5 in the display text', () => {
    const d = qualityDays(Q(), 31);
    expect(d.rows[0].acceptedText).toBe('fewer than 5');
  });
  it('is capped to the newest days and says how many were left out', () => {
    const q = Q();
    q.days = Array.from({ length: 40 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10), accepted: 10,
      setAside: { bot_ua: 0, flood: 0, bad_body: 0, unknown_event: 0 }, capped: 0, dnt: 0, consentAccept: 0,
    }));
    const d = qualityDays(q, 31);
    expect(d.rows).toHaveLength(31);
    expect(d.leftOut).toBe(9);
    expect(d.rows[0].day).toBe('10 December 2026'); // newest first
  });
});

describe('failed and lost days', () => {
  it('lists the day, the job in words and the state in words', () => {
    const j = qualityJobs(Q());
    expect(j.rows[0]).toMatchObject({ job: 'Daily roll-up', day: '10 December 2026', state: 'Lost', tries: 3 });
    expect(j.rows[0].error).toBe('The analytics query failed.');
  });
  it('says so when the server cut the list', () => {
    const q = Q();
    q.truncated = true;
    expect(qualityJobs(q).truncated).toBe(true);
  });
});

describe('rate and budget', () => {
  it('the current send rate in words and its log, times in UTC', () => {
    const r = qualityRate(Q());
    expect(r.now).toBe('1 view in 4 is counted (estimated hours).');
    expect(r.log[0].at).toBe('13 December 2026, 09:12 UTC');
    expect(r.log[0].rate).toBe('1 in 4');
    expect(JSON.stringify(r)).not.toContain('abcdef1'); // no commit ids
    expect(qualityRate({ rate: { now: 1, log: [] } }).now).toBe('Every view is counted.');
    expect(qualityRate({ rate: { now: 0, log: [] } }).now).toBe('Counting is paused: no view is counted.');
  });
  it('budget figures are for the UTC day, with the share and whether it is the default', () => {
    const b = qualityBudget(Q());
    expect(b.lines.join(' ')).toContain('UTC day 2026-12-13');
    expect(b.lines.join(' ')).toContain('900');
    expect(b.lines.join(' ')).toContain('1,000');
    expect(qualityBudget({ ...Q(), budget: { ...Q().budget, shareDefault: true } }).lines.join(' ')).toContain('default');
    expect(qualityBudget({ budget: { utcDay: null, counter: null, account: null, share: 1000, shareDefault: true, at: null } }).lines.join(' ')).toContain('No budget figures yet');
  });
  it('a cap time says from when the allowance was used up', () => {
    expect(capSentence(Q())).toBe('From 09:12 (UTC) the daily allowance was used up; views after that were not counted.');
    expect(capSentence({ ...Q(), capHitAt: null })).toBeNull();
  });
  it('names the UTC day it describes, and is not shown for a range that does not include that day', () => {
    expect(capDay(Q())).toBe('2026-12-13');
    const old = { ...Q(), range: { from: '2026-11-01', to: '2026-11-07' } };
    expect(capSentence(old)).toBeNull();
    expect(capDay(old)).toBeNull();
    // the range of today in Dar es Salaam may start a UTC day later than the cap day: one day of tolerance
    expect(capSentence({ ...Q(), range: { from: '2026-12-14', to: '2026-12-14' } })).not.toBeNull();
  });
  it('says when counting resumed after the cap', () => {
    expect(capResumed({ ...Q(), rate: { now: 4, log: [] } })).toBe(true);
    expect(capResumed({ ...Q(), rate: { now: 0, log: [] } })).toBe(false);
  });
});

describe('notes', () => {
  it('the fixed notes, plus the consent note only when partial', () => {
    const n = qualityNotes(Q()).join(' ');
    expect(n).toContain('Africa/Dar_es_Salaam');
    expect(n).toContain('UTC days');
    expect(n).toContain('ad blockers');
    expect(n).toContain('lower estimate');
    expect(n).toContain('accepted the cookie notice');
    expect(qualityNotes({ ...Q(), partial: false }).join(' ')).not.toContain('accepted the cookie notice');
  });
});

describe('strip calendar', () => {
  it('one cell per day: data, estimated, gap with its state, today so far', () => {
    const s = stripCalendar(Q(), '2026-12-13');
    expect(s.cells.map((c) => c.kind)).toEqual(['data', 'data', 'estimated', 'gap', 'data', 'data', 'today']);
    expect(s.cells[3]).toMatchObject({ day: '2026-12-10', label: expect.stringContaining('figures lost') });
    expect(s.summary).toBe('7 days: 4 with figures, 1 estimated in part, 1 without figures, today so far.');
    expect(s.exceptions.map((e) => e.text)).toEqual([
      '9 December 2026: estimated from sampled hours (14:00 to 16:00).',
      '10 December 2026: no figures, figures lost.',
      '13 December 2026: today so far, not rolled up yet.',
    ]);
  });
  it('a gap is a gap, never counted as data', () => {
    const q = Q();
    q.gaps = ['2026-12-08'];
    q.states = [{ day: '2026-12-08', state: 'failed' }];
    const s = stripCalendar(q, '2026-12-14');
    expect(s.cells.find((c) => c.day === '2026-12-08')?.kind).toBe('gap');
  });
  it('a long range is shown for its newest 366 days and says so', () => {
    const q = Q();
    q.range = { from: '2024-01-01', to: '2026-12-13' };
    q.gaps = [];
    q.states = [];
    q.estimated = [];
    const s = stripCalendar(q, '2026-12-13');
    expect(s.cells).toHaveLength(366);
    expect(s.leftOut).toBeGreaterThan(0);
  });
});

describe('panel plan', () => {
  it('the Data quality panel asks the quality route for the chosen range', () => {
    expect(PANEL_PLAN.quality).toHaveLength(1);
    expect(PANEL_PLAN.quality[0].route).toBe('stats.quality');
    expect(PANEL_PLAN.quality[0].args('month')).toEqual({ range: 'month' });
  });
});

describe('rendered', () => {
  it('shows a lost day and the cap time from the fixture, and sources by name', () => {
    const t = text(html(DataQualityView, { loaded: { state: 'ok', data: Q() }, range: 'week', today: '2026-12-13' }));
    expect(t).toContain('Lost');
    expect(t).toContain('10 December 2026');
    expect(t).toContain('UTC day 2026-12-13');
    expect(t).toContain('From 09:12 (UTC) the daily allowance was used up; views after that were not counted.');
    expect(t).toContain('Counting has been switched back on since.');
    expect(t).toContain('our counter');
    expect(t).toContain('Not connected');
    expect(t).toContain('Africa/Dar_es_Salaam');
    expect(t).toContain('Source: our counter');
  });
  it('a failed or refused load shows no figure', () => {
    expect(text(html(DataQualityView, { loaded: { state: 'failed' }, range: 'week', today: '2026-12-13' }))).toContain('Could not load this.');
    const r = text(html(DataQualityView, { loaded: { state: 'refused' }, range: 'week', today: '2026-12-13' }));
    expect(r).toContain('Your role cannot see these figures.');
    expect(r).not.toMatch(/Accepted/);
  });
  it('the strip has a text alternative: a summary and the days that are not plain data', () => {
    const h = html(StripCalendar, { answer: Q(), today: '2026-12-13' });
    const t = text(h);
    expect(t).toContain('7 days: 4 with figures, 1 estimated in part, 1 without figures, today so far.');
    expect(t).toContain('10 December 2026: no figures, figures lost.');
    expect(h).toContain('data-kind="gap"');
  });
});
