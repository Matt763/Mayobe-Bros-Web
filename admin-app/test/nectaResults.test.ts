import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { asLinks, asNecta, asPicture, announce, attention, checkLine, checksLine, errorLine, figures, foundLine, googleText, labelProblems, lasts, missingLine, NECTA_TEXT, pastState, share, stageLine, stages, tidyLabel, trail, when, working, type NectaState, moving } from '../src/renderer/lib/nectaResults';
import { fitsLabel, LABEL_RULES } from '../src/shared/nectaLabel';
import { LIMITS, okAbout, okName, suggestLabel } from '@site/results-exams.mjs';
import { render } from 'svelte/server';
import FoundCard from '../src/renderer/screens/necta/Found.svelte';

const TZ = 'Africa/Dar_es_Salaam';
const NOW = Date.parse('2026-12-25T12:00:00Z'); // 15:00 there
const MIN = 60_000;
const RESULT = {
  hash: 'a'.repeat(64), title: 'NECTA CSEE RESULTS 2026', description: 'Form Four results.', address: 'https://mayobebros.com/post/educational/necta-csee-results-2026/',
  checks: [{ name: 'Number of schools', ok: true, warn: false, text: '6,700 schools.' }], now: { schools: 6700, pupils: 610_000, pass: 0.891 }, last: { year: 2025, schools: 6512, pupils: 595_000, pass: 0.92 }, opened: false, preview: null,
};
const RUN = { id: 4, exam: 'csee-2026', name: 'CSEE 2026', state: 'downloading', note: '', ask: '', total: 20977, done: 8214, missing: 0, minutesLeft: 212, waiting: false, startedAt: NOW - 60 * MIN, updatedAt: NOW, steps: [{ state: 'downloading', at: NOW - 60 * MIN }], report: false, result: null };
const raw = (o: object = {}) => ({ now: NOW, check: { at: NOW - 5 * MIN, ok: true, running: false, note: '', auto: true }, found: [], ignored: [], run: null, history: [], publishing: false, ...o });
const st = (o: object = {}) => asNecta(raw(o)) as NectaState;
const run = (o: object = {}) => st({ run: { ...RUN, ...o } }).run!;
const FOUND = { exam: 'csee-2026', name: 'CSEE 2026', schools: 6700, guess: true, minutes: 125, supported: true, label: null };
const NEW = { exam: 'gatce-2026', name: 'GATCE 2026', schools: 64, guess: false, minutes: 28, supported: false, label: { title: 'NECTA GATCE Results', ...suggestLabel('gatce', 'dsee') } };

describe('reading the answer', () => {
  it('takes what was agreed', () => {
    expect(st({ found: [FOUND], run: { ...RUN, state: 'ready to preview', result: RESULT } })).toMatchObject({ found: [FOUND], run: { id: 4, result: { opened: false, last: { year: 2025 } } } });
  });
  it('refuses what is not an answer, and an answer whose run cannot be read', () => {
    for (const bad of [null, 5, 'x', [], {}, raw({ now: 'x' }), raw({ check: null }), raw({ found: 'x' }), raw({ run: { ...RUN, state: 'exploded' } }), raw({ run: { ...RUN, id: -1 } })]) expect(asNecta(bad)).toBeNull();
  });
  it('leaves out a damaged entry and cleans the text', () => {
    const s = st({ found: [FOUND, { exam: '../x' }, null, { exam: 'gatce-2026', name: 'GAT\u202eCE 2026' }], history: [{ id: 1, exam: 'ftna-2026', at: NOW, state: 'live', url: 'https://evil.example/' }, { id: 2 }] });
    expect(s.found.map((f) => f.name)).toEqual(['CSEE 2026', 'GATCE 2026']);
    expect(s.found[1]).toMatchObject({ schools: null, minutes: null, supported: false });
    expect(s.history).toEqual([{ id: 1, exam: 'ftna-2026', name: 'FTNA 2026', at: NOW, state: 'live', url: null, minutes: 0, schools: 0, note: '' }]);
  });
  it('the label an exam still needs: read when it is there, null from an older server and beside a supported exam', () => {
    const label = (f: object) => st({ found: [{ ...NEW, ...f }] }).found[0].label;
    expect(label({})).toEqual(NEW.label);
    expect(label({ label: { ...NEW.label, name: '' } })).toMatchObject({ name: '' }); // the server does not know the exam's name
    for (const none of [undefined, null, 'x', {}, { name: 'x', about: 'y' }]) expect(label({ label: none })).toBeNull();
    expect(label({ supported: true })).toBeNull();
    expect(st({ ignored: [NEW] }).ignored[0].label).toEqual(NEW.label);
  });
  it('the label a run will add', () => {
    const label = (l: unknown) => run({ state: 'ready to preview', result: { ...RESULT, label: l } }).result!.label;
    expect(label({ title: 'NECTA GATCE Results', name: 'Grade A', about: 'Results of colleges.', address: 'https://mayobebros.com/category/educational/results/gatce/' })).toEqual({ title: 'NECTA GATCE Results', about: 'Results of colleges.', address: 'https://mayobebros.com/category/educational/results/gatce/' });
    for (const none of [undefined, null, 5, {}]) expect(label(none)).toBeNull();
  });
  it('pictures are WebP, JPEG or PNG as base64 and nothing else', () => {
    expect(asPicture({ type: 'image/webp', data: 'AAAA' })).toBe('data:image/webp;base64,AAAA');
    for (const bad of [{ type: 'image/svg+xml', data: 'AAAA' }, { type: 'image/webp', data: '<svg' }, { type: 'image/webp', data: '' }, null]) expect(asPicture(bad)).toBeNull();
    expect(asLinks({ url: 'u', school: 's', until: 5 })).toEqual({ url: 'u', school: 's', until: 5 });
    expect(asLinks({ url: 'u' })).toBeNull();
  });
});

