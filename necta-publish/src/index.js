// mayobe-necta-publish: see wrangler.jsonc. The clock starts one leader for the run whose step is due; the leader starts helpers for the copying.
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import { lead, help, tick, release } from './steps.js';
import { wave } from './indexnow.js';

const PARTS = 15; // pieces for one instance: the limits on requests count per instance
const deps = (env) => ({
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  fetchImpl: (u, i) => fetch(env.LOCAL ? String(u).replace('https://mayobebros.com', env.LOCAL) : u, i), // LOCAL exists only in the rehearsal (necta-publish/dev)
  cms: env.CMS,
  start: (params) => env.PUBLISH.create({ params }),
});
export class Publish extends WorkflowEntrypoint {
  async run(event, step) {
    const { id, helper } = event.payload, one = helper ? help : lead;
    for (let n = 1; n <= PARTS; n++) {
      const r = await step.do(`piece ${n}`, { retries: { limit: 0, delay: 1000 }, timeout: '15 minutes' }, async () => {
        try { return await one(this.env, deps(this.env), id, event.instanceId); } catch (e) { console.error(`necta: publishing run ${id}: ${e.message}`); throw new NonRetryableError('stopped'); }
      });
      if (r.end) return;
    }
    await step.do('next', { retries: { limit: 0, delay: 1000 } }, async () => { if (!helper) await release(this.env, event.instanceId); await deps(this.env).start({ id, helper: !!helper }); });
  }
}
export default {
  fetch: () => new Response('Not found', { status: 404 }),
  scheduled: async (event, env) => { for (const job of [tick, wave]) { try { await job(env, deps(env)); } catch (e) { console.error(`necta: ${job.name}: ${e.message}`); } } },
};
