// Signs every installer of a release: writes `<file>.sig` beside each one (base64 Ed25519 over the file's SHA-512 digest, with the
// domain prefix; see scripts/lib/update-sign.mjs). The private key comes from the environment only, never from an argument or a file:
//   ADMIN_UPDATE_SIGNING_KEY=<base64 seed> node admin-app/scripts/sign-release.mjs admin-app/release
// It signs `.exe`, `.AppImage`, `.deb` and `.zip` files in the folder (not `.blockmap`: the app checks the finished installer, whose
// digest covers everything the blockmap helped to build), and then CHECKS each `.sig` against the public key built into the app, so a
// release signed with the wrong key stops here and not on a team member's computer.
import { readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDigest, digestOfFile, signDigest } from './lib/update-sign.mjs';

const dir = process.argv[2];
const seed = process.env.ADMIN_UPDATE_SIGNING_KEY?.trim();
if (!dir) {
  console.error('Usage: ADMIN_UPDATE_SIGNING_KEY=... node sign-release.mjs <folder with the installers>');
  process.exit(2);
}
if (!seed) {
  console.error('ADMIN_UPDATE_SIGNING_KEY is not set (the private key goes in the GitHub secret of that name).');
  process.exit(2);
}
const keyFile = readFileSync(new URL('../src/shared/updateKey.ts', import.meta.url), 'utf8');
const pub = /UPDATE_PUBLIC_KEY = '([A-Za-z0-9+/]{43}=)'/.exec(keyFile)?.[1];
const isTest = /UPDATE_KEY_IS_TEST = true/.test(keyFile);
if (!pub) {
  console.error('Cannot read UPDATE_PUBLIC_KEY from src/shared/updateKey.ts.');
  process.exit(2);
}
if (isTest && process.env.ALLOW_TEST_KEY !== '1') {
  console.error('src/shared/updateKey.ts still holds the TEST key (UPDATE_KEY_IS_TEST = true). Make your own key with make-update-keys.mjs first.');
  process.exit(2);
}

const files = readdirSync(dir).filter((f) => /\.(exe|AppImage|deb|zip)$/i.test(f)).sort();
if (!files.length) {
  console.error(`No installers found in ${dir}.`);
  process.exit(2);
}
for (const f of files) {
  const digest = await digestOfFile(join(dir, f));
  const sig = signDigest(seed, digest);
  if (!checkDigest(pub, digest, sig)) {
    console.error(`The signature for ${f} does not verify with the public key in src/shared/updateKey.ts: the private key is not the pair of that public key.`);
    process.exit(1);
  }
  writeFileSync(join(dir, `${f}.sig`), `${sig}\n`);
  console.log(`signed ${f}`);
}
console.log(`${files.length} file(s) signed and checked against the built-in public key.`);
