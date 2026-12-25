// The entry point Cloudflare runs: the CMS (index.js) and what other Workers of this account may ask of it. index.js stays free of
// 'cloudflare:workers', so the tests can load it in Node.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { startPreparation, tellOwner } from './necta.js';

export { default } from './index.js';
export class NectaPort extends WorkerEntrypoint {
  prepareNecta(what) { return startPreparation(this.env, what); }
  tellOwner(what) { return tellOwner(this.env, what); }
}
