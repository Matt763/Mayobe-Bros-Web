// NECTA Results, the CMS Worker's side. The downloader (necta-worker/) has no GitHub key: it asks this Worker, by service binding only, to start
// the preparation job (.github/workflows/necta-prepare.yml) with the App the CMS already publishes with.
import { ghFetch, installationToken } from './github.js';

export async function startPreparation(env, { id, job }) {
  if (!Number.isInteger(id) || !/^[0-9a-f-]{36}$/.test(job)) throw new Error('bad request');
  const res = await ghFetch(env, `https://api.github.com/repos/${encodeURIComponent(env.GH_OWNER)}/${encodeURIComponent(env.GH_REPO)}/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await installationToken(env)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mayobe-cms', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: 'necta-prepare', client_payload: { run: id, job } }),
  });
  if (res.status !== 204) throw new Error(`GitHub answered ${res.status}.`);
}
