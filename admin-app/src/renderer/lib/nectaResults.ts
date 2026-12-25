// NECTA Results (screens/NectaResults.svelte): what the server answers, read defensively, and the sentences of the screen. Pure, so
// the tests run in Node. Times are counted from the answer's own `now`, never from this computer's clock, which can be wrong.
import { formatNumber, plainText, plural } from './format';
import { LABEL_RULES, type LabelText } from '../../shared/nectaLabel';

export const RUN_STATES = ['downloading', 'checking', 'preparing', 'making the post', 'ready to preview', 'publishing', 'live', 'paused', 'needs attention'] as const;
export type RunState = (typeof RUN_STATES)[number];
/** What the form of a new label begins with: its title is fixed; an empty name = the server does not know the exam's full name. */
export type NewLabel = { title: string; name: string; about: string };
/** `label`: the website has no label for this exam yet; with one it can be created. Null beside `supported: false`: nobody can read its pages. */
export type Found = { exam: string; name: string; schools: number | null; guess: boolean; minutes: number | null; supported: boolean; label: NewLabel | null };
export type Figures = { schools: number; pupils: number; pass: number | null };
export type Check = { name: string; ok: boolean; warn: boolean; text: string };
export type Result = {
  hash: string; title: string; description: string; address: string; checks: Check[];
  now: Figures; last: (Figures & { year: number }) | null; opened: boolean; preview: { until: number } | null;
  /** From Publish to live, as the server expects it. */
  minutesToLive: number | null; older: number;
  /** The label Publish adds with the post; null when the website has it. */
  label: { title: string; about: string; address: string } | null;
};
export type Publishing = { step: 'files' | 'post' | 'site' | 'check'; done: number; total: number; trying: boolean };
export type Run = {
  id: number; exam: string; name: string; state: RunState; note: string; ask: '' | 'number' | 'pages';
  total: number; done: number; missing: number; minutesLeft: number | null; waiting: boolean;
  startedAt: number; updatedAt: number; steps: { state: string; at: number }[]; report: boolean; result: Result | null;
  /** How far publishing is, also after it stopped; null before Publish. */
  publish: Publishing | null;
};
export type Past = { id: number; exam: string; name: string; state: string; at: number; minutes: number; schools: number; url: string | null; note: string };
export type CheckState = { at: number | null; ok: boolean; running: boolean; note: string; auto: boolean };
export type NectaState = { now: number; check: CheckState; found: Found[]; ignored: Found[]; run: Run | null; history: Past[]; publishing: boolean };
export type Links = { url: string; school: string; until: number };

// ---------- reading (by hand: zod in the page tries eval, which the app's content rules refuse) ----------
const EXAM = /^[a-z]{2,8}-\d{4}$/;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const count = (v: unknown): number => (whole(v) ? v : 0);
const minutes = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? plainText(v).slice(0, max) : '');
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const nameOf = (exam: string, name: unknown): string => text(name, 40) || exam.replace('-', ' ').toUpperCase();

