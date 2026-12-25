// The rehearsal only: the CMS's real commit code, with every request for GitHub handed to rehearsal.mjs.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { publishCommit, takeOffCommit, siteStage } from '../../cms-worker/src/necta-commit.js';
const real = async (env) => ({
  ...(await (await fetch(`${env.HOME}/keys`)).json()), DB: env.DB, WORK: env.WORK, SITE_ORIGIN: env.SITE_ORIGIN, GH_OWNER: env.GH_OWNER, GH_REPO: env.GH_REPO, GH_BRANCH: env.GH_BRANCH,
  GITHUB: { fetch: (u, i = {}) => fetch(`${env.HOME}/github`, { method: 'POST', body: JSON.stringify({ url: String(u), method: i.method || 'GET', headers: Object.fromEntries(new Headers(i.headers)), body: i.body ?? null }) }) },
});
export default { fetch: () => new Response('', { status: 404 }) };
export class NectaPort extends WorkerEntrypoint {
  async publishCommit(w) { return publishCommit(await real(this.env), w); }
  async takeOffCommit(w) { return takeOffCommit(await real(this.env), w); }
  async siteStage(w) { return siteStage(await real(this.env), w); }
}
