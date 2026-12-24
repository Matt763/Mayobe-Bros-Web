// scripts/mayobe-admin-launch.sh: the file the Linux menu entry runs. It says what is missing before the app can start.
// The test runs the real script with a PATH that holds only symlinks to a few real tools and fake zenity, ldconfig and package managers.
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LAUNCHER = fileURLToPath(new URL('../scripts/mayobe-admin-launch.sh', import.meta.url));
const REAL = ['bash', 'dirname', 'readlink', 'grep', 'tail', 'cut', 'date', 'mkdir', 'tee', 'cat', 'sleep', 'env'];
const linux = process.platform === 'linux';

function which(tool: string): string | null {
  for (const d of (process.env.PATH ?? '').split(':')) {
    const p = join(d, tool);
    if (existsSync(p)) return p;
  }
  return null;
}

interface World {
  dir: string;
  bin: string;
  app: string;
  calls: string;
  /** What the fake notify-send was asked to show (a notice needs no answer; zenity's dialogs go to `calls`). */
  notes: string;
}

function world(opts: { fuse: boolean; manager?: 'apt-t64' | 'apt' | 'dnf' | 'pacman' | 'none'; zenity?: boolean; app?: string | null }): World {
  const dir = mkdtempSync(join(tmpdir(), 'mb-launch-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const t of REAL) {
    const p = which(t);
    if (p) symlinkSync(p, join(bin, t));
  }
  const calls = join(dir, 'calls.log');
  const shim = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  shim('ldconfig', opts.fuse ? 'echo "	libfuse.so.2 (libc6,x86-64) => /lib/x86_64-linux-gnu/libfuse.so.2"' : 'echo "	libz.so.1 (libc6,x86-64) => /lib/libz.so.1"');
  if (opts.zenity !== false) shim('zenity', `printf '%s\\n' "$*" >> "${calls}"`);
  const notes = join(dir, 'notes.log');
  shim('notify-send', `printf '%s\\n' "$*" >> "${notes}"`);
  const m = opts.manager ?? 'apt-t64';
  if (m === 'apt-t64' || m === 'apt') {
    shim('apt-get', 'exit 0');
    shim('apt-cache', m === 'apt-t64' ? 'exit 0' : 'exit 100');
  }
  if (m === 'dnf') shim('dnf', 'exit 0');
  if (m === 'pacman') shim('pacman', 'exit 0');
  const app = join(dir, 'Mayobe-Admin.AppImage');
  if (opts.app !== null) {
    writeFileSync(app, opts.app ?? `#!/bin/bash\nprintf '%s\\n' "ran $*" >> "${join(dir, 'ran.log')}"\nexit 0\n`);
    chmodSync(app, 0o755);
  }
  return { dir, bin, app, calls, notes };
}

function run(w: World, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync(join(w.bin, 'bash'), [LAUNCHER, ...args], {
    env: { PATH: w.bin, HOME: w.dir, MAYOBE_ADMIN_APPIMAGE: w.app, DISPLAY: ':0', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

const dialogText = (w: World) => (existsSync(w.calls) ? readFileSync(w.calls, 'utf8') : '');
const noteText = (w: World) => (existsSync(w.notes) ? readFileSync(w.notes, 'utf8') : '');

/** Makes the link the app keeps while a copy is open: userData/SingletonLock -> "<computer>-<process number>". */
function openCopy(w: World, pid: number): void {
  const d = join(w.dir, '.config', 'mayobe-admin');
  mkdirSync(d, { recursive: true });
  symlinkSync(`some-computer-${pid}`, join(d, 'SingletonLock'));
}

/** A process number nothing runs under. */
function deadPid(): number {
  for (let pid = 4_000_000; pid > 3_999_000; pid--) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return pid;
    }
  }
  throw new Error('no free process number found');
}

/** A fake app that keeps running for a few seconds, as a launch does while it waits for a copy that does not answer. */
const WAITS = '#!/bin/bash\nsleep 4\nexit 0\n';

describe.skipIf(!linux)('the Linux launcher', () => {
  beforeAll(() => {
    expect(existsSync(LAUNCHER)).toBe(true);
  });

  it('starts the app and passes its arguments through when everything is there', () => {
    const w = world({ fuse: true });
    const r = run(w, ['--some-flag']);
    expect(r.status).toBe(0);
    expect(readFileSync(join(w.dir, 'ran.log'), 'utf8')).toContain('ran --some-flag');
    expect(dialogText(w)).toBe('');
  });

  it('names the FUSE package and does not start the app when FUSE is missing (Ubuntu)', () => {
    const w = world({ fuse: false, manager: 'apt-t64' });
    const r = run(w);
    expect(r.status).toBe(1);
    expect(existsSync(join(w.dir, 'ran.log'))).toBe(false);
    expect(dialogText(w)).toContain('One thing must be installed first');
    expect(dialogText(w)).toContain('sudo apt install -y libfuse2t64');
    expect(r.stderr).toContain('sudo apt install -y libfuse2t64');
  });

  it('names the older package on an older Debian or Ubuntu', () => {
    const w = world({ fuse: false, manager: 'apt' });
    expect(run(w).stderr).toContain('sudo apt install -y libfuse2');
    expect(run(w).stderr).not.toContain('libfuse2t64');
  });

  it('names the right package for Fedora and Arch', () => {
    expect(run(world({ fuse: false, manager: 'dnf' })).stderr).toContain('sudo dnf install -y fuse-libs');
    expect(run(world({ fuse: false, manager: 'pacman' })).stderr).toContain('sudo pacman -S fuse2');
  });

  it('says so in words when it does not know the package manager', () => {
    expect(run(world({ fuse: false, manager: 'none' })).stderr).toContain('with your package manager');
  });

  it('says that the app file is missing, with the path and where to get it', () => {
    const w = world({ fuse: true, app: null });
    const r = run(w);
    expect(r.status).toBe(1);
    expect(dialogText(w)).toContain('The app file is missing');
    expect(dialogText(w)).toContain(w.app);
    expect(dialogText(w)).toContain('github.com/Matt763/Mayobe-Bros-Web/releases');
  });

  it('gives the chmod command when the file is not marked as a program', () => {
    const w = world({ fuse: true });
    chmodSync(w.app, 0o644);
    const r = run(w);
    expect(r.status).toBe(1);
    expect(dialogText(w)).toContain('chmod +x');
  });

  it('tells a quick failure with its last lines, the status and the log file', () => {
    const w = world({ fuse: true, app: '#!/bin/bash\necho "line one" >&2\necho "FATAL: setuid sandbox is not configured" >&2\nexit 3\n' });
    const r = run(w);
    expect(r.status).toBe(3);
    const text = dialogText(w);
    expect(text).toContain('The app stopped right after it started');
    expect(text).toContain('status 3');
    expect(text).toContain('FATAL: setuid sandbox is not configured');
    expect(text).toContain('last-start.log');
    expect(readFileSync(join(w.dir, '.local/state/mayobe-admin/last-start.log'), 'utf8')).toContain('line one');
  });

  it('a normal exit with a non-zero status after the first seconds is not reported as a failed start', () => {
    const w = world({ fuse: true, app: '#!/bin/bash\nsleep 9\nexit 4\n' });
    const r = run(w);
    expect(r.status).toBe(4);
    expect(dialogText(w)).toBe('');
  }, 30_000);

  it('a clean exit is not reported', () => {
    const w = world({ fuse: true });
    run(w);
    expect(dialogText(w)).toBe('');
  });

  it('without a screen it still prints the message and needs no dialog tool', () => {
    const w = world({ fuse: false });
    const r = run(w, [], { DISPLAY: '' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('libfuse2t64');
    expect(dialogText(w)).toBe('');
  });

  it('works with no dialog tool at all', () => {
    const w = world({ fuse: false, zenity: false });
    const r = run(w);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('One thing must be installed first');
  });

  // ---- a copy that is already open but has stopped answering (measured 2026-12-23: the app closes it after about 20 seconds
  // and opens a new one; nothing shows meanwhile, so the launcher says what is happening) ----

  it('says that the open copy is not answering while this launch is still waiting for it', () => {
    const w = world({ fuse: true, app: WAITS });
    openCopy(w, process.pid); // a copy is open: this test's own process stands in for it
    const r = run(w, [], { MAYOBE_ADMIN_WAIT_SECONDS: '1' });
    expect(r.status).toBe(0);
    expect(noteText(w)).toContain('is not answering');
    expect(r.stderr).toContain('is not answering');
    expect(dialogText(w)).toBe(''); // a notice, never a dialog that must be closed
  }, 30_000);

  it('says nothing when the open copy answers and this launch ends', () => {
    const w = world({ fuse: true }); // the fake app ends at once, as a second launch does when the first answers
    openCopy(w, process.pid);
    const r = run(w, ['--some-flag'], { MAYOBE_ADMIN_WAIT_SECONDS: '1' });
    expect(r.status).toBe(0);
    expect(readFileSync(join(w.dir, 'ran.log'), 'utf8')).toContain('ran --some-flag');
    expect(noteText(w)).toBe('');
    expect(dialogText(w)).toBe('');
  });

  it('says nothing on an ordinary start, however long the app runs (no copy was open)', () => {
    const w = world({ fuse: true, app: WAITS });
    const r = run(w, [], { MAYOBE_ADMIN_WAIT_SECONDS: '1' });
    expect(r.status).toBe(0);
    expect(noteText(w)).toBe('');
  }, 30_000);

  it('says nothing when the lock is left over from a copy that is gone', () => {
    const w = world({ fuse: true, app: WAITS });
    openCopy(w, deadPid());
    const r = run(w, [], { MAYOBE_ADMIN_WAIT_SECONDS: '1' });
    expect(r.status).toBe(0);
    expect(noteText(w)).toBe('');
  }, 30_000);

  it('still passes the status of the app through while it watches an open copy', () => {
    const w = world({ fuse: true, app: '#!/bin/bash\nsleep 3\nexit 5\n' });
    openCopy(w, process.pid);
    const r = run(w, [], { MAYOBE_ADMIN_WAIT_SECONDS: '1' });
    expect(r.status).toBe(5);
  }, 30_000);

  it('the notice is only printed when there is no screen', () => {
    const w = world({ fuse: true, app: WAITS });
    openCopy(w, process.pid);
    const r = run(w, [], { MAYOBE_ADMIN_WAIT_SECONDS: '1', DISPLAY: '' });
    expect(r.stderr).toContain('is not answering');
    expect(noteText(w)).toBe('');
  }, 30_000);

  it('keeps the wording rules in what it says', () => {
    const src = readFileSync(LAUNCHER, 'utf8');
    const said = [...src.matchAll(/(?:tell|note) "([^"]+)" "([^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`).join('\n');
    expect(said).toContain('is not answering');
    expect(said.length).toBeGreaterThan(100);
    expect(said).not.toMatch(/sorry|please/i);
    expect(said).not.toContain('!');
  });
});