function asLabel(v: unknown): NewLabel | null {
  const o = obj(v), title = text(o.title, 80);
  return title ? { title, name: text(o.name, 90), about: text(o.about, 180) } : null;
}
function asFound(v: unknown): Found | null {
  const o = obj(v);
  if (typeof o.exam !== 'string' || !EXAM.test(o.exam)) return null;
  return { exam: o.exam, name: nameOf(o.exam, o.name), schools: whole(o.schools) ? o.schools : null, guess: o.guess === true, minutes: minutes(o.minutes), supported: o.supported === true, label: o.supported === true ? null : asLabel(o.label) };
}
function asFigures(v: unknown): Figures | null {
  const o = obj(v);
  if (!whole(o.schools) || !whole(o.pupils)) return null;
  return { schools: o.schools, pupils: o.pupils, pass: typeof o.pass === 'number' && o.pass >= 0 && o.pass <= 1 ? o.pass : null };
}
function asResult(v: unknown): Result | null {
  const o = obj(v);
  const now = asFigures(o.now);
  if (!now || typeof o.hash !== 'string' || !o.hash) return null;
  const last = asFigures(o.last);
  const year = obj(o.last).year;
  const until = obj(o.preview).until;
  const label = asLabel(o.label);
  return {
    hash: o.hash.slice(0, 200), title: text(o.title, 300), description: text(o.description, 600), address: text(o.address, 300),
    checks: list(o.checks, 40).map(obj).filter((c) => typeof c.name === 'string').map((c) => ({ name: text(c.name, 80), ok: c.ok === true, warn: c.warn === true, text: text(c.text, 400) })),
    now, last: last && whole(year) ? { ...last, year } : null, opened: o.opened === true, preview: whole(until) ? { until } : null,
    minutesToLive: minutes(o.minutesToLive), older: count(o.older), label: label && { title: label.title, about: label.about, address: text(obj(o.label).address, 300) },
  };
}
function asPublishing(v: unknown): Publishing | null {
  const o = obj(v);
  const step = (['files', 'post', 'site', 'check'] as const).find((s) => s === o.step);
  return step ? { step, done: count(o.done), total: count(o.total), trying: o.trying === true } : null;
}
function asRun(v: unknown): Run | null {
  const o = obj(v);
  if (!whole(o.id) || o.id < 1 || typeof o.exam !== 'string' || !EXAM.test(o.exam) || !RUN_STATES.includes(o.state as RunState)) return null;
  return {
    id: o.id, exam: o.exam, name: nameOf(o.exam, o.name), state: o.state as RunState, note: text(o.note, 400), ask: o.ask === 'number' || o.ask === 'pages' ? o.ask : '',
    total: count(o.total), done: count(o.done), missing: count(o.missing), minutesLeft: minutes(o.minutesLeft), waiting: o.waiting === true,
    startedAt: count(o.startedAt), updatedAt: count(o.updatedAt), report: o.report === true, result: asResult(o.result), publish: asPublishing(o.publish),
    steps: list(o.steps, 200).map(obj).filter((s) => typeof s.state === 'string' && whole(s.at)).map((s) => ({ state: s.state as string, at: s.at as number })),
  };
}
const SITE = 'https://mayobebros.com/';
function asPast(v: unknown): Past | null {
  const o = obj(v);
  if (!whole(o.id) || typeof o.exam !== 'string' || !EXAM.test(o.exam) || !whole(o.at)) return null;
  const url = typeof o.url === 'string' && o.url.startsWith(SITE) && o.url.length <= 300 && !/[\s\\]/.test(o.url) ? o.url : null;
  return { id: o.id, exam: o.exam, name: nameOf(o.exam, o.name), state: text(o.state, 40), at: o.at, minutes: minutes(o.minutes) ?? 0, schools: count(o.schools), url, note: text(o.note, 300) };
}

/** The server's answer, or null when it is not one. A damaged entry of a list is left out; a run that cannot be read refuses the whole
 * answer (a screen that hid a run would offer to start another). */
export function asNecta(data: unknown): NectaState | null {
  const o = obj(data);
  const c = obj(o.check);
  if (!whole(o.now) || typeof c.running !== 'boolean' || !Array.isArray(o.found)) return null;
  const run = o.run == null ? null : asRun(o.run);
  if (o.run != null && !run) return null;
  const some = <T>(v: unknown, read: (x: unknown) => T | null) => list(v, 50).map(read).filter((x): x is NonNullable<typeof x> => x !== null) as T[];
  return {
    now: o.now, run, publishing: o.publishing === true,
    check: { at: whole(c.at) ? c.at : null, ok: c.ok === true, running: c.running, note: text(c.note, 300), auto: c.auto === true },
    found: some(o.found, asFound), ignored: some(o.ignored, asFound), history: some(o.history, asPast),
  };
}

