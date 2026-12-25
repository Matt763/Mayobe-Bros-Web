// GitHub's signed pass (OIDC): proves that a request comes from OUR workflow file on the main branch, on GitHub's own machine, started by our
// App. No key is kept on GitHub. https://docs.github.com/en/actions/concepts/security/openid-connect
const ISSUER = 'https://token.actions.githubusercontent.com';
export const AUDIENCE = 'mayobe-necta';
const KEYS_MS = 10 * 60e3, SKEW = 60;
let cache = { at: 0, keys: [] };
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(b64(s)));

async function keyOf(kid, fetchImpl, now) {
  const find = () => cache.keys.find((k) => k.kid === kid && k.kty === 'RSA');
  if (now - cache.at > KEYS_MS || (!find() && now - cache.at > 30e3)) {
    const r = await fetchImpl(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(10e3) });
    if (!r.ok) throw new Error('keys');
    cache = { at: now, keys: (await r.json()).keys };
  }
  return find();
}
export const forgetKeys = () => { cache = { at: 0, keys: [] }; }; // tests

/** True only for a pass that is signed, in date and says exactly what `env` expects. */
export async function checkPass(token, env, { fetchImpl = fetch, now = Date.now() } = {}) {
  try {
    const [h, p, s, more] = String(token).split('.');
    if (!s || more !== undefined) return false;
    const head = part(h), c = part(p);
    if (head.alg !== 'RS256' || typeof head.kid !== 'string') return false;
    const jwk = await keyOf(head.kid, fetchImpl, now);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), new TextEncoder().encode(`${h}.${p}`))) return false;
    const t = now / 1000, repo = `${env.GH_OWNER}/${env.GH_REPO}`;
    return c.iss === ISSUER && c.aud === AUDIENCE && Number.isFinite(c.exp) && c.exp > t - SKEW && Number.isFinite(c.nbf) && c.nbf < t + SKEW
      && !!env.GH_REPO_ID && String(c.repository_id) === String(env.GH_REPO_ID) && c.repository === repo && c.ref === 'refs/heads/main'
      && c.workflow_ref === `${repo}/.github/workflows/necta-prepare.yml@refs/heads/main` && c.event_name === 'repository_dispatch' && c.runner_environment === 'github-hosted';
  } catch { return false; }
}
