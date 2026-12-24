// Starts the CMS dev server (cms-worker/dev.mjs --reset) in a fresh folder on a free port, reads the owner's invite
// code it prints and hands both to the tests through the environment. The returned function stops it.
// startDevServer() is also used by a spec that needs a second server (one whose code emails fail).
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV = fileURLToPath(new URL('../../site/cms-worker/dev.mjs', import.meta.url));

/** E2E_FIXED_PORT=<port>: the packaged app has its server address baked in (CMS_URL at build time, no override), so a
 * test of the packaged binary needs the dev server on exactly that port. Used when the port is free; else null. */
async function fixedPort(): Promise<number | null> {
  const want = Number(process.env.E2E_FIXED_PORT || 0);
  if (!want) return null;
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(null));
    s.listen(want, '127.0.0.1', () => s.close(() => resolve(want)));
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** A Node with node:sqlite (22.5 or newer): this one, or ~/tools/node. */
function nodeBin(): string {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj > 22 || (maj === 22 && min >= 5)) return process.execPath;
  const tools = join(homedir(), 'tools', 'node', 'bin', 'node');
  execFileSync(tools, ['--version']);
  return tools;
}

export type DevServer = {
  url: string;
  invite: string;
  name: string;
  dataDir: string;
  stop: () => Promise<void>;
  /** Starts it again on the same port with the same data (no --reset), after stop(). */
  restart: () => Promise<DevServer>;
};

/** One dev server with its data in `dataDir` (made fresh with --reset). `env` is added to its environment; `extra` are
 * more dev.mjs options (e2e/stats.spec.ts passes --seed-stats). */
export async function startDevServer(dataDir: string, env: Record<string, string> = {}, extra: string[] = []): Promise<DevServer> {
  return run(dataDir, env, (await fixedPort()) ?? (await freePort()), true, { code: '', name: '' }, extra);
}

async function run(dataDir: string, env: Record<string, string>, port: number, reset: boolean, known: { code: string; name: string }, extra: string[] = []): Promise<DevServer> {
  const args = ['--no-warnings', DEV, ...(reset ? ['--reset'] : []), '--port', String(port), ...extra];
  const child = spawn(nodeBin(), args, {
    env: { ...process.env, ...env, MAYOBE_CMS_DEV_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const invite = await new Promise<{ code: string; name: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM'); // never leave a half-started server behind
      reject(new Error(`dev server did not start:\n${out}`));
    }, 30_000);
    const read = (b: Buffer) => {
      out += b.toString();
      const m = out.match(/invite code \(email owner@dev\.local, name ([^)]+)\): (\S+)/);
      if (/Listening on/.test(out) && (m || !reset || extra.includes('--first-run'))) {
        clearTimeout(timer);
        resolve(m ? { name: m[1], code: m[2] } : known);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', (c) => reject(new Error(`dev server exited (${c}):\n${out}`)));
  });
  return {
    url: `http://127.0.0.1:${port}`,
    invite: invite.code,
    name: invite.name,
    dataDir,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await exited;
      }
    },
    restart: () => run(dataDir, env, port, false, invite, extra),
  };
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = join(homedir(), '.cache', 'mayobe-cms-e2e');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'run-'));
  const server = await startDevServer(join(dir, 'cms'));
  process.env.CMS_URL = server.url;
  process.env.E2E_INVITE = server.invite;
  process.env.E2E_OWNER_NAME = server.name;
  process.env.E2E_DIR = dir;
  return async () => {
    await server.stop();
    // the run's dev data and app profiles (a fresh folder made above; nothing else is ever removed)
    if (process.env.E2E_KEEP !== '1') rmSync(dir, { recursive: true, force: true });
  };
}
