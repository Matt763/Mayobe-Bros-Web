// App updates in the window: the store that follows main's updater (src/main/updater.ts), the plain words for every state, and
// "Restart to update", which first lets an open editor save and asks before leaving text that could not be saved.
import { get, writable } from 'svelte/store';
import type { UpdateState } from '../../shared/ipc';
import { editorFlush } from './stores';
import { hasUnsavedPage } from './unsaved';
import { hasUnsaved } from './autosave';

export const updateState = writable<UpdateState | null>(null);
/** Versions whose banner the person closed this session (the Account card still shows them). */
export const dismissed = writable<ReadonlySet<string>>(new Set());
/** True while the "You have unsaved changes" question is open. */
export const restartAsk = writable(false);

export const UPDATE_TEXT = Object.freeze({
  unsaved: 'You have unsaved changes on this computer. Restarting now can lose them. Wait for them to save, or restart anyway.',
  unsavedTitle: 'Restart to update?',
  restartAnyway: 'Restart anyway',
  homePage: 'Download the new version',
});

export type UpdateAction = 'check' | 'download' | 'install' | 'later';
export type UpdateView = {
  headline: string;
  detail: string;
  /** Release notes (plain text), when the release has any. */
  notes: string;
  actions: { id: UpdateAction; label: string; primary: boolean }[];
  /** A wait is on: the buttons that would start another one are off. */
  busy: boolean;
  /** 0 to 100 while downloading, else null. */
  progress: number | null;
  tone: 'plain' | 'good' | 'warn';
  /** Where an install that cannot update itself gets the new version. */
  link: string | null;
};

const CHECK = { id: 'check', label: 'Check now', primary: false } as const;

/** "Last checked 14:05" in the person's own clock; empty before the first answer. */
export function checkedLine(ms: number | null, locale?: string): string {
  if (ms === null) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `Last checked ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}.`;
}

/** What the card and the banner say for a state. Every sentence is plain: no "Sorry", no "Please", no exclamation mark. */
export function updateView(s: UpdateState | null, locale?: string): UpdateView {
  const none: UpdateView = { headline: 'Updates', detail: '', notes: '', actions: [], busy: false, progress: null, tone: 'plain', link: null };
  if (!s) return { ...none, detail: 'Loading.', busy: true };
  switch (s.state) {
    case 'idle':
      return { ...none, headline: 'Not checked yet', detail: `This is version ${s.current}.`, actions: [{ ...CHECK, primary: true }] };
    case 'checking':
      return { ...none, headline: 'Checking for updates', detail: `This is version ${s.current}.`, busy: true };
    case 'none':
      return { ...none, headline: 'You have the latest version', detail: `Version ${s.current}. ${checkedLine(s.lastChecked, locale)}`.trim(), actions: [CHECK], tone: 'good' };
    case 'available':
      return {
        ...none,
        headline: `Version ${s.version} is available`,
        detail: `You have version ${s.current}. It downloads in the background and nothing changes until you restart.`,
        notes: s.notes ?? '',
        actions: [{ id: 'download', label: 'Download', primary: true }],
      };
    case 'downloading':
      return { ...none, headline: `Downloading version ${s.version}`, detail: `${s.percent}%`, busy: true, progress: s.percent };
    case 'verifying':
      return { ...none, headline: `Checking version ${s.version}`, detail: 'The download is checked against the Mayobe Bros signature.', busy: true, progress: 100 };
    case 'ready':
      return {
        ...none,
        headline: `Version ${s.version} is ready`,
        detail: s.notice ?? (s.onQuit ? 'It installs when you close the app.' : 'Restart the app to finish the update.'),
        actions: s.onQuit
          ? [{ id: 'install', label: 'Restart to update', primary: true }]
          : [{ id: 'install', label: 'Restart to update', primary: true }, { id: 'later', label: 'Install when I close the app', primary: false }],
        tone: 'good',
      };
    case 'error':
      return { ...none, headline: 'The update did not finish', detail: s.reason, actions: [{ ...CHECK, primary: true }], tone: 'warn' };
    case 'unsupported':
      return { ...none, headline: 'Updates are off for this install', detail: s.reason, link: s.url };
  }
}

/** The short line of the banner: null when none is due (or the person closed it for this version). */
export function bannerText(s: UpdateState | null, closed: ReadonlySet<string> = new Set()): { text: string; action: UpdateAction; label: string; version: string } | null {
  if (!s) return null;
  if (s.state === 'available' && !closed.has(s.version)) return { text: `Version ${s.version} is available.`, action: 'download', label: 'Download', version: s.version };
  if (s.state === 'ready' && !s.onQuit && !closed.has(s.version)) return { text: `Version ${s.version} is ready. Restart to update.`, action: 'install', label: 'Restart to update', version: s.version };
  return null;
}

interface Bridge {
  update: { state(): Promise<UpdateState> };
  on(event: 'app:update-state', cb: () => void): () => void;
}

/** Reads the state now and again every time main says it moved. Returns the stop function. */
export function watchUpdates(b: Bridge): () => void {
  const load = () => void b.update.state().then((s) => updateState.set(s), () => {});
  load();
  return b.on('app:update-state', load);
}

export function closeBanner(version: string): void {
  dismissed.update((d) => new Set([...d, version]));
}

interface Actions {
  update: { check(): Promise<UpdateState>; download(): Promise<UpdateState>; install(): Promise<UpdateState>; later(): Promise<UpdateState> };
}

/** One press on a button: the answer is the new state (the event follows, but the answer is never later than it). */
export async function runUpdate(b: Actions, action: UpdateAction): Promise<void> {
  try {
    if (action === 'install') {
      await requestRestart(b);
      return;
    }
    updateState.set(await b.update[action]());
  } catch {
    /* the next event or the next press brings the state */
  }
}

/** "Restart to update": an open editor saves first; when text is still waiting the person is asked (UPDATE_TEXT.unsaved). */
export async function requestRestart(b: Actions): Promise<void> {
  const flush = get(editorFlush);
  const saved = flush ? await flush().catch(() => false) : true;
  if (!saved || hasUnsaved() || hasUnsavedPage()) {
    restartAsk.set(true);
    return;
  }
  updateState.set(await b.update.install());
}

/** The answer to the question. Yes restarts at once. */
export async function answerRestart(b: Actions, yes: boolean): Promise<void> {
  restartAsk.set(false);
  if (yes) updateState.set(await b.update.install());
}
