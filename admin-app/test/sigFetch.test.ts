import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { createSigFetch, type NetLike } from '../src/main/sigFetch';
import { fetchSignature, SIG_HOSTS } from '../src/main/updater';

/** A stand-in for Electron's net.request: answers from a script per address, and cancels a redirect that is not followed. */
function fakeNet(script: Record<string, { redirect?: { status: number; to: string } } | { status: number; body?: string; headers?: Record<string, string>; hang?: boolean; error?: string }>) {
  const asked: string[] = [];
  const net: NetLike = {
    request: ({ url, redirect }) => {
      asked.push(url);
      const req = new EventEmitter() as EventEmitter & { end(): void; abort(): void };
      let aborted = false;
      req.abort = () => {
        aborted = true;
        req.emit('abort');
      };
      req.end = () => {
        setImmediate(() => {
          const s = script[url];
          if (!s) return void req.emit('error', new Error('net::ERR_NAME_NOT_RESOLVED'));
          if ('redirect' in s && s.redirect) {
            expect(redirect).toBe('manual');
            req.emit('redirect', s.redirect.status, 'GET', s.redirect.to, {});
            // Electron cancels a manual redirect that is not followed
            setImmediate(() => req.emit('error', new Error('Redirect was cancelled')));
            return;
          }
          const a = s as { status: number; body?: string; headers?: Record<string, string>; hang?: boolean; error?: string };
          if (a.error) return void req.emit('error', new Error(a.error));
          if (a.hang) return;
          const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> };
          res.statusCode = a.status;
          res.headers = a.headers ?? {};
          req.emit('response', res);
          if (!aborted) {
            if (a.body) res.emit('data', Buffer.from(a.body));
            res.emit('end');
          }
        });
      };
      return req as never;
    },
  };
  return { net, asked };
}

const SIG = 'A'.repeat(86) + '==';

describe('the signature request', () => {
  it('reports a redirect as a 3xx answer with its address and does not follow it', async () => {
    const { net, asked } = fakeNet({ 'https://github.com/x.sig': { redirect: { status: 302, to: 'https://release-assets.githubusercontent.com/y' } } });
    const r = await createSigFetch(net)('https://github.com/x.sig', { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('https://release-assets.githubusercontent.com/y');
    expect(asked).toEqual(['https://github.com/x.sig']);
  });

  it('answers a plain file with its status, headers and bytes', async () => {
    const { net } = fakeNet({ 'https://github.com/x.sig': { status: 200, body: SIG, headers: { 'content-type': 'text/plain' } } });
    const r = await createSigFetch(net)('https://github.com/x.sig');
    expect(r.ok).toBe(true);
    expect(r.headers.get('Content-Type')).toBe('text/plain');
    expect(Buffer.from(await r.arrayBuffer()).toString()).toBe(SIG);
  });

  it('a 404 is not ok', async () => {
    const { net } = fakeNet({ 'https://github.com/x.sig': { status: 404, body: 'Not Found' } });
    const r = await createSigFetch(net)('https://github.com/x.sig');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(404);
  });

  it('a network error rejects', async () => {
    const { net } = fakeNet({});
    await expect(createSigFetch(net)('https://github.com/none.sig')).rejects.toThrow('ERR_NAME_NOT_RESOLVED');
  });

  it('an abort rejects and cancels the request', async () => {
    const { net } = fakeNet({ 'https://github.com/x.sig': { status: 200, hang: true } });
    const ctl = new AbortController();
    const p = createSigFetch(net)('https://github.com/x.sig', { signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toThrow('aborted');
  });

  it('a body longer than the cap is cut and still reads as too long', async () => {
    const { net } = fakeNet({ 'https://github.com/x.sig': { status: 200, body: 'B'.repeat(10_000) } });
    const r = await createSigFetch(net)('https://github.com/x.sig');
    expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(1024);
  });
});

describe('fetching the signature the way GitHub serves it (a redirect to another host)', () => {
  const SIG_URL = 'https://github.com/Matt763/Mayobe-Bros-Web/releases/download/admin-v0.3.1/Mayobe-Admin-0.3.1-x86_64.AppImage.sig';
  const CDN = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sp=r';

  it('follows the redirect, checks the second host and returns the text', async () => {
    const { net, asked } = fakeNet({ [SIG_URL]: { redirect: { status: 302, to: CDN } }, [CDN]: { status: 200, body: SIG } });
    const r = await fetchSignature(SIG_URL, { fetch: createSigFetch(net) });
    expect(r).toEqual({ ok: true, text: SIG });
    expect(asked).toEqual([SIG_URL, CDN]);
  });

  it('GitHub release asset host is on the allowed list', () => {
    expect(SIG_HOSTS).toContain('release-assets.githubusercontent.com');
  });

  it('refuses a redirect to a host that is not allowed, and never asks that host', async () => {
    const { net, asked } = fakeNet({ [SIG_URL]: { redirect: { status: 302, to: 'https://evil.example.com/x.sig' } }, 'https://evil.example.com/x.sig': { status: 200, body: SIG } });
    const r = await fetchSignature(SIG_URL, { fetch: createSigFetch(net) });
    expect(r).toEqual({ ok: false, reason: 'refused' });
    expect(asked).toEqual([SIG_URL]);
  });

  it('refuses a redirect from https to plain http', async () => {
    const { net } = fakeNet({ [SIG_URL]: { redirect: { status: 302, to: 'http://github.com/x.sig' } } });
    expect(await fetchSignature(SIG_URL, { fetch: createSigFetch(net) })).toEqual({ ok: false, reason: 'refused' });
  });

  it('a missing signature file after the redirect is "missing"', async () => {
    const { net } = fakeNet({ [SIG_URL]: { redirect: { status: 302, to: CDN } }, [CDN]: { status: 404, body: 'Not Found' } });
    expect(await fetchSignature(SIG_URL, { fetch: createSigFetch(net) })).toEqual({ ok: false, reason: 'missing' });
  });

  it('no answer at all is "network" (the one that says try again later)', async () => {
    const { net } = fakeNet({});
    expect(await fetchSignature(SIG_URL, { fetch: createSigFetch(net) })).toEqual({ ok: false, reason: 'network' });
  });
});
