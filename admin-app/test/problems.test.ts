import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROBLEMS, ACTION_LABEL, problemBody, crashProblem, redact, type ProblemId } from '../src/shared/problems';
import { createReporter, logLine, markSafeGraphics, safeGraphicsOn, firstTime, type ProblemDeps } from '../src/main/problems';

const IDS = Object.keys(PROBLEMS) as ProblemId[];

describe('the problem catalog', () => {
  it('every problem says what happened, what to do, and has a way out', () => {
    for (const id of IDS) {
      const p = PROBLEMS[id];
      expect(p.title.length, id).toBeGreaterThan(8);
      expect(p.what.length, id).toBeGreaterThan(20);
      expect(p.steps.length, id).toBeGreaterThan(0);
      expect(p.actions.length, id).toBeGreaterThan(0);
      for (const a of p.actions) expect(ACTION_LABEL[a], `${id}/${a}`).toBeTruthy();
      // a dialog the person cannot get out of is a trap: there is always a button that ends or acknowledges it
      expect(p.actions.some((a) => a === 'quit' || a === 'ok' || a === 'restart' || a === 'reload'), id).toBe(true);
    }
  });

  it('keeps the wording rules: no "Sorry", no "Please", no exclamation mark, no "code"', () => {
    for (const id of IDS) {
      const p = PROBLEMS[id];
      const text = [p.title, p.what, ...p.steps, ...p.actions.map((a) => ACTION_LABEL[a])].join('\n');
      expect(text, id).not.toMatch(/sorry|please/i);
      expect(text, id).not.toContain('!');
      expect(text.replace(/QR code/g, ''), id).not.toMatch(/\bcodes?\b/i);
    }
  });

  it('numbers the steps in the message body', () => {
    const body = problemBody(PROBLEMS.window_crashed);
    expect(body).toContain('1. Press Reload window');
    expect(body).toContain('2. ');
  });

  it('a crash loop stops offering a reload', () => {
    expect(PROBLEMS.window_crash_loop.actions).not.toContain('reload');
    expect(crashProblem('crashed', 1)).toBe('window_crashed');
    expect(crashProblem('crashed', 3)).toBe('window_crash_loop');
    expect(crashProblem('oom', 1)).toBe('out_of_memory');
    expect(crashProblem('oom', 4)).toBe('window_crash_loop');
  });

  it('the keyring notice names the command to run', () => {
    expect(problemBody(PROBLEMS.no_keyring)).toContain('sudo apt install gnome-keyring');
  });
});

describe('redact', () => {
  it('removes token-like strings, addresses, control characters and the home folder', () => {
    const token = 'A'.repeat(43);
    const out = redact(`failed for /home/mclean/x with ${token} and a.b@example.com\u001b[31m‮`, '/home/mclean');
    expect(out).not.toContain(token);
    expect(out).not.toContain('a.b@example.com');
    expect(out).not.toContain('/home/mclean');
    expect(out).toContain('~/x');
    expect(out).not.toMatch(/[\u0000-\u0008\u001b‮]/);
  });
  it('cuts a very long text', () => {
    expect(redact('x '.repeat(1000)).length).toBeLessThanOrEqual(603);
  });
  it('does not touch an ordinary sentence', () => {
    expect(redact('render-process-gone: crashed')).toBe('render-process-gone: crashed');
  });
});

function setup(answers: number[]) {
  const shown: { message: string; detail: string; buttons: string[] }[] = [];
  const done: string[] = [];
  const logs: string[] = [];
  const copied: string[] = [];
  let t = 1_000_000;
  const deps: ProblemDeps = {
    show: async (o) => {
      shown.push({ message: o.message, detail: o.detail, buttons: o.buttons });
      return answers.shift() ?? 0;
    },
    log: (l) => logs.push(l),
    copy: (x) => copied.push(x),
    reload: () => done.push('reload'),
    restart: () => done.push('restart'),
    quit: () => done.push('quit'),
    openReleases: () => done.push('open_releases'),
    now: () => t,
    version: '9.9.9',
    platform: 'linux',
    home: '/home/someone',
  };
  return { deps, shown, done, logs, copied, tick: (ms: number) => (t += ms) };
}