describe('times', () => {
  it('are told from the server\'s now', () => {
    expect(when(NOW - 55 * MIN, NOW, TZ)).toBe('today at 14:05');
    expect(when(NOW - 24 * 60 * MIN, NOW, TZ)).toBe('yesterday at 15:00');
    expect(when(Date.parse('2026-11-03T06:00:00Z'), NOW, TZ)).toBe('on 3 November at 09:00');
    expect(when(Date.parse('2025-11-03T06:00:00Z'), NOW, TZ)).toBe('on 3 November 2025 at 09:00');
  });
  it('lasts', () => {
    expect([0, 1, 42, 60, 212, 356, 59.6, 119].map(lasts)).toEqual(['less than a minute', '1 min', '42 min', '1 h', '3 h 30 min', '5 h 55 min', '1 h', '2 h']);
  });
});

describe('the line of the check', () => {
  it('says when, and what came of it', () => {
    const c = (o: object, s: object = {}) => checkLine(st({ check: { at: NOW - 55 * MIN, ok: true, running: false, note: '', auto: true, ...o }, ...s }), TZ);
    expect(c({})).toBe('Last checked today at 14:05. Nothing new.');
    expect(c({}, { found: [FOUND] })).toBe('Last checked today at 14:05. New results are out.');
    expect(c({}, { run: RUN })).toBe('Last checked today at 14:05. Nothing else is new.');
    expect(c({ ok: false, note: 'NECTA’s website did not answer' })).toBe('Last checked today at 14:05. NECTA’s website did not answer.');
    expect(c({ ok: false })).toContain('NECTA did not answer');
    expect(c({ at: null })).toBe('NECTA has not been checked yet.');
    expect(c({ running: true })).toBe('Looking at NECTA’s website now.');
  });
  it('found: how many schools, whether that is last year\'s number, how long', () => {
    const f = (o: object) => foundLine(st({ found: [{ ...FOUND, ...o }] }).found[0]);
    expect(f({})).toBe('About 6,700 schools, as last year. The work takes about 2 h 5 min.');
    expect(f({ guess: false, minutes: null })).toBe('6,700 schools.');
    expect(f({ schools: null, minutes: null })).toBe('The number of schools is not known yet.');
    expect(f({ supported: false })).toBe('Not supported yet. The app cannot read this exam’s pages.');
    expect(foundLine(st({ found: [NEW] }).found[0])).toBe('64 schools. The work takes about 28 min.');
  });
});

