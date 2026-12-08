// Checks on the GitHub Actions deploy workflow: actions pinned to commits, least privilege, deploy gated off.
//   node --no-warnings --test scripts/tests/deploy-workflow.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(ROOT, '.github', 'workflows', 'deploy.yml');

test('deploy workflow: pinned, least privilege, gated', () => {
  assert.ok(fs.existsSync(FILE), '.github/workflows/deploy.yml is missing');
  const yml = fs.readFileSync(FILE, 'utf8');
  const lines = yml.split('\n');

  // Every job runs on a fixed runner image.
  const runsOn = lines.filter((l) => /^\s*runs-on:/.test(l));
  assert.ok(runsOn.length >= 2, 'expected runs-on for build and deploy');
  for (const l of runsOn) assert.match(l, /runs-on:\s*ubuntu-24\.04\s*$/, l);

  // Exactly one permissions block, at workflow level, with the three permissions and nothing else.
  const permIdx = lines.map((l, i) => (/^\s*permissions:/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.equal(permIdx.length, 1, 'one permissions block only');
  assert.match(lines[permIdx[0]], /^permissions:\s*$/, 'permissions set at workflow level');
  const perms = [];
  for (let i = permIdx[0] + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) {
    if (/^\s+#/.test(lines[i])) continue;
    perms.push(lines[i].trim());
  }
  assert.deepEqual(perms.sort(), ['contents: read', 'id-token: write', 'pages: write']);

  assert.match(yml, /cancel-in-progress:\s*false/);

  // Every action is pinned to a full commit SHA with a version comment.
  const uses = lines.filter((l) => /^\s*-?\s*uses:/.test(l));
  assert.ok(uses.length >= 5, 'expected at least five actions');
  for (const l of uses) assert.match(l, /uses:\s*[\w.-]+\/[\w.-]+@[0-9a-f]{40}\s+#\s*v\d+(\.\d+)*\s*$/, l);

  // The deploy job only runs when the owner switches it on.
  const deploy = yml.slice(yml.search(/^ {2}deploy:/m));
  assert.ok(/^ {2}deploy:/m.test(yml), 'deploy job missing');
  assert.match(deploy, /if:\s*vars\.PAGES_VIA_ACTIONS == 'true'/);
  assert.match(deploy, /environment:/);

  // _site holds only staged public files; .well-known/ must reach Pages (the upload action drops dot-paths by default).
  assert.match(yml, /include-hidden-files:\s*true/);

  assert.doesNotMatch(yml, /workflows:/);
  assert.doesNotMatch(yml, /write-all/);
  assert.doesNotMatch(yml, /set -x/);
});
