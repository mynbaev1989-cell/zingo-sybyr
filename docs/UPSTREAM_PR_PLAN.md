# Zingo Sybyr: Upstream PR Plan

Zingo Sybyr is structured so every layer can move upstream into `zingolabs/zingolib`, `zingolabs/zingo-pc`, and `zcashname-sdk` as small pull requests with an explicit merge order (PR 1 → PR 2 → PR 3 / PR 4), zero new npm dependencies, and zero `lavamoat/webpack/policy.json` changes.

## PR 1: `zingolabs/zingolib` — Nym `POST`/binary fetch and Windows IPv6 DNS failover

* **Open Draft PR:** [`zingolabs/zingolib#3434`](https://github.com/zingolabs/zingolib/pull/3434)
* **Source diff:** [`zingolabs/zingolib:c50a0bdf...mynbaev1989-cell/zingolib:feat/mixnet-post`](https://github.com/zingolabs/zingolib/compare/c50a0bdf1c393eca7a7b9431d723c273582206e2...mynbaev1989-cell:zingolib:feat/mixnet-post)
* **Findings closed:** `F-02`, `F-07`
* **Scope:**
  * Add `NetworkAccess::post_with_timeout` (HTTPS-only, no redirects, `<= 64 KiB` request, `<= 1 MiB` response, fresh Nym exit per call) and `get_with_timeout`.
  * Expose `LightClient::network_access(&self) -> Option<NetworkAccess>` so Neon callers can clone `NetworkAccess(Arc<Inner>)` without holding `LIGHTCLIENT` read guards across awaits.
  * Order IPv4 DoH/DoT servers ahead of IPv6 in `crates/netutils/src/dns.rs` (`timeout = 2 s`, `num_concurrent_reqs = 4`); on the affected Windows 11 host with a Teredo `::/0` blackhole, DNS lookup completed in `0.51 s` instead of tripping the `10 s` `INDEXER_CONNECT_TIMEOUT`.
* **Verification:** `cargo test -p zl-netutils` (`uplink::tests::mixnet_off_refuses_every_get_and_post`, `dns::tests`).

## PR 2: `zingolabs/zingo-pc` — Private Nym 4.0 ZNS transport and Neon bridge (read guard released before I/O)

* **Findings closed:** `F-01`, `F-03`, `F-04`, `F-08`
* **Scope:**
  * Add `mixnet_post`, `mixnet_fetch_bytes`, and `set_zns_custom_host` in `native/src/lib.rs` with Rust-enforced HTTPS:443 allowlist (rejecting IP literals, hex-IPv4, trailing dots, and local TLDs) and `over_mixnet` execution that drops the `LIGHTCLIENT` read guard before network I/O.
  * Replace clearnet `zns:resolve` in `public/electron.js` with `public/znsIdentity.js` (`clearnetFetch: null` in production, `7` typed IPC channels, fail closed when Nym is off, Nym-only 4-second hedged exit retry, bounded RAM cache, automatic failover between `main.zcashnames.com` and `light.zcash.me/zns-mainnet`, strict `defaultVerifyProof` validation). Upstream hardening tracked for PR 2: hedge across the secondary indexer with a retry budget and gate `zns:setResolverUrl` behind main-process presence confirmation.
  * Keep `public/preload.js` free of raw Nym methods (`Attack A1`).
* **Verification:** `cargo test --manifest-path native/Cargo.toml zns_guard_tests`, `node public/znsIdentity.test.js` (`56/56`), `node scripts/sybyr-e2e.js --live`.

## PR 3: `zingolabs/zingo-pc` — Zcash.me verification over Nym, Spoof Shield, and 1-tap refresh

* **Findings closed:** `F-05`
* **Scope:**
  * Render Zcash.me recipient profiles (`ZnsProfileCard`) with avatars fetched inside Rust over Nym (`PNG`/`JPEG`/`WebP` magic-byte verified `<= 256 KiB`, SVG rejected) so renderer CSP stays locked down.
  * Block Cyrillic, Greek, Bidi-isolate, and invisible-character spoofs locally in Send, QuickSend, and `VerifyAddressModal`.
  * Lock `SendConfirmModal` on ZNS vs Zcash.me address mismatches (`Attack A3`) using `skipAvatar: true` so confirmation never blocks on re-downloading an unrendered avatar while keeping ZNS as the address source of truth.
  * Add one-tap shuffled, jittered ZNS contact refresh with review diff in Address Book (`refreshZnsContacts.ts`).
* **Verification:** `yarn sybyr:verify` (includes `tokens.test.ts` and LavaMoat 0-diff check).

## PR 4: `zingolabs/zingo-pc` — Private reverse lookup, opt-in Reply-To, Mixnet Doctor probe, and in-app ZNS claim

* **Findings closed:** `F-04`, `F-06`
* **Scope:**
  * On-demand reverse lookup in History and Messages (`znsReverse.ts`) querying only external `sent` Unified Addresses with shuffle + `150–450 ms` jitter (`0` passive calls on open).
  * Opt-in `sybyr:<name>` shielded memo Reply-To in `SendConfirmModal` (disabled for `ZNS:*` protocol memos and transparent/Deshielded outputs) with explicit Nym verification in Messages.
  * Live ZNS JSON-RPC `POST` health probe and custom HTTPS resolver controls in `MixnetDoctor`.
  * In-app `.zcash` registration (`ClaimZnsModal`) against live built-in `treasury_address`, checking the confirmed payment and re-resolving the registered address via built-in ZNS endpoints, and native `renameWallet`.

## Upstream Report: `zcashname-sdk` and ZNS indexers

* **Findings:** `F-04`, `F-08`
* **Recommended upstream fixes:**
  1. Apply the six proposed fixes (`ZNS-01`–`ZNS-05`, `ZNS-07`) and address the open protocol issue (`ZNS-06`) in [`docs/ZCASHNAME_SDK_ADVISORY.md`](ZCASHNAME_SDK_ADVISORY.md): bind `verifyProof()` to the queried name, reject out-of-bounds `proof.index` (`index >> path.length !== 0`), enforce strict 64-char hex on `root`/`path`, decode UAs with `bech32m.decode(address, 1023)`, and catch invalid base64 in `verifyEd25519`.
  2. Include Merkle `proof` objects in live `main.zcashnames.com` and `light.zcash.me` responses when `with_proof: true` is requested so wallets that cross-check `proof.root` across independent indexers (or an on-chain root commitment) can verify registrations without trusting a single indexer.