describe('the form of a new label', () => {
  const NAMES = ['Grade A Teachers Certificate Examination', 'Teachers’ Exam (A), No. 2 & 3/4 - B', "Teacher's exam", 'Gatce', 'Eight ab', 'a'.repeat(90), 'a'.repeat(91), '1 Grade Examination', '(Grade) Examination', 'Grade: Examination', 'Grade <b> Examination', 'Grade – Examination', 'Shule ya Mtihani é', ''];
  const ABOUTS = [NEW.label.about, 'x'.repeat(39), 'x'.repeat(40), 'x'.repeat(180), 'x'.repeat(181), `2026: results; of ${'x'.repeat(40)}`, `(results) ${'x'.repeat(40)}`, `“results” ${'x'.repeat(40)}`, ''];
  it('takes exactly what the server takes', () => {
    expect([LABEL_RULES.name.min, LABEL_RULES.name.max, LABEL_RULES.about.min, LABEL_RULES.about.max]).toEqual([...LIMITS.name, ...LIMITS.about]);
    const spaced = (l: string[]) => [...l, ...l.flatMap((v) => [` ${v}`, `${v} `, v.replace(' ', '  '), v.replace(' ', '\n')])];
    for (const v of spaced(NAMES)) expect(fitsLabel('name', v), v).toBe(okName(v));
    for (const v of spaced(ABOUTS)) expect(fitsLabel('about', v), v).toBe(okAbout(v));
    // every sign of a keyboard, in the middle and at the start
    for (let c = 32; c < 127; c++) for (const v of [`Grade ${String.fromCharCode(c)}x Examination of the teachers in colleges`, `${String.fromCharCode(c)}Grade Examination of the teachers in colleges`]) expect([fitsLabel('name', v), fitsLabel('about', v)], v).toEqual([okName(v), okAbout(v)]);
  });
  it('says at the field what is wrong, and nothing when the server will take it', () => {
    for (const v of NAMES) expect(labelProblems(v, NEW.label.about).name === '', v).toBe(okName(tidyLabel(v)));
    for (const v of ABOUTS) expect(labelProblems(NEW.label.name, v).about === '', v).toBe(okAbout(tidyLabel(v)));
    const name = (v: string) => labelProblems(v, NEW.label.about).name;
    expect(name('  ')).toBe('Write the full name of the exam.');
    expect(name('Gatce')).toBe('Write at least 8 characters.');
    expect(name('a'.repeat(95))).toBe('Use at most 90 characters. This has 95.');
    expect(name('1 Grade Examination')).toBe('Begin with a letter.');
    expect(name('Grade 😀 Examination')).toMatch(/^“😀” cannot be used here\./);
    expect(labelProblems('Grade A Examination', '').about).toBe('Write what readers find under this label.');
  });
  it('double spaces, line breaks and spaces at the ends are put right without a word', () => {
    expect(tidyLabel('  Grade A \n Teachers\u00a0 Examination\u200b ')).toBe('Grade A Teachers Examination');
  });

  const card = (found: object, props: object = {}) => (render as unknown as (c: unknown, o: object) => { body: string })(FoundCard, { props: { found: st({ found: [found] }).found[0], main: true, blockedBy: null, refused: '', busy: false, onCreate() {}, onAdd() {}, onIgnore() {}, ...props } }).body;
  it('is open and filled in on the main card, and one press away on the others', () => {
    const main = card(NEW);
    expect(main).toContain('The website has no GATCE label under Results yet.');
    expect(main).toContain('NECTA GATCE Results');
    expect(main).toContain('value="Grade A Teachers Certificate Examination"');
    expect(main).toMatch(/<textarea[^>]*>Grade A Teachers Certificate Examination \(GATCE\) results of teachers’ colleges/);
    expect(main).toContain('Add the label and create the post');
    expect(main).not.toContain('is written on NECTA');
    const other = card(NEW, { main: false });
    expect(other).not.toContain('<form');
    expect(other).toContain('aria-label="Add the label: GATCE 2026"');
  });
  it('an exam whose name the server does not know: an empty field that says where the name is', () => {
    const out = card({ ...NEW, label: { ...NEW.label, name: '' } });
    expect(out).toContain('The full name is written on NECTA’s website.');
    expect(out).toMatch(/<input[^>]*value=""[^>]*aria-describedby="[^"]+-name-hint"/);
  });
  it('waits for another exam as Create the post does', () => {
    for (const main of [true, false]) {
      const out = card(NEW, { main, blockedBy: 'CSEE 2026' });
      expect(out).toContain('One exam at a time: CSEE 2026 comes first.');
      expect(out).toMatch(/<button[^>]*class="[^"]*\boff\b[^"]*"[^>]*aria-disabled="true"[^>]*aria-describedby="[^"]+-why"/);
    }
  });
  it('an exam that cannot be read has no form and no button but Ignore', () => {
    const out = card({ ...NEW, label: null });
    expect(out.match(/<button/g)).toHaveLength(1);
    expect(out).toContain('Not supported yet.');
  });
});

