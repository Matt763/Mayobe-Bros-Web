// mayobe-necta: downloads one exam from NECTA on Cloudflare, page by page, and hands it to the GitHub job that prepares the result. See
// CLAUDE.md ("NECTA Results: the server side"). It may use only the private bucket and the run tables; it cannot change the website. A run is
// started, paused and cancelled by its row in D1 (state.js, used by the CMS Worker), so there is no address here for that.
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import { work, tick } from './download.js';
import { release } from './state.js';
import { runnerApi } from './runner-api.js';
import { relayed } from './relay.js';
import { quietCheck } from './check.js';
import { tellOwner } from './tell.js';

const PARTS = 5;
const deps = (env) => ({
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  fetchImpl: (...a) => (env.STAND_IN ? env.STAND_IN.fetch(...a) : fetch(...a)), // STAND_IN exists only in the local proof (necta-worker/dev)
  via: (id, holder) => relayed(env.SITE, id, holder, (...a) => fetch(...a)),
  prepare: (what) => env.CMS.prepareNecta(what),
  tell: (what) => env.CMS.tellOwner(what),
  check: (ticket) => fetch(`${env.SITE}/necta-run/check/${ticket}`, { method: 'POST', signal: AbortSignal.timeout(40e3) }).then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); }),
  start: (id) => env.DOWNLOAD.create({ params: { id } }),
});

export class Download extends WorkflowEntrypoint {
  async run(event, step) {
    const { id } = event.payload;
    // A few parts, then a fresh instance: the limits on database calls and requests count per instance, and a large exam has 500 parts.
    for (let n = 1; n <= PARTS; n++) {
      const r = await step.do(`part ${n}`, { retries: { limit: 0, delay: 1000 }, timeout: '30 minutes' }, async () => {
        try { return await work(this.env, deps(this.env), id, event.instanceId); } catch (e) { console.error(`necta: run ${id}: ${e.message}`); throw new NonRetryableError('stopped'); }
      });
      if (r.end) return;
    }
    // when this fails, tick() starts the next one within a minute
    await step.do('next', { retries: { limit: 0, delay: 1000 } }, async () => { await release(this.env, id, event.instanceId); await deps(this.env).start(id); });
  }
}

export default {
  fetch: async (request, env) => {
    try { return await runnerApi(request, env, deps(env)); } catch (e) { console.error(`necta: ${e.message}`); return new Response('This did not work. Try again in a minute.', { status: 502, headers: { 'cache-control': 'no-store, private', 'x-robots-tag': 'noindex' } }); }
  },
  // three jobs that must not hold each other up
  scheduled: async (event, env) => { for (const job of [tick, tellOwner, quietCheck]) { try { await job(env, deps(env)); } catch (e) { console.error(`necta: ${job.name}: ${e.message}`); } } },
};
