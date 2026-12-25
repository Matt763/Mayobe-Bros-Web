// The local proof only: hands every request for NECTA or GitHub to proof.mjs on this computer.
import { WorkerEntrypoint } from 'cloudflare:workers';
export default { fetch: (request, env) => fetch(`${env.HOME}/ask`, { headers: { 'x-url': request.url, 'x-agent': request.headers.get('user-agent') || '' } }) };
export class NectaPort extends WorkerEntrypoint {
  async prepareNecta(what) { await fetch(`${this.env.HOME}/prepare`, { method: 'POST', body: JSON.stringify(what) }); }
}
