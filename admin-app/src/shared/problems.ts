// What the app says when something outside the screens goes wrong: a window that stopped, a graphics fault, damaged app files,
// a computer with no secure password store, an unexpected error. Each problem has a title, what happened and what to do, in
// plain sentences (wording rules of test/wording.test.ts: no "Sorry", no "Please", no exclamation marks, never the word
// "code" except "QR code"). Pure data and functions: used by the main process (dialogs) and by the tests.

export type ProblemId =
  | 'window_crashed'
  | 'window_crash_loop'
  | 'out_of_memory'
  | 'graphics_failed'
  | 'app_files_damaged'
  | 'no_keyring'
  | 'unexpected';

/** What a button in the problem dialog does. */
export type ProblemAction = 'reload' | 'restart' | 'quit' | 'copy' | 'open_releases' | 'ok';

export interface Problem {
  title: string;
  /** What happened, and what is safe. */
  what: string;
  /** What to do, in order. */
  steps: readonly string[];
  /** The buttons, first is the default. */
  actions: readonly ProblemAction[];
}

export const RELEASES_URL = 'https://github.com/Matt763/Mayobe-Bros-Web/releases';

export const PROBLEMS: Readonly<Record<ProblemId, Problem>> = Object.freeze({
  window_crashed: {
    title: 'The window stopped working',
    what: 'The screen of the app crashed. Posts that were saved or autosaved are kept.',
    steps: ['Press Reload window to open it again.', 'If it stops again right away, press Quit and start the app again.'],
    actions: ['reload', 'quit', 'copy'],
  },
  window_crash_loop: {
    title: 'The window keeps stopping',
    what: 'The screen crashed several times in a short while, so the app will not reload it by itself again. Posts that were saved or autosaved are kept.',
    steps: [
      'Press Quit, then start the app again.',
      'If it still stops, restart the computer and close other programs first.',
      'If it keeps happening, copy the details and send them to the Administrator.',
    ],
    actions: ['quit', 'copy'],
  },
  out_of_memory: {
    title: 'The computer ran out of memory',
    what: 'The app was stopped because the computer had no memory left. Posts that were saved or autosaved are kept.',
    steps: ['Close other programs and browser tabs you do not need.', 'Press Reload window to open the app again.'],
    actions: ['reload', 'quit', 'copy'],
  },
  graphics_failed: {
    title: 'The graphics system stopped working',
    what: 'The part of the app that draws the screen failed. The next start uses safe graphics, which looks the same and may be a little slower.',
    steps: ['Press Restart to start the app in safe graphics mode.', 'If it keeps happening, update the graphics driver of this computer.'],
    actions: ['restart', 'quit', 'copy'],
  },
  app_files_damaged: {
    title: 'The app files are damaged or missing',
    what: 'The app could not open its own screen, so the install is incomplete or damaged. Nothing you wrote is lost: it is saved on the server.',
    steps: ['Press Open the download page and download the newest version of the app.', 'Install it over this one, then start it again.'],
    actions: ['open_releases', 'quit', 'copy'],
  },
  no_keyring: {
    title: 'This computer has no secure password store',
    what: 'The app can still be used, but it cannot stay signed in: you will sign in every time you open it. This notice shows once.',
    steps: [
      'To stay signed in, install a password store, for example on Ubuntu and Debian: sudo apt install gnome-keyring',
      'Then sign out of the computer, sign in again and start the app.',
    ],
    actions: ['ok', 'copy'],
  },
  unexpected: {
    title: 'Something unexpected went wrong',
    what: 'The app hit an error it did not plan for. Posts that were saved or autosaved are kept.',
    steps: ['Press Restart to open the app again.', 'If it happens again, copy the details and send them to the Administrator.'],
    actions: ['restart', 'quit', 'copy'],
  },
});

export const ACTION_LABEL: Readonly<Record<ProblemAction, string>> = Object.freeze({
  reload: 'Reload window',
  restart: 'Restart',
  quit: 'Quit',
  copy: 'Copy details',
  open_releases: 'Open the download page',
  ok: 'OK',
});

/** The message body of a problem: what happened, then the numbered steps. */
export function problemBody(p: Problem): string {
  return [p.what, '', ...p.steps.map((s, i) => `${i + 1}. ${s}`)].join('\n');
}

/** The problem for a render-process-gone reason from Electron. */
export function crashProblem(reason: string, recentCrashes: number): ProblemId {
  if (recentCrashes >= 3) return 'window_crash_loop';
  if (reason === 'oom') return 'out_of_memory';
  return 'window_crashed';
}

/** A line safe to write to the log or the clipboard: long token-like strings, e-mail addresses and the home folder are removed. */
export function redact(text: string, home?: string): string {
  let out = String(text);
  if (home && home.length > 1) out = out.split(home).join('~');
  out = out.replace(/[A-Za-z0-9_\-+/=]{32,}/g, '[removed]');
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[address removed]');
  // control characters (ANSI colours, bidi tricks) never reach a dialog or a file
  out = out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '');
  return out.length > 600 ? `${out.slice(0, 600)}...` : out;
}