/** The two private addresses of a preview. Main checks them again before it opens one (main/nectaPreview.ts). */
export function asLinks(data: unknown): Links | null {
  const { url, school, until } = obj(data);
  return typeof url === 'string' && url && typeof school === 'string' && whole(until) ? { url, school, until } : null;
}
/** A picture of the result as an address an <img> can show, or null. */
export function asPicture(data: unknown): string | null {
  const o = obj(data);
  if (typeof o.type !== 'string' || !/^image\/(?:webp|jpeg|png)$/.test(o.type)) return null;
  if (typeof o.data !== 'string' || !o.data || o.data.length > 2_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.data)) return null;
  return `data:${o.type};base64,${o.data}`;
}

// ---------- times and numbers in words ----------
/** "3 h 30 min": an hour or more goes to the nearest 5 minutes (it is an estimate). */
export function lasts(min: number): string {
  if (min < 1) return 'less than a minute';
  const m = min >= 60 ? Math.round(min / 5) * 5 : Math.round(min);
  const h = Math.floor(m / 60);
  return [h ? `${h} h` : '', m % 60 ? `${m % 60} min` : ''].filter(Boolean).join(' ');
}
/** "today at 14:05", "yesterday at 09:00", "on 3 November at 09:00": told from the server's `now`. */
export function when(at: number, now: number, timeZone?: string): string {
  const day = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  if (day(at) === day(now)) return `today at ${time}`;
  if (day(at) === day(now - 86_400_000)) return `yesterday at ${time}`;
  const sameYear = day(at).slice(0, 4) === day(now).slice(0, 4);
  return `on ${new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) }).format(at)} at ${time}`;
}
/** A day for the history: "25 Dec 2026". */
export const dayOf = (at: number, timeZone?: string): string => new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(at);
const sentence = (s: string) => (s && !/[.?]$/.test(s) ? `${s}.` : s);
const schoolsText = (n: number) => plural(n, 'school', 'schools');

// ---------- the sentences ----------
/** The one line beside the button. */
export function checkLine(s: NectaState, timeZone?: string): string {
  if (s.check.running) return 'Looking at NECTA’s website now.';
  if (s.check.at === null) return 'NECTA has not been checked yet.';
  const at = `Last checked ${when(s.check.at, s.now, timeZone)}.`;
  if (!s.check.ok) return `${at} ${sentence(s.check.note) || 'NECTA did not answer. Try again later.'}`;
  return `${at} ${s.found.length ? 'New results are out.' : s.run ? 'Nothing else is new.' : 'Nothing new.'}`;
}

export const foundTitle = (f: Found): string => `NECTA has published ${f.name} results`;
/** How big the work is: "About 6,700 schools, as last year. The work takes about 2 h." */
export function foundLine(f: Found): string {
  if (!f.supported && !f.label) return 'Not supported yet. The app cannot read this exam’s pages.';
  const n = f.schools === null ? '' : f.guess ? `About ${schoolsText(f.schools)}, as last year.` : `${schoolsText(f.schools)}.`;
  const t = f.minutes === null ? '' : `The work takes about ${lasts(f.minutes)}.`;
  return [n, t].filter(Boolean).join(' ') || 'The number of schools is not known yet.';
}

// ---------- the form of a new label ----------
/** What is sent: spaces in a row, line breaks and signs nobody sees are put right without a word. */
export const tidyLabel = (v: string): string => plainText(v).replace(/\s+/g, ' ').trim();
function labelProblem(which: LabelText, value: string): string {
  const v = tidyLabel(value);
  const r = LABEL_RULES[which];
  const odd = r.other.exec(v)?.[0];
  if (!v) return which === 'name' ? 'Write the full name of the exam.' : 'Write what readers find under this label.';
  if (odd) return `“${odd}” cannot be used here. Letters, digits, spaces and ${which === 'name' ? '( ) , . & / - ’' : '( ) , . : ; & / - ’'} can.`;
  if (!r.first.test(v)) return which === 'name' ? 'Begin with a letter.' : 'Begin with a letter or a digit.';
  if (v.length < r.min) return `Write at least ${r.min} characters.`;
  return v.length > r.max ? `Use at most ${r.max} characters. This has ${v.length}.` : '';
}
/** What is wrong with each text, '' when the server will take it (it checks again). */
export const labelProblems = (name: string, about: string) => ({ name: labelProblem('name', name), about: labelProblem('about', about) });

