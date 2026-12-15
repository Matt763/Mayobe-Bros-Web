// Makes a NEW key pair for signing app updates. Run it ONCE, on your own computer, before the first release:
//   node admin-app/scripts/make-update-keys.mjs
// It prints two lines and writes nothing to disk.
//  1. PRIVATE half: put it in the GitHub secret ADMIN_UPDATE_SIGNING_KEY (repository Settings > Secrets and variables > Actions)
//     and in your password manager. Never commit it, never paste it into a chat or a file in the repository.
//  2. PUBLIC half: paste it into admin-app/src/shared/updateKey.ts as UPDATE_PUBLIC_KEY and set UPDATE_KEY_IS_TEST to false.
// Losing the private half means no new release can be signed: every installed app would have to be reinstalled by hand with a
// new public key built in. Steps in docs/admin-app-releases.md.
import { newKeyPair } from './lib/update-sign.mjs';

const k = newKeyPair();
console.log('');
console.log('PRIVATE key (GitHub secret ADMIN_UPDATE_SIGNING_KEY and your password manager; keep it secret):');
console.log(k.privateSeed);
console.log('');
console.log('PUBLIC key (admin-app/src/shared/updateKey.ts, UPDATE_PUBLIC_KEY; then set UPDATE_KEY_IS_TEST to false):');
console.log(k.publicKey);
console.log('');
