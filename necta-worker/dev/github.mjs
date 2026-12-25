// A stand-in for GitHub's signed passes (OIDC), for tests and the local proof.
const b64 = (b) => Buffer.from(b).toString('base64url');
export const REPO = { GH_OWNER: 'owner', GH_REPO: 'site', GH_REPO_ID: '4242' };
export async function fakeGithub() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwks = { keys: [{ ...await crypto.subtle.exportKey('jwk', publicKey), kid: 'k1' }] };
  return {
    jwks,
    async pass(now = Date.now(), claims = {}, head = {}) {
      const t = Math.floor(now / 1000);
      const h = b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT', ...head }));
      const p = b64(JSON.stringify({
        iss: 'https://token.actions.githubusercontent.com', aud: 'mayobe-necta', exp: t + 300, nbf: t - 5, iat: t, repository: 'owner/site', repository_id: '4242', ref: 'refs/heads/main',
        workflow_ref: 'owner/site/.github/workflows/necta-prepare.yml@refs/heads/main', event_name: 'repository_dispatch', runner_environment: 'github-hosted', ...claims,
      }));
      return `${h}.${p}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, Buffer.from(`${h}.${p}`)))}`;
    },
  };
}