const STAGES = [
  { state: 'downloading', now: 'Downloading', done: 'Downloaded', next: 'Download' },
  { state: 'checking', now: 'Checking the results', done: 'Checked', next: 'Check the results' },
  { state: 'preparing', now: 'Preparing the school pages', done: 'School pages prepared', next: 'Prepare the school pages' },
  { state: 'making the post', now: 'Making the post and its cover', done: 'Post and cover made', next: 'Make the post and its cover' },
  { state: 'ready to preview', now: 'Ready for you to look at', done: 'Looked at by you', next: 'You look at the preview' },
  { state: 'publishing', now: 'Going live', done: 'Live', next: 'Go live' },
] as const;
export type Stage = { state: string; label: string; status: 'done' | 'now' | 'stopped' | 'next'; at: number | null };

/** The stage the run is in, or the one it stopped in (paused, needs attention). */
export function stageOf(run: Run): string {
  if (STAGES.some((s) => s.state === run.state)) return run.state;
  if (run.state === 'live') return 'live';
  return run.steps.filter((s) => STAGES.some((x) => x.state === s.state)).at(-1)?.state ?? 'downloading';
}
/** The whole way as a short list: what is done (and since when), where it is, what comes. */
export function stages(run: Run): Stage[] {
  const here = run.state === 'live' ? STAGES.length : STAGES.findIndex((s) => s.state === stageOf(run));
  const stopped = run.state === 'paused' || run.state === 'needs attention';
  return STAGES.map((s, i) => {
    const status = i < here ? 'done' : i > here ? 'next' : stopped ? 'stopped' : 'now';
    // a stage is done when the next one begins (the last time it began: a run can go back to the download)
    const after = i < here ? (run.steps.filter((x) => x.state === (STAGES[i + 1]?.state ?? 'live')).at(-1)?.at ?? null) : null;
    return { state: s.state, label: status === 'done' ? s.done : status === 'next' ? s.next : s.now, status, at: after };
  });
}

/** Where publishing is, in the order it happens. `going`: false after a stop. */
function publishLine(p: Publishing, going: boolean): string {
  const line = {
    files: p.total ? `${formatNumber(p.done)} of ${plural(p.total, 'file', 'files')} sent.` : 'Sending the school files.',
    post: 'Adding the post to the website.',
    site: 'The website is being built with the new post. This takes a few minutes.',
    check: 'Looking at the live pages, as a reader does.',
  }[p.step];
  if (!going) return '';
  return p.trying ? `${line} Something did not answer, so it tries again by itself.` : line;
}

/** What the current stage says under its name; '' when its name says enough. */
export function stageLine(run: Run): string {
  const stage = stageOf(run);
  const left = run.minutesLeft === null || run.state === 'paused' || run.state === 'needs attention' ? '' : run.minutesLeft < 1 ? 'Less than a minute left.' : `About ${lasts(run.minutesLeft)} left.`;
  if (stage === 'publishing' && run.publish) return publishLine(run.publish, run.state === 'publishing');
  if (stage !== 'downloading') return left;
  if (run.waiting) return ['The list of schools is read a second time, ten minutes after the first, to be sure NECTA has finished it.', left].filter(Boolean).join(' ');
  if (!run.total) return 'Reading NECTA’s list of schools.';
  return [`${formatNumber(run.done)} of ${schoolsText(run.total)}.`, left].filter(Boolean).join(' ');
}
export const missingLine = (run: Run): string => (run.missing ? `${plural(run.missing, 'page is', 'pages are')} blank or missing at NECTA so far.` : '');
/** The part of the download, or of the sending, that is done; null when there is nothing to measure. */
export function share(run: Run): { of: string; done: number; total: number } | null {
  const stage = stageOf(run);
  if (stage === 'downloading' && run.total > 0) return { of: 'Schools downloaded', done: Math.min(run.done, run.total), total: run.total };
  if (stage === 'publishing' && run.publish?.step === 'files' && run.publish.total > 0) return { of: 'Files sent', done: Math.min(run.publish.done, run.publish.total), total: run.publish.total };
  return null;
}

