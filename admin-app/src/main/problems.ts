// Tells the person, in plain words, what went wrong and what to do (src/shared/problems.ts has the words). Dependencies are passed
// in, so the tests run in plain Node. Nothing here sends anything anywhere: the details go to a log file on this computer and,
// only when the person presses Copy details, to the clipboard.
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { ACTION_LABEL, PROBLEMS, crashProblem, problemBody, redact, type ProblemAction, type ProblemId } from '../shared/problems';

export interface ProblemDeps {
  /** Shows a message box and answers the index of the pressed button. */
  show(opts: { title: string; message: string; detail: string; buttons: string[]; defaultId: number }): Promise<number>;
  log(line: string): void;
  copy(text: string): void;
  reload(): void;
  restart(): void;
  quit(): void;
  openReleases(): void;
  now(): number;
  version: string;
  platform: string;
  home?: string;
}

export interface Reporter {
  /** Shows the dialog for `id` (at most one at a time; the same problem is not shown again within a minute). */
  report(id: ProblemId, detail?: string): Promise<void>;
  /** A renderer crash: counts recent crashes and picks the dialog. */
  windowGone(reason: string): Promise<void>;
}

const CRASH_WINDOW_MS = 2 * 60_000;
const SAME_PROBLEM_MS = 60_000;

export function createReporter(d: ProblemDeps): Reporter {
  let open = false;
  const lastShown = new Map<ProblemId, number>();
  const crashes: number[] = [];

  async function report(id: ProblemId, detail = ''): Promise<void> {
    const clean = redact(detail, d.home);
    d.log(`${new Date(d.now()).toISOString()} ${id} ${clean}`);
    const t = d.now();
    const last = lastShown.get(id);
    if (open || (last !== undefined && t - last < SAME_PROBLEM_MS)) return;
    open = true;
    lastShown.set(id, t);
    try {
      const p = PROBLEMS[id];
      const buttons = p.actions.map((a) => ACTION_LABEL[a]);
      // Copy details keeps the dialog open: the person still has to choose what happens next
      for (;;) {
        const pick = await d.show({ title: 'Mayobe Bros Admin', message: p.title, detail: problemBody(p), buttons, defaultId: 0 });
        const action: ProblemAction | undefined = p.actions[pick];
        if (action === 'copy') {
          d.copy(`Mayobe Bros Admin ${d.version} (${d.platform})\n${id}\n${clean}`);
          continue;
        }
        if (action === 'reload') d.reload();
        else if (action === 'restart') d.restart();
        else if (action === 'quit') d.quit();
        else if (action === 'open_releases') d.openReleases();
        break;
      }
    } catch (e) {
      d.log(`${new Date(d.now()).toISOString()} reporter_failed ${redact(String((e as Error)?.message ?? e), d.home)}`);
    } finally {
      open = false;
    }
  }

  return {
    report,
    async windowGone(reason) {
      const t = d.now();
      crashes.push(t);
      while (crashes.length && t - crashes[0] > CRASH_WINDOW_MS) crashes.shift();
      if (reason === 'clean-exit') return; // a window closed on purpose
      await report(crashProblem(reason, crashes.length), `render-process-gone: ${reason}`);
    },
  };
}

// ---------- the log file ----------

const LOG_MAX = 200 * 1024;

/** Appends a line to the problems log, keeping it small (the old file is kept once as .old). Never throws. */
export function logLine(file: string, line: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file) && statSync(file).size > LOG_MAX) renameSync(file, `${file}.old`);
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    /* a log that cannot be written is not a reason to fail again */
  }
}

// ---------- safe graphics ----------
// A graphics fault writes a marker; the next start of the SAME version runs without hardware acceleration. A new version tries
// the normal way again, so a driver fix or an app fix is picked up by itself.

export function markSafeGraphics(file: string, version: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${version}\n`, { mode: 0o600 });
  } catch {
    /* nothing more to do */
  }
}

/** True when the marker holds this version. A marker of another version is removed. */
export function safeGraphicsOn(file: string, version: string): boolean {
  try {
    if (!existsSync(file)) return false;
    if (readFileSync(file, 'utf8').trim() === version) return true;
    rmSync(file, { force: true });
  } catch {
    /* treat an unreadable marker as absent */
  }
  return false;
}

// ---------- one-time notices ----------

/** True the first time for `file`, and records it, so a notice shows once. */
export function firstTime(file: string): boolean {
  try {
    if (existsSync(file)) return false;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${new Date().toISOString()}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false; // when it cannot be recorded, do not nag on every start
  }
}
