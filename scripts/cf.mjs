#!/usr/bin/env node
// Owner's Cloudflare control for mayobebros.com. The API token is NEVER in the repo: it lives in ~/.config/mayobe/cloudflare.env (chmod 600):
//   CF_API_TOKEN=...        (a scoped token, see docs/cloudflare-token.md)
//   CF_ZONE_ID=...          (optional; found by name when missing)
//   node scripts/cf.mjs verify            check the token works (prints only its status)
//   node scripts/cf.mjs purge <url...>    clear cached copies of exact addresses
//   node scripts/cf.mjs purge-all         clear the whole zone cache (use rarely)
//   node scripts/cf.mjs rules             list the zone's Transform / WAF / rate-limit rulesets (read only)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILE = path.join(os.homedir(), '.config', 'mayobe', 'cloudflare.env');
const ZONE_NAME = 'mayobebros.com';
const env = { ...process.env };
try { for (const l of fs.readFileSync(FILE, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch { /* no file yet */ }
if (!env.CF_API_TOKEN) { console.error(`No token. Create ${FILE} with CF_API_TOKEN=... (see docs/cloudflare-token.md).`); process.exit(1); }

async function api(p, opt = {}) {
  const r = await fetch(`https://api.cloudflare.com/client/v4${p}`, { ...opt, headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!j.success) throw new Error(`${p}: ${(j.errors || []).map((e) => e.message).join('; ') || r.status}`);
  return j.result;
}
const zone = async () => env.CF_ZONE_ID || (await api(`/zones?name=${ZONE_NAME}`))[0]?.id || (() => { throw new Error('zone not found'); })();

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'verify') { const t = await api('/user/tokens/verify'); console.log(`Token is ${t.status}.`); console.log(`Zone id: ${await zone()}`); }
  else if (cmd === 'purge' && rest.length) {
    for (let i = 0; i < rest.length; i += 30) await api(`/zones/${await zone()}/purge_cache`, { method: 'POST', body: JSON.stringify({ files: rest.slice(i, i + 30) }) });
    console.log(`Purged ${rest.length} address(es).`);
  } else if (cmd === 'purge-all') { await api(`/zones/${await zone()}/purge_cache`, { method: 'POST', body: JSON.stringify({ purge_everything: true }) }); console.log('Purged the whole cache.'); }
  else if (cmd === 'rules') { for (const s of await api(`/zones/${await zone()}/rulesets`)) console.log(`${s.phase.padEnd(40)} ${s.name}`); }
  else { console.error('Usage: verify | purge <url...> | purge-all | rules'); process.exit(2); }
} catch (e) { console.error(e.message); process.exit(1); }
