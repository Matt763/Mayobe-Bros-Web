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

  // Permissions per job: build may only read; only deploy gets pages and id-token. The workflow level grants nothing.
  const permIdx = lines.map((l, i) => (/^\s*permissions:/.test(l) ? i : -1)).filter((i) => i >= 0);
  const blocks = {};
  for (const idx of permIdx) {
    const indent = lines[idx].match(/^\s*/)[0].length;
    if (indent === 0) {
      assert.match(lines[idx], /^permissions:\s*\{\}\s*$/, 'workflow-level permissions must be {}');
      continue;
    }
    let job = null;
    for (let j = idx - 1; j >= 0; j--) { const m = lines[j].match(/^ {2}([\w-]+):\s*$/); if (m) { job = m[1]; break; } }
    const perms = [];
    for (let i = idx + 1; i < lines.length; i++) {
      const ind = lines[i].match(/^\s*/)[0].length;
      if (!lines[i].trim() || /^\s*#/.test(lines[i])) continue;
      if (ind <= indent) break;
      perms.push(lines[i].trim());
    }
    assert.ok(!blocks[job], `one permissions block per job (${job})`);
    blocks[job] = perms.sort();
  }
  assert.deepEqual(blocks, { build: ['contents: read'], deploy: ['id-token: write', 'pages: write'] });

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

  // Whether generated files are tracked is decided from git (an early step), never from disk after the build.
  const stepOf = (name) => {
    const at = yml.indexOf(`- name: ${name}`);
    assert.ok(at >= 0, `step "${name}" missing`);
    const next = yml.indexOf('\n      - name:', at + 1);
    return yml.slice(at, next < 0 ? undefined : next);
  };
  const tracked = stepOf('Are generated files tracked');
  assert.match(tracked, /id:\s*tracked/);
  assert.match(tracked, /git ls-files -- post \| head -n1/);
  assert.match(tracked, /GITHUB_OUTPUT/);
  assert.ok(yml.indexOf('- name: Are generated files tracked') < yml.indexOf('- name: Build\n'), 'tracked check runs before the build');
  assert.match(stepOf('Restore link-preview and email pictures'), /if:\s*steps\.tracked\.outputs\.generated != 'true'/);
  assert.match(stepOf('Parity with the committed files'), /if:\s*steps\.tracked\.outputs\.generated == 'true'/);
  assert.doesNotMatch(yml, /hashFiles\(/);
  // Both builds draw share cards with the runner's Chrome.
  assert.equal((yml.match(/CHROME_BIN:\s*\/usr\/bin\/google-chrome/g) || []).length, 2);

  // _site holds only staged public files; .well-known/ must reach Pages (the upload action drops dot-paths by default).
  assert.match(yml, /include-hidden-files:\s*true/);

  assert.doesNotMatch(yml, /workflows:/);
  assert.doesNotMatch(yml, /write-all/);
  assert.doesNotMatch(yml, /set -x/);
});