describe('the stages', () => {
  it('the owner\'s own sentence', () => {
    expect(stageLine(run())).toBe('8,214 of 20,977 schools. About 3 h 30 min left.');
    expect(share(run())!.done / share(run())!.total).toBeCloseTo(0.3916, 3);
    expect(stageLine(run({ total: 0, done: 0, minutesLeft: null }))).toBe('Reading NECTA’s list of schools.');
    expect(stageLine(run({ waiting: true, minutesLeft: 7 }))).toMatch(/second time.*About 7 min left\.$/);
    expect(stageLine(run({ minutesLeft: 0 }))).toContain('Less than a minute left.');
    expect(stageLine(run({ state: 'paused' }))).toBe('8,214 of 20,977 schools.');
    expect(missingLine(run({ missing: 1 }))).toBe('1 page is blank or missing at NECTA so far.');
    expect(missingLine(run())).toBe('');
  });
  it('say what is done, what is now and what comes', () => {
    const s = stages(run({ state: 'preparing', steps: [{ state: 'downloading', at: 1 }, { state: 'needs attention', at: 2 }, { state: 'downloading', at: 3 }, { state: 'checking', at: 9 }, { state: 'preparing', at: 12 }] }));
    expect(s.map((x) => x.status)).toEqual(['done', 'done', 'now', 'next', 'next', 'next']);
    expect(s.map((x) => x.at)).toEqual([9, 12, null, null, null, null]);
    expect(s[0].label).toBe('Downloaded');
    expect(stages(run({ state: 'live' })).every((x) => x.status === 'done')).toBe(true);
  });
  it('a stop is shown at the stage it happened in', () => {
    const s = stages(run({ state: 'needs attention', steps: [{ state: 'downloading', at: 1 }, { state: 'checking', at: 2 }, { state: 'needs attention', at: 3 }] }));
    expect(s.map((x) => x.status)).toEqual(['done', 'stopped', 'next', 'next', 'next', 'next']);
    expect(stages(run({ state: 'paused', steps: [] }))[0].status).toBe('stopped');
  });
  it('asks fast only while something works', () => {
    expect(working(null)).toBe(false);
    expect(['downloading', 'checking', 'preparing', 'making the post', 'publishing'].every((state) => working(run({ state })))).toBe(true);
    expect(['paused', 'needs attention', 'ready to preview', 'live'].some((state) => working(run({ state })))).toBe(false);
  });
});

describe('needs attention', () => {
  it('each kind says what it means and what to press', () => {
    const a = (o: object) => attention(run({ state: 'needs attention', total: 7900, ...o }));
    expect(a({ ask: 'number' }).press).toContain('If 7,900 schools is right, go on.');
    expect(a({ ask: 'pages' }).press).toMatch(/^Try again later/);
    expect(a({ ask: 'pages', report: true }).press).toMatch(/^Give the report to Claude/);
    expect(a({}).means).toContain('Nothing has been published');
    expect(a({ steps: [{ state: 'publishing', at: 1 }] }).means).not.toContain('Nothing has been published');
  });
});

