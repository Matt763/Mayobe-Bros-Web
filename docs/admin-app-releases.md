# Releasing the Mayobe Bros Admin app (owner's guide)

How the app updates itself: a tag `admin-vX.Y.Z` makes GitHub Actions (`.github/workflows/admin-app.yml`) build the Windows installer and the Linux AppImage and deb, sign each file with your private key, and publish a GitHub Release. Installed apps read `latest.yml` / `latest-linux.yml` from the newest release, download the installer after the person presses Download, and refuse any file whose signature (`<file>.sig`) does not verify with the public key built into the app (`admin-app/src/shared/updateKey.ts`).

Nothing in this repository has been run against GitHub yet. A real release has not been made.

## One-time setup

1. Make the signing keys on your own computer: `node admin-app/scripts/make-update-keys.mjs`. It prints a PRIVATE and a PUBLIC line and writes nothing.
2. Save the PRIVATE line in your password manager. Put it in the GitHub secret `ADMIN_UPDATE_SIGNING_KEY` (repository Settings, Secrets and variables, Actions, Secrets). Never put it in a file in the repository or in a chat. If it is lost, no new release can be signed: installed apps would need a hand reinstall with a new public key.
3. Paste the PUBLIC line into `admin-app/src/shared/updateKey.ts` as `UPDATE_PUBLIC_KEY` and set `UPDATE_KEY_IS_TEST` to `false`. The file now holds a TEST key (its private half is public in `admin-app/scripts/update-test-key.json`); the workflow and `sign-release.mjs` refuse to publish while the test key is in place.
4. Set the repository variable `ADMIN_CMS_URL` (Settings, Secrets and variables, Actions, Variables) to the CMS server address. It is built into the app.
5. The repository must stay public (the installed apps read releases without a token). The app never contains a token.
6. Only admin app releases should be marked "latest" in this repository: the app asks GitHub for the latest release. The workflow publishes with `--latest`.
7. Install the first signed version by hand on each computer (the installers already installed carry the test key or no updater). From then on they update themselves.

## Cutting a release

1. Change `version` in `admin-app/package.json` (and the lock file: `npm install --package-lock-only`). Commit.
2. Tag: `git tag admin-v0.3.0 && git push origin admin-v0.3.0`. The tag must equal the version; `check-release-tag.mjs` fails the run otherwise.
3. Watch the workflow "Admin app release". When it ends, the Release holds the installers, the `.sig` files and `latest*.yml`.
4. A hand-started run (Actions, Run workflow) only builds and checks signing with the test key; it publishes nothing.

## Rolling back

Updates only go forward (downgrade is off). To undo a bad release: delete or edit the Release so it is no longer "latest" and publish a fixed version with a HIGHER number. An app that already installed the bad version needs the higher one.

## What a refusal looks like

If a file's signature is missing, damaged or made with another key, the Updates card shows "The update could not be verified and was not installed.", the downloaded file is deleted, and that version is not offered again until the app restarts. Nothing is installed.

## Limits and what is not verified

- A `.deb` install does not update itself. macOS is not a target.
- Windows installers are not code-signed with a paid certificate: SmartScreen warns on the first install.
- Verified locally only: the unit tests, the fake feed end to end (up to date, available, download, bad and good signature, ready, install request stubbed), and an AppImage build that produced `latest-linux.yml`.
- NOT verified: a real GitHub release, a real installed app updating itself, Windows, `quitAndInstall` on a real install, the workflow itself, how `net.fetch` handles GitHub's redirect for the `.sig` file.
- Actions are pinned to full commit SHAs checked with `gh api` on 2026-12-15 (checkout, setup-node, upload-artifact, download-artifact). The release is made with the `gh` command, not a third-party action.
