// Fails when a release tag and the app's version disagree: the tag `admin-v0.3.0` must be exactly package.json's version 0.3.0
// (electron-updater compares the version inside latest.yml with the installed one, so a tag that lies would publish a build that
// never updates anyone, or one that does so twice).
//   node admin-app/scripts/check-release-tag.mjs admin-v0.3.0
// With no argument it only prints the version. `--public-key-final` also fails while the TEST update key is still built in.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
const finalKey = args.includes('--public-key-final');
const tag = args.find((a) => !a.startsWith('--'));
let bad = false;

if (tag) {
  const m = /^admin-v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!m) {
    console.error(`The tag "${tag}" is not of the form admin-vX.Y.Z.`);
    bad = true;
  } else if (m[1] !== pkg.version) {
    console.error(`The tag says ${m[1]} but admin-app/package.json says ${pkg.version}. Change package.json (and the lock file), commit, and tag again.`);
    bad = true;
  } else {
    console.log(`Tag ${tag} matches version ${pkg.version}.`);
  }
} else {
  console.log(`admin-app version: ${pkg.version}`);
}
if (finalKey) {
  const keyFile = readFileSync(new URL('../src/shared/updateKey.ts', import.meta.url), 'utf8');
  if (/UPDATE_KEY_IS_TEST = true/.test(keyFile)) {
    console.error('src/shared/updateKey.ts still holds the TEST update key (UPDATE_KEY_IS_TEST = true). Make a real key with admin-app/scripts/make-update-keys.mjs and put its public half in that file.');
    bad = true;
  }
}
process.exit(bad ? 1 : 0);
