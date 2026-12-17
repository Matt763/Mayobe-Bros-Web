# Mayobe Bros Admin (desktop app)

Electron + Svelte app the team uses to write and publish posts. Development: `npm run build`, `npm test`, `npm run typecheck`, `npx playwright test`. The server it talks to is `../cms-worker/`.

## Updates

The installed app looks for a new version 30 seconds after it opens and then every 6 hours. It never downloads or installs by itself.

How an update arrives:

1. A banner appears ("Version 0.3.0 is available."). The same information is on Account & Security, in the Updates card, with a "Check now" button.
2. Press **Download**. The app downloads in the background while you keep working.
3. The app then checks the file against the Mayobe Bros signature built into it. A file with a missing or wrong signature is deleted, is not installed, and the app says "The update could not be verified and was not installed." That version is not offered again until the app is restarted.
4. When it is ready, press **Restart to update** (the app saves your open draft first and asks if it cannot), or **Install when I close the app**.

Which installs update themselves:

| Install | Updates itself |
| --- | --- |
| Windows installer (NSIS) | Yes |
| Linux AppImage | Yes |
| Linux .deb | No. The Updates card says so and links to the download page. Install the new .deb by hand. |
| macOS | Not supported (no signed build). |
| A development run (`electron-vite dev`) | No. |

Windows: the installer is not code-signed with a paid certificate, so Windows SmartScreen shows a warning the first time ("Windows protected your PC"). Choose "More info", then "Run anyway". Updates after that install without the warning, because the app checks them against its own signature.

The release steps for the owner are in `../docs/admin-app-releases.md`.

Testing without a release: `node scripts/fake-update-server.mjs 9.9.9 good` starts a local feed; run an unpackaged app with `MB_UPDATE_FEED_URL=<printed address>` (and `APPIMAGE=<any file>` on Linux). A packaged app ignores that variable.