/** Something on the server moves by itself: the screen asks more often. */
export const moving = (s: NectaState | null): boolean => !!s && (working(s.run) || s.check.running || s.history.some((h) => h.state === 'taking off'));
export const working = (run: Run | null): boolean => !!run && !['paused', 'needs attention', 'ready to preview', 'live'].includes(run.state);

/** Needs attention: what it means and what to press. What happened is the server's own sentence (run.note). */
export function attention(run: Run): { means: string; press: string } {
  const safe = stageOf(run) === 'publishing' ? 'Publishing stopped before the end, so a part may be on the website already.' : 'Nothing has been published, and what is downloaded is kept.';
  if (run.ask === 'number') return {
    means: `NECTA may still be adding schools, or the number may simply be right this year. ${safe}`,
    press: `Compare the number with NECTA’s website. If ${schoolsText(run.total)} is right, go on. If not, try again later.`,
  };
  if (run.report) return {
    means: `The program cannot go on by itself. ${safe}`,
    press: 'Give the report to Claude. When the program has been updated, try again.',
  };
  if (run.ask === 'pages') return { means: `Too many school pages are blank or missing. NECTA may still be adding them. ${safe}`, press: 'Try again later. Only the pages that are missing are asked for.' };
  if (stageOf(run) === 'publishing') return { means: safe, press: 'Try again goes on from where it stopped. Cancel takes back what was sent.' };
  return { means: safe, press: 'Try again goes on from where it stopped.' };
}

