# Chess – Schachcafé

Static installable PWA for local chess and private, asynchronous two-player chess. Version 0.2.0 adds signed, encrypted room events, one-time role binding, optional move-linked messages and a retryable Nostr relay mesh. Local games from 0.1.0 remain separate.

## Play
1. Create a private game on the first device (White). Copy or share the private invitation link.
2. Open that link on the other device or paste it via “Einladung öffnen” (Black).
3. White's app must see the signed join once to sign acceptance; the devices need not be online simultaneously. Both then independently reconstruct the same game and only their own turn can be played. A legal move and optional message form one signed encrypted event.
4. Saved events retry when connectivity returns. “Am Relay gespeichert” means at least one configured relay acknowledged or returned the event, not that the other player read it. At least one shared working, retaining relay is required. “Neu synchronisieren” republishes saved events; the room's relay list may be edited.

Default test relays: wss://relay.damus.io, wss://relay.primal.net, wss://nos.lol. Public relays can reject events, change policies, drop historical messages or be blocked; reachability in Russia without VPN has not been verified. This is a prototype, not an availability or confidentiality guarantee.

## Security and protocol
- A dedicated per-browser Nostr secp256k1 identity is generated with nostr-tools and stored locally. The invitation contains a random 256-bit per-room secret, host public key and suggested relay URLs, in the URL fragment (not a query). The fragment is cleared after successful import. Treat the entire link as a secret: anyone who obtains it can read future or recorded encrypted events and attempt to join before acceptance. Host pins the first verified candidate by signing a unique acceptance. Do not share links publicly.
- NIP-01 regular application-specific kind **7811**, single indexed x tag derived from the room secret and host key. Content is AES-256-GCM (random 96-bit nonce, authenticated context including topic and author, 128-bit tag). All envelopes are signed and checked using the vendored nostr-tools pure BIP340 implementation. Join/accept bind Black to an independent key; moves reference the previous signed event ID and sequence; rule and author checks occur during replay, even when received out of order. Conflicting valid signed branches halt the game. There is no central arbiter.
- The room key is shared; either participant (or anyone with the link) can decrypt, but only the bound key can sign its own moves. No forward secrecy, independently audited protocol, revocation, key recovery or multi-device identity support yet. Nostr relays see event authors, opaque room tag, times, sizes and connection metadata. Relays cannot read the move/message by themselves, but can suppress/withhold events or lie about storage. Device/browser compromise or loss of local storage can expose or lose keys and history. Use one browser profile and one active tab for each player's identity (Web Locks are used when supported).
- This app does not load external scripts; cryptography and chess rules are bundled locally. It only connects to chosen wss relays in private mode. Custom relay addresses in received invitations are confirmed. Security hardening and real two-device Internet testing are still required before trusting sensitive conversations.

## Verification
Automated protocol and rule tests cover invite and tamper validation, author and turn restrictions, out-of-order moves, conflicts, durable room binding, relay migration and failed storage writes. Chromium desktop/mobile integration was exercised with a simulated relay network. A synthetic NIP-01 write/read probe succeeded against all three listed public relays, and an asynchronous handshake and two moves were retrieved after disconnecting and reconnecting separate test clients on nos.lol from the development environment (2026-12-31). This does not verify connectivity from Russia or guarantee relay retention.

## Run locally
Serve this folder on localhost (e.g. `python3 -m http.server 8080`) or via HTTPS. Runtime assets: chess.js v1.4.0 (BSD-2-Clause; see vendor/LICENSE-chess.js), nostr-tools 2.27.0 pure bundle, noble curves/hashes 2.4.0 (see vendor/LICENSE-nostr-sign.txt), subsetted DejaVu Sans chess font (fonts/LICENSE-DejaVu.txt).

## GitHub Pages and release
Settings → Pages → Deploy from a branch → main → / (root). No custom build workflow or runtime CDN required. Site: https://burningspacelemon.github.io/chess/.
Update package.json for each semantic release, run `npm test` and `npm run release`, then commit all relevant files. The release script hashes the complete app shell and generates version.json, release.js and sw.js. The installed app offers a new worker when available; the user applies the update. GitHub Pages requires its own runner/deployment.

Future: checkers, language options, key backup & richer device support, audited protocol, reliable hosting/relay testing in target countries.