describe('the reporter', () => {
  it('shows the title, the steps and the buttons, and runs the pressed one', async () => {
    const s = setup([0]);
    await createReporter(s.deps).report('window_crashed', 'render-process-gone: crashed');
    expect(s.shown).toHaveLength(1);
    expect(s.shown[0].message).toBe('The window stopped working');
    expect(s.shown[0].buttons).toEqual(['Reload window', 'Quit', 'Copy details']);
    expect(s.done).toEqual(['reload']);
    expect(s.logs[0]).toContain('window_crashed');
  });

  it('Copy details copies a redacted summary and keeps the dialog open', async () => {
    const s = setup([2, 1]); // Copy details, then Quit
    await createReporter(s.deps).report('window_crashed', `at /home/someone/app ${'B'.repeat(50)}`);
    expect(s.shown).toHaveLength(2);
    expect(s.copied).toHaveLength(1);
    expect(s.copied[0]).toContain('Mayobe Bros Admin 9.9.9 (linux)');
    expect(s.copied[0]).toContain('window_crashed');
    expect(s.copied[0]).not.toContain('/home/someone');
    expect(s.copied[0]).not.toContain('B'.repeat(50));
    expect(s.done).toEqual(['quit']);
  });

  it('shows one dialog at a time and not the same problem again within a minute, but logs every time', async () => {
    const s = setup([1, 1, 1]);
    const r = createReporter(s.deps);
    const first = r.report('unexpected', 'one');
    await r.report('unexpected', 'two'); // while the first is open
    await first;
    await r.report('unexpected', 'three'); // still inside the minute
    expect(s.shown).toHaveLength(1);
    expect(s.logs).toHaveLength(3);
    s.tick(61_000);
    await r.report('unexpected', 'four');
    expect(s.shown).toHaveLength(2);
  });

  it('three crashes inside two minutes become a crash loop with no reload button', async () => {
    const s = setup([1, 1, 0]); // Quit, Quit, then Quit (the loop dialog's first button)
    const r = createReporter(s.deps);
    await r.windowGone('crashed');
    s.tick(61_000);
    await r.windowGone('crashed');
    s.tick(10_000);
    await r.windowGone('crashed');
    expect(s.shown.map((x) => x.message)).toEqual(['The window stopped working', 'The window stopped working', 'The window keeps stopping']);
    expect(s.shown[2].buttons).not.toContain('Reload window');
  });

  it('crashes far apart do not add up', async () => {
    const s = setup([1, 1, 1]);
    const r = createReporter(s.deps);
    for (let i = 0; i < 3; i++) {
      await r.windowGone('crashed');
      s.tick(3 * 60_000);
    }
    expect(s.shown.every((x) => x.message === 'The window stopped working')).toBe(true);
  });

  it('a window that exited cleanly is not a problem', async () => {
    const s = setup([]);
    await createReporter(s.deps).windowGone('clean-exit');
    expect(s.shown).toHaveLength(0);
  });

  it('an out-of-memory crash says so', async () => {
    const s = setup([1]);
    await createReporter(s.deps).windowGone('oom');
    expect(s.shown[0].message).toBe('The computer ran out of memory');
  });

  it('a dialog that cannot be shown is logged and does not throw or lock the reporter', async () => {
    const s = setup([]);
    s.deps.show = async () => {
      throw new Error('no display');
    };
    const r = createReporter(s.deps);
    await expect(r.report('unexpected', 'x')).resolves.toBeUndefined();
    expect(s.logs.some((l) => l.includes('reporter_failed'))).toBe(true);
    s.tick(61_000);
    s.deps.show = async () => 1;
    await r.report('unexpected', 'y');
    expect(s.done).toEqual(['quit']);
  });

  it('opens the download page for damaged files', async () => {
    const s = setup([0]);
    await createReporter(s.deps).report('app_files_damaged', 'did-fail-load -6');
    expect(s.done).toEqual(['open_releases']);
  });
});

describe('the files', () => {
  it('logLine appends, keeps the file small and never throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-prob-'));
    const f = join(dir, 'logs', 'problems.log');
    logLine(f, 'one');
    logLine(f, 'two');
    expect(readFileSync(f, 'utf8')).toBe('one\ntwo\n');
    writeFileSync(f, 'x'.repeat(210 * 1024));
    logLine(f, 'three');
    expect(existsSync(`${f}.old`)).toBe(true);
    expect(statSync(f).size).toBeLessThan(100);
    expect(() => logLine(join(dir, 'logs', 'problems.log', 'nope', 'x'), 'y')).not.toThrow();
  });

  it('safe graphics applies to the version that failed and not to a newer one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-prob-'));
    const f = join(dir, 'safe-graphics');
    expect(safeGraphicsOn(f, '1.0.0')).toBe(false);
    markSafeGraphics(f, '1.0.0');
    expect(safeGraphicsOn(f, '1.0.0')).toBe(true);
    expect(safeGraphicsOn(f, '1.0.1')).toBe(false);
    expect(existsSync(f)).toBe(false); // the old marker is gone: the new version tries the normal way
  });

  it('firstTime is true once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-prob-'));
    const f = join(dir, 'seen-keyring');
    expect(firstTime(f)).toBe(true);
    expect(firstTime(f)).toBe(false);
  });
});
