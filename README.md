# Chess – Schachcafé

Fresh, static installable PWA. Version 0.1.0 is a **local-only test foundation**, not yet multiplayer.
Legal chess moves and optional messages are stored together on this device. No account, external request or relay in this release. The board and conversation live in localStorage. Never treat the browser storage as a backup.

## Run locally
Serve this folder on localhost (e.g. `python3 -m http.server 8080`) and open it in a browser. Use HTTPS for actual deployment. All runtime assets are self-hosted, including chess.js v1.4.0 (BSD-2-Clause, see vendor/LICENSE-chess.js).

## GitHub Pages
Select Settings → Pages → Deploy from a branch → main → / (root). No custom Actions workflow or build step is required. The site is served from the repository root at https://burningspacelemon.github.io/chess/.

## Release
Update package.json for each semantic release, run `npm test` and `npm run release`, then commit the files. The release script regenerates version.json, release.js and sw.js using the exact contents of the app. A new service worker precaches all assets and offers an update when ready. The installed app shows version and build ID. The current version remains active until the user applies the update. GitHub Pages still requires its own runner/deployment; new repository reachability is not assumed.

Future: durable identities, private invites, relay transport, checkers, language options and tested synchronization before use across countries.