describe('the result', () => {
  const r = run({ state: 'ready to preview', result: RESULT }).result!;
  it('this year beside last year', () => {
    expect(figures(r)).toEqual([
      { label: 'Schools', now: '6,700', last: '6,512', change: '+188' },
      { label: 'Pupils', now: '610,000', last: '595,000', change: '+15,000' },
      { label: 'Pass rate', now: '89.1%', last: '92.0%', change: '−2.9 points' },
    ]);
    expect(figures({ ...r, last: null }).map((x) => x.change)).toEqual(['', '', '']);
    expect(figures({ ...r, now: { ...r.now, pass: null } })[2]).toEqual({ label: 'Pass rate', now: 'Not known', last: '92.0%', change: '' });
  });
  it('as Google shows it', () => {
    expect(trail(r.address)).toBe('mayobebros.com › post › educational › necta-csee-results-2026');
    expect(googleText('short')).toBe('short');
    const long = googleText('word '.repeat(60).trim());
    expect(long.length).toBeLessThanOrEqual(162);
    expect(long).toMatch(/word …$/);
  });
  it('the checks in one line', () => {
    const c = (ok: boolean, warn = false) => ({ name: 'n', ok, warn, text: '' });
    expect(checksLine([c(true), c(true)])).toBe('All 2 checks passed');
    expect(checksLine([c(true), c(true, true)])).toBe('Every check passed. One is worth reading.');
    expect(checksLine([c(true), c(false)])).toBe('1 check did not pass');
  });
  it('the history\'s words', () => {
    expect(pastState('live')).toEqual({ word: 'Live', live: true });
    expect(pastState('taken off')).toEqual({ word: 'Taken off', live: false });
    expect(pastState('')).toEqual({ word: 'Ended', live: false });
  });
});

describe('what a screen reader hears', () => {
  it('nothing for a poll that only counted further', () => {
    expect(announce(st({ run: RUN }), st({ run: { ...RUN, done: 9000, minutesLeft: 190, updatedAt: NOW + 1 } }))).toBe('');
    expect(announce(null, st({ found: [FOUND] }))).toBe('');
    const was = (state: string) => st({ history: [{ id: 9, exam: 'csee-2026', name: 'CSEE 2026', state, at: NOW, minutes: 5, schools: 10, url: null }] });
    expect(announce(was('live'), was('taken off'))).toBe('CSEE 2026 is off the site.');
    expect(announce(was('taken off'), was('taken off'))).toBe('');
  });
  it('each change once', () => {
    expect(announce(st(), st({ run: RUN }))).toBe('CSEE 2026: Downloading.');
    expect(announce(st({ run: RUN }), st({ run: { ...RUN, state: 'needs attention', note: 'The list is empty' } }))).toBe('CSEE 2026 needs your attention. The list is empty.');
    expect(announce(st({ run: RUN }), st({ run: { ...RUN, state: 'ready to preview', result: RESULT } }))).toBe('The preview of CSEE 2026 is ready.');
    expect(announce(st({ run: { ...RUN, state: 'publishing' } }), st({ history: [{ id: 4, exam: 'csee-2026', at: NOW, state: 'live' }] }))).toBe('CSEE 2026 is live.');
    expect(announce(st(), st({ found: [FOUND] }))).toBe('NECTA has published CSEE 2026 results.');
    expect(announce(st({ ignored: [FOUND] }), st({ found: [FOUND] }))).toBe('');
    const check = (running: boolean, at = NOW) => st({ check: { at, ok: true, running, note: '', auto: true } });
    expect(announce(check(true), check(false))).toMatch(/Nothing new\.$/);
    expect(announce(check(false, NOW - MIN), check(false))).toBe(''); // the quiet check looked: nobody asked
  });
});

