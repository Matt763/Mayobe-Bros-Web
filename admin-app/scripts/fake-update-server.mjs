// A local update server for tests and for trying the update screens by hand. Plain Node, no dependency, listens on 127.0.0.1 only.
// It serves what GitHub Releases would: `latest-linux.yml` and `latest.yml` (electron-updater's feed), a fake installer and its
// `.sig` (signed with the committed TEST key, or with a wrong key, or missing, or garbled).
//
//   import { startFakeFeed } from './fake-update-server.mjs';
//   const feed = await startFakeFeed({ version: '9.9.9' });   // feed.url ends with '/'
//   MB_UPDATE_FEED_URL=<feed.url> in the app's environment (an unpackaged app only; a packaged one ignores it)
//   feed.set({ sig: 'bad' }); await feed.stop();
//
// By hand: `node admin-app/scripts/fake-update-server.mjs 9.9.9 [good|bad|missing|garbled]` prints the address and waits.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { signDigest, newKeyPair } from './lib/update-sign.mjs';

const TEST = JSON.parse(readFileSync(new URL('./update-test-key.json', import.meta.url), 'utf8'));

/** @param {{ version?: string, sig?: 'good'|'bad'|'missing'|'garbled', size?: number, chunkDelayMs?: number, sigDelayMs?: number, notes?: string, port?: number }} [opts] */
export async function startFakeFeed(opts = {}) {
  const cfg = { version: '9.9.9', sig: 'good', size: 4 * 1024 * 1024, chunkDelayMs: 120, sigDelayMs: 0, notes: 'Fixes and small improvements.', ...opts };
  const wrongSeed = newKeyPair().privateSeed;
  const requests = [];
  const fileName = () => `Mayobe-Admin-${cfg.version}-x86_64.AppImage`;
  // the installer's bytes depend on the version, so another version is another file with another digest
  const bytes = () => {
    const b = Buffer.alloc(cfg.size, 0x41);
    b.write(`fake installer ${cfg.version}\n`, 0, 'latin1');
    return b;
  };
  const digest = () => createHash('sha512').update(bytes()).digest();
  const yml = () => {
    const sha = digest().toString('base64');
    return [
      `version: ${cfg.version}`,
      'files:',
      `  - url: ${fileName()}`,
      `    sha512: ${sha}`,
      `    size: ${cfg.size}`,
      `path: ${fileName()}`,
      `sha512: ${sha}`,
      `releaseDate: '2026-12-15T10:00:00.000Z'`,
      `releaseNotes: ${JSON.stringify(`<p>${cfg.notes}</p>`)}`,
      '',
    ].join('\n');
  };

  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
    requests.push(`${req.method} ${path}`);
    if (path === '/latest-linux.yml' || path === '/latest.yml') {
      res.writeHead(200, { 'content-type': 'text/yaml' }).end(yml());
      return;
    }
    if (path === `/${fileName()}`) {
      const all = bytes();
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': all.length });
      let at = 0;
      const step = () => {
        if (res.destroyed) return;
        if (at >= all.length) return void res.end();
        const part = all.subarray(at, at + 512 * 1024);
        at += part.length;
        res.write(part);
        setTimeout(step, cfg.chunkDelayMs);
      };
      step();
      return;
    }
    // like GitHub: the address in the feed answers with a redirect, and the file is served from the second address
    if (path === `/${fileName()}.sig` && cfg.sigRedirect !== false) {
      res.writeHead(302, { location: `/cdn${path}` }).end();
      return;
    }
    if (path === `/${fileName()}.sig` || path === `/cdn/${fileName()}.sig`) {
      const send = () => {
        if (cfg.sig === 'missing') return res.writeHead(404).end('Not Found');
        if (cfg.sig === 'garbled') return res.writeHead(200).end('this is not a signature');
        const seed = cfg.sig === 'bad' ? wrongSeed : TEST.privateSeed;
        res.writeHead(200, { 'content-type': 'text/plain' }).end(`${signDigest(seed, digest())}\n`);
      };
      if (cfg.sigDelayMs > 0) setTimeout(send, cfg.sigDelayMs);
      else send();
      return;
    }
    res.writeHead(404).end('Not Found');
  });
  await new Promise((resolve) => server.listen(cfg.port ?? 0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    fileName,
    /** Changes what is served from now on (the version, the signature kind, delays). */
    set: (patch) => void Object.assign(cfg, patch),
    stop: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve(undefined));
    }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version = '9.9.9', sig = 'good'] = process.argv.slice(2);
  const feed = await startFakeFeed({ version, sig });
  console.log(`Fake update feed for version ${version} (signature: ${sig}) at ${feed.url}`);
  console.log(`Start an unpackaged app with MB_UPDATE_FEED_URL=${feed.url} (and APPIMAGE=/some/file on Linux). Press Ctrl+C to stop.`);
}