// ---------- the result ----------
export type FigureRow = { label: string; now: string; last: string; change: string };
const pct = (p: number | null): string => (p === null ? 'Not known' : `${(p * 100).toFixed(1)}%`);
const signed = (n: number, words: string): string => (n === 0 ? 'The same' : `${n > 0 ? '+' : '−'}${words}`);
export function figures(r: Result): FigureRow[] {
  const l = r.last;
  const row = (label: string, a: number, b: number | undefined): FigureRow => ({ label, now: formatNumber(a), last: b === undefined ? '' : formatNumber(b), change: b === undefined ? '' : signed(a - b, formatNumber(Math.abs(a - b))) });
  const points = l && l.pass !== null && r.now.pass !== null ? Math.round((r.now.pass - l.pass) * 1000) / 10 : null;
  return [
    row('Schools', r.now.schools, l?.schools),
    row('Pupils', r.now.pupils, l?.pupils),
    { label: 'Pass rate', now: pct(r.now.pass), last: l ? pct(l.pass) : '', change: points === null ? '' : signed(points, `${Math.abs(points).toFixed(1)} points`) },
  ];
}
/** Google shows about this much of a description. */
export const googleText = (s: string, max = 158): string => {
  const c = [...s];
  if (c.length <= max) return s;
  const cut = c.slice(0, max).join('');
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd()} …`;
};
/** "mayobebros.com › post › educational": the address as Google writes it. */
export function trail(address: string): string {
  try {
    const u = new URL(address, SITE);
    return [u.hostname.replace(/^www\./, ''), ...u.pathname.split('/').filter(Boolean)].join(' › ');
  } catch {
    return 'mayobebros.com';
  }
}
export const checksLine = (c: Check[]): string => {
  const warn = c.filter((x) => x.ok && x.warn).length;
  const bad = c.filter((x) => !x.ok).length;
  if (bad) return `${plural(bad, 'check', 'checks')} did not pass`;
  return warn ? `Every check passed. ${warn === 1 ? 'One is' : `${warn} are`} worth reading.` : `All ${c.length} checks passed`;
};

/** The end of a run in one word; `live`: its results are on the website now. */
export function pastState(state: string): { word: string; live: boolean } {
  return { word: state ? state[0].toUpperCase() + state.slice(1) : 'Ended', live: state === 'live' };
}

/** The run to celebrate as live while the screen is open: the one that was publishing a moment ago, until other work starts or it is
 * taken off the site. `kept`: the one shown so far. */
export function wentLive(before: NectaState | null, after: NectaState, kept: Past | null): Past | null {
  if (after.run) return null;
  const id = before?.run?.state === 'publishing' ? before.run.id : kept?.id;
  return after.history.find((h) => h.id === id && h.state === 'live') ?? null;
}

/** What a screen reader hears when an answer changes something that matters. Counts and the time left are never read out. */
export function announce(before: NectaState | null, after: NectaState): string {
  if (!before) return '';
  const out: string[] = [];
  const a = before.run;
  const b = after.run;
  if (b && (a?.id !== b.id || a.state !== b.state)) {
    if (b.state === 'needs attention') out.push(`${b.name} needs your attention. ${sentence(b.note)}`.trim());
    else if (b.state === 'ready to preview') out.push(`The preview of ${b.name} is ready.`);
    else if (b.state === 'live') out.push(`${b.name} is live.`);
    else if (b.state === 'paused') out.push(`${b.name} is paused.`);
    else out.push(`${b.name}: ${STAGES.find((s) => s.state === b.state)?.now ?? b.state}.`);
  } else if (a && !b) {
    const end = after.history.find((h) => h.id === a.id)?.state;
    out.push(end === 'live' ? `${a.name} is live.` : `${a.name} has ended.`);
  }
  for (const h of after.history) if (h.state === 'taken off' && before.history.some((x) => x.id === h.id && ['live', 'taking off'].includes(x.state))) out.push(`${h.name} is off the site.`);
  for (const f of after.found) if (![...before.found, ...before.ignored].some((x) => x.exam === f.exam) && a?.exam !== f.exam) out.push(`${foundTitle(f)}.`);
  if (before.check.running && !after.check.running && !out.length) out.push(checkLine(after));
  return out.join(' ');
}

export const NECTA_TEXT = Object.freeze({
  title: 'NECTA Results',
  subtitle: 'Find new exam results, prepare the post, look at it, then publish.',
  check: 'Check for new results',
  checking: 'Checking',
  auto: 'Check quietly every 3 hours',
  autoNote: 'It only tells you. It never starts the work.',
  create: 'Create the post',
  ignore: 'Ignore',
  noLabel: (f: Found) => `The website has no ${f.exam.split('-')[0].toUpperCase()} label under Results yet.`,
  openLabel: 'Add the label',
  addLabel: 'Add the label and create the post',
  labelTitle: 'Title of the label',
  labelName: 'Full name of the exam',
  labelNameHint: 'The full name is written on NECTA’s website.',
  labelAbout: 'Description of the label',
  labelLater: 'Nothing is on the website until you press Publish.',
  labelToo: 'Publish also adds this label under Results.',
  busyRun: (name: string) => `One exam at a time: ${name} comes first.`,
  goesOn: 'You can close the app. The work goes on.',
  pausedNote: 'Paused. Everything downloaded so far is kept.',
  pause: 'Pause',
  resume: 'Go on',
  retry: 'Try again',
  accept: 'The number is right, go on',
  cancel: 'Cancel',
  cancelTitle: (name: string) => `Stop the work on ${name}?`,
  cancelText: 'Everything downloaded so far is thrown away. Nothing has been published.',
  cancelSentTitle: (name: string) => `Take back ${name}?`,
  cancelSentText: 'Everything that was sent is taken off mayobebros.com again, and the post becomes a draft. To publish these results later, all the work is done again.',
  cancelSentYes: 'Take it back',
  cancelYes: 'Stop the work',
  cancelNo: 'Keep going',
  report: 'Copy report for Claude',
  reportCopied: 'Report copied. Paste it to Claude.',
  reportFailed: 'The report could not be copied. Try again.',
  openPreview: 'Open live preview',
  openSchool: 'Open a school page',
  preparingPreview: 'Preparing the preview. This can take a minute.',
  previewOpened: 'The preview opens in your browser.',
  previewFailed: 'The browser could not be opened. Try again.',
  notOpened: 'Publish is available after you have opened the live preview.',
  publishOff: 'Publishing is switched on in the next step. Until then nothing can go live.',
  publish: 'Publish',
  publishTitle: (name: string) => `Publish ${name}?`,
  publishText: (r: Result) => [
    `${schoolsText(r.now.schools)} ${r.now.schools === 1 ? 'goes' : 'go'} live on mayobebros.com.`,
    r.minutesToLive === null ? '' : `This takes about ${lasts(r.minutesToLive)}.`,
    r.label ? `The label ${r.label.title} is added under Results.` : '',
    r.older ? 'The pages of the older years follow afterwards.' : '',
  ].filter(Boolean).join(' '),
  publishNo: 'Not yet',
  liveText: (n: number) => (n ? `${schoolsText(n)} can be searched on mayobebros.com.` : 'The results are on mayobebros.com.'),
  cover: 'Try another cover',
  discard: 'Discard',
  discardTitle: (name: string) => `Discard ${name}?`,
  discardText: 'The prepared post is thrown away and its preview stops working. To publish these results later, all the work is done again.',
  discardNo: 'Keep it',
  view: 'View the post',
  takeOff: 'Take off the site',
  takeOffTitle: (name: string) => `Take ${name} off the site?`,
  takeOffText: 'The results and the school pages disappear from mayobebros.com, and the post becomes a draft. This takes a few minutes.',
  takeOffNo: 'Leave it live',
  restore: 'Bring back',
  loadFailed: 'Could not reach the server. Try again.',
  notYet: 'NECTA Results is not ready on the server yet.',
});

const ERRORS: Record<string, string> = {
  download_running: 'The download is asking NECTA now. Check again when it has finished.',
  check_running: 'A check is already running.',
  run_active: 'Another exam is being worked on. Finish or cancel it first.',
  taking_off: 'These results are being taken off the site. Try again in a few minutes.',
  not_supported: 'The app cannot read this exam’s pages yet.',
  not_found: 'That is not on the list any more.',
  not_now: 'It changed in the meantime. This is how it stands now.',
  publish_off: 'Publishing is switched on in the next step. Until then nothing can go live.',
  not_opened: 'Open the live preview first.',
  changed: 'The result changed after you looked at it. Open the live preview again.',
  too_large: 'The answer was too large to show.',
};
/** A refused or failed press as one sentence. `name`: the call, for the ones that take long. */
export function errorLine(r: { status: number; error: string; retryAfter?: unknown }, name = ''): string {
  if (r.status === 404 && name === 'necta.get') return NECTA_TEXT.notYet;
  if (r.status === 429) {
    const s = typeof r.retryAfter === 'number' && r.retryAfter > 0 ? r.retryAfter : 0;
    return `Checked too often. Try again ${s ? `in ${lasts(Math.max(1, Math.ceil(s / 60)))}` : 'in a few minutes'}.`;
  }
  if (name === 'necta.addLabel') {
    if (r.status === 400) return 'The server did not take the name or the description. Change them and try again.';
    if (r.error === 'not_supported') return ERRORS.not_now; // it needs no label any more, or can no longer be read: the list shows which
  }
  if (Object.hasOwn(ERRORS, r.error)) return ERRORS[r.error];
  if (r.status === 403) return 'Only the owner can use NECTA Results.';
  if (r.error === 'timeout') return name === 'necta.check' ? 'NECTA answers slowly. The result appears here when it comes.' : 'The server is taking long. This page shows how it stands.';
  return NECTA_TEXT.loadFailed;
}