describe('refusals', () => {
  it('every agreed error has a sentence of its own', () => {
    const say = (status: number, error: string, name = 'x') => errorLine({ status, error }, name);
    const all = [[409, 'download_running'], [409, 'check_running'], [429, 'rate_limited'], [404, 'not_found'], [409, 'run_active'], [409, 'not_supported'], [409, 'not_now'], [503, 'publish_off'], [409, 'not_opened'], [409, 'changed']] as const;
    expect(new Set(all.map(([s, e]) => say(s, e))).size).toBe(all.length);
    for (const [s, e] of all) expect(say(s, e)).not.toBe(NECTA_TEXT.loadFailed);
    expect(say(404, 'not_found', 'necta.get')).toBe(NECTA_TEXT.notYet);
    expect(say(500, 'constructor')).toBe(NECTA_TEXT.loadFailed);
    expect(say(0, 'timeout', 'necta.check')).toContain('slowly');
    expect(errorLine({ status: 429, error: 'rate_limited', retryAfter: 600 })).toBe('Checked too often. Try again in 10 min.');
    // a refused label: its texts, or an exam that got its label from another computer meanwhile
    expect(say(400, 'bad_request', 'necta.addLabel')).toBe('The server did not take the name or the description. Change them and try again.');
    expect(say(409, 'not_supported', 'necta.addLabel')).toBe(say(409, 'not_now'));
  });
  it('the words of the screen keep the app\'s rules (test/wording.test.ts reads them for the word it forbids)', () => {
    for (const f of ['lib/nectaResults.ts', 'screens/NectaResults.svelte', 'screens/necta/Found.svelte', 'screens/necta/LabelForm.svelte', 'screens/necta/Working.svelte', 'screens/necta/Ready.svelte', 'screens/necta/Past.svelte']) {
      const src = readFileSync(new URL(`../src/renderer/${f}`, import.meta.url), 'utf8').replace(/<style>[\s\S]*<\/style>|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/\b(?:sorry|please|official|partner|approved by|on behalf)\b|[a-z]!['"`<]/i);
    }
  });
});

describe('the card of a run that went live', () => {
  const st = (run: object | null, history: object[]) => ({ run, history }) as unknown as import('../src/renderer/lib/nectaResults').NectaState;
  const past = (state: string) => ({ id: 3, exam: 'csee-2026', state });
  it('comes after publishing, stays, and goes when the exam is taken off or other work starts', async () => {
    const { wentLive } = await import('../src/renderer/lib/nectaResults');
    const live = st(null, [past('live')]);
    const shown = wentLive(st({ id: 3, state: 'publishing' }, []), live, null);
    expect(shown).toMatchObject({ id: 3, state: 'live' });
    expect(wentLive(live, live, shown)).toMatchObject({ id: 3 });
    expect(wentLive(live, st(null, [past('taken off')]), shown)).toBeNull();
    expect(wentLive(live, st({ id: 4, state: 'downloading' }, [past('live')]), shown)).toBeNull();
    expect(wentLive(null, live, null)).toBeNull(); // live before the screen was opened
  });
});

describe('publishing', () => {
  const going = (o: object, r: object = {}) => run({ state: 'publishing', steps: [{ state: 'publishing', at: 1 }], publish: { step: 'files', done: 3000, total: 9000, trying: false, ...o }, ...r });
  it('shows the real step, and a bar only while files are sent', () => {
    expect(stageLine(going({}))).toBe('3,000 of 9,000 files sent.');
    expect(share(going({}))).toEqual({ of: 'Files sent', done: 3000, total: 9000 });
    expect(stageLine(going({ total: 0, done: 0 }))).toBe('Sending the school files.');
    expect(stageLine(going({ step: 'site' }))).toContain('is being built');
    expect(share(going({ step: 'site' }))).toBeNull();
    expect(stageLine(going({ step: 'check', trying: true }))).toContain('tries again by itself');
    expect(going({ step: 'nonsense' }).publish).toBeNull();
  });
  it('after a stop it says that a part may be public and what Cancel does', () => {
    const a = attention(going({ step: 'site' }, { state: 'needs attention' }));
    expect(a.means).toContain('may be on the website already');
    expect(a.press).toContain('Cancel takes back');
    expect(stageLine(going({ step: 'site' }, { state: 'needs attention' }))).toBe('');
  });
  it('the question names the size, the time and the older years', () => {
    const r = st({ run: { ...RUN, state: 'ready to preview', result: { ...RESULT, minutesToLive: 8, older: 40000 } } }).run!.result!;
    expect(NECTA_TEXT.publishText({ ...r, now: { ...r.now, schools: 6700 } })).toBe('6,700 schools go live on mayobebros.com. This takes about 8 min. The pages of the older years follow afterwards.');
    expect(NECTA_TEXT.publishText({ ...r, now: { ...r.now, schools: 1 }, minutesToLive: null, older: 0 })).toBe('1 school goes live on mayobebros.com.');
    expect(NECTA_TEXT.publishText({ ...r, minutesToLive: null, older: 0, label: { title: 'NECTA GATCE Results', about: '', address: '' } })).toBe('6,700 schools go live on mayobebros.com. The label NECTA GATCE Results is added under Results.');
  });
  it('taking off is followed closely and told at its end', () => {
    const h = (state: string) => st({ history: [{ id: 4, exam: 'csee-2026', at: NOW, state }] });
    expect([moving(h('taking off')), moving(h('live')), moving(null)]).toEqual([true, false, false]);
    expect(announce(h('taking off'), h('taken off'))).toBe('CSEE 2026 is off the site.');
  });
});

