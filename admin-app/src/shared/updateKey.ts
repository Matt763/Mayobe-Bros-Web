// The public half of the key that signs every release file. The app accepts an update only when the file's `.sig` verifies
// with this key (src/main/updateVerify.ts); electron-updater's own sha512 check from latest.yml comes first.
//
// UPDATE_PUBLIC_KEY is the owner's real key. UPDATE_TEST_PUBLIC_KEY below is a TEST key whose private half is committed (admin-app/scripts/update-test-key.json) so tests and the local
// fake update server can sign files, which means anyone can sign for it. Before the FIRST release the owner runs
// `node admin-app/scripts/make-update-keys.mjs` on their own computer, puts the private half into the GitHub secret
// ADMIN_UPDATE_SIGNING_KEY, pastes the public half below and sets UPDATE_KEY_IS_TEST to false. The release workflow
// refuses to publish while UPDATE_KEY_IS_TEST is true. Steps: docs/admin-app-releases.md.
export const UPDATE_PUBLIC_KEY = 'y3luJEyQL/nfABxKHql77ylkJqPfngXqZ2SdTMcOlpY=';
export const UPDATE_KEY_IS_TEST = false;
/** Public on purpose: used ONLY by an unpackaged test run that talks to the local fake feed (MB_UPDATE_FEED_URL); a packaged app never trusts it. */
export const UPDATE_TEST_PUBLIC_KEY = 'jcL1d5S6b9+E2RY1OU/lJRd0qU1XXH15/Vq87vtgInY=';
