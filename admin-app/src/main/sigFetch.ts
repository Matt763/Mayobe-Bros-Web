// The request the updater uses to fetch `<file>.sig` (updater.ts fetchSignature checks every hop's host itself).
// Why not net.fetch: in Electron, net.fetch with `redirect: 'manual'` does NOT hand back the 3xx answer, it throws
// "Redirect was cancelled" (measured 2026-12-15 against the real release address). GitHub sends every release file through a
// redirect, so the signature could never be fetched and the update stopped with "could not be verified ... try again later".
// net.request reports a redirect as an event with its address; this adapter turns that into the 3xx answer fetchSignature expects,
// WITHOUT following it, so the caller checks the next host before asking it.
import type { FetchLike } from './updater';

/** The parts of Electron's ClientRequest and IncomingMessage that are used (so the tests need no Electron). */
interface Emitter {
  on(event: string, fn: (...a: never[]) => void): unknown;
}
interface RequestLike extends Emitter {
  end(): void;
  abort(): void;
}
interface ResponseLike extends Emitter {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
}
export interface NetLike {
  request(opts: { url: string; method: 'GET'; redirect: 'manual' }): RequestLike;
}

/** More than the signature file can be: a longer body is read only this far (the caller then refuses it as too long). */
const BODY_CAP = 4096;

export function createSigFetch(net: NetLike): FetchLike {
  return (url, init) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const done = (v: Awaited<ReturnType<FetchLike>>) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      const fail = (e: unknown) => {
        if (!settled) {
          settled = true;
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      };
      if (init?.signal?.aborted) return fail(new Error('aborted'));

      const req = net.request({ url, method: 'GET', redirect: 'manual' });
      init?.signal?.addEventListener(
        'abort',
        () => {
          try {
            req.abort();
          } catch {
            /* already over */
          }
          fail(new Error('aborted'));
        },
        { once: true },
      );

      // a redirect: answer with it and leave it unfollowed (without a followRedirect call Electron cancels the request, and the
      // error that follows is ignored because the answer is already given)
      req.on('redirect', ((statusCode: number, _method: string, redirectUrl: string) => {
        done({
          status: statusCode,
          ok: false,
          headers: { get: (name: string) => (name.toLowerCase() === 'location' ? redirectUrl : null) },
          arrayBuffer: async () => new ArrayBuffer(0),
        });
      }) as never);

      req.on('response', ((res: ResponseLike) => {
        const chunks: Buffer[] = [];
        let n = 0;
        res.on('data', ((c: Buffer) => {
          if (n >= BODY_CAP) return;
          chunks.push(c);
          n += c.length;
          if (n >= BODY_CAP) {
            try {
              req.abort();
            } catch {
              /* already over */
            }
            finish();
          }
        }) as never);
        res.on('end', (() => finish()) as never);
        res.on('error', ((e: unknown) => fail(e)) as never);
        function finish(): void {
          const body = Buffer.concat(chunks);
          const status = res.statusCode;
          done({
            status,
            ok: status >= 200 && status < 300,
            headers: {
              get: (name: string) => {
                const v = res.headers[name.toLowerCase()];
                return Array.isArray(v) ? v.join(', ') : (v ?? null);
              },
            },
            arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
          });
        }
      }) as never);

      req.on('error', ((e: unknown) => fail(e)) as never);
      req.end();
    });
}
