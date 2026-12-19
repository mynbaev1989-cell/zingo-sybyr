# Zingo Sybyr — Verified Engineering Findings (`FINDINGS.md`)

All findings below were verified directly against upstream **`zingolabs/zingo-pc:dev` (`70630d68`)**, pinned **`zingolabs/zingolib` (`c50a0bdf1c393eca7a7b9431d723c273582206e2`)**, `zcashname-sdk@0.12.0`, live ZNS endpoints (`main.zcashnames.com`, `light.zcash.me/zns-mainnet`, `light.zcash.me/zns-testnet`), `zcash.me/api/lookup`, and `buildz.cash/guides/TECHNICAL-GUIDE.md` on **2026-12-18 / 2026-12-19**.

---

## Summary Table

| ID | Component | Severity | Root Cause | Sybyr Fix / Mitigation |
|---|---|---|---|---|
| **F-01** | `public/electron.js:930-961` | **High (Privacy)** | `zns:resolve` calls `zcashname-sdk` directly over nakednet even when Nym 4.0 Mixnet Mode is active | Route all ZNS JSON-RPC `POST` calls through `NetworkAccess::post_with_timeout` over in-process Nym 4.0 (fail closed with `SenderExposed`) |
| **F-02** | `zingolib` `crates/netutils/src/uplink/access.rs` | **High (Capability)** | `NetworkAccess` exposes `get()` (`GET` only); no `POST` method or bounded timeout/size limits for JSON-RPC or binary avatar fetch | Add `NetworkAccess::post_with_timeout` (<= 64 KiB req / <= 1 MiB resp, HTTPS-only, no redirects) and `get_with_timeout` + `LightClient::network_access()` |
| **F-03** | `native/src/lib.rs:2587-2598` | **Medium (Concurrency)** | Blocking `RT.block_on` inside `with_initialized_lightclient_read` holds the `LIGHTCLIENT` read lock across multi-second Nym RTTs | Sybyr's new ZNS methods (`mixnet_post`, `mixnet_fetch_bytes`, `set_zns_custom_host`) clone `NetworkAccess(Arc<Inner>)` and release the read guard BEFORE `RT.block_on` (verified by `lock_discipline_tests.rs`); upstream `zec_price_over_mixnet` keeps its original locking behavior |
| **F-04** | `light.zcash.me` vs `zcashname-sdk@0.12.0` | **Medium (Protocol Drift)** | Live `status` returns `{ synced_height, synced, viewing_key, treasury_address }`; `with_proof: true` currently omits `proof` | Pay `treasury_address` from live `status` (never hardcoded/registry address); run `verifyProof()` opportunistically when `proof` is present without throwing when omitted; automatic failover `main.zcashnames.com` <-> `light.zcash.me/zns-mainnet` |
| **F-05** | `zcash.me/api/lookup/<name>` & Electron CSP | **High (Privacy / XSS)** | Profile avatars are hosted on `*.supabase.co`; rendering raw remote `<img src>` leaks user IP and breaks strict `img-src` CSP; unverified handles can carry numeric suffixes (`julian-1782`) | Fetch avatar bytes in Rust over Nym (`mixnet_fetch_bytes`), reject redirects, validate PNG/JPEG/WebP magic bytes <= 256 KiB (NEVER SVG), pass safe `data:` URI to renderer; add **Sybyr Spoof Shield** for homoglyphs, suffixed clones, and ZNS vs Zcash.me address mismatches |
| **F-06** | Shielded History & Unsigned Name-Holder Petitions | **High (Privacy / Integrity)** | Reverse-looking up own wallet UAs or transparent `t`-addresses leaks wallet identity to indexers; third-party JSON petitions over encrypted shielded memos cannot be cryptographically verified without IVK or a standardized viewing-key signature spec | Reverse-lookup ONLY external `sent` UAs with shuffled order + 150-450 ms jitter; explicitly reject spoofable unsigned JSON petitions (citing `buildz.cash/guides/TECHNICAL-GUIDE.md` and `appliedzcash.com/wishlist/signature-login/`) in favor of honest opt-in `sybyr:<name>` Reply-To memos verified on demand |
| **F-07** | `zingolib` `crates/netutils/src/dns.rs:14-41` (Windows 11 / Teredo IPv6) | **High (Availability)** | `resolver_config()` mixes IPv6 Cloudflare/Quad9 DoH/DoT endpoints with `hickory-resolver` defaults (`timeout=5s`, `num_concurrent_reqs=2`); on Windows 11 with a `::/0` Teredo blackhole route (`2606:4700:4700::1111` silently drops packets while IPv4 `1.1.1.1:443` answers in 455 ms), DNS stalls past `INDEXER_CONNECT_TIMEOUT` (10 s) and fails `init_from_b64` | Order IPv4 DoH/DoT servers first and race with `timeout=2s`, `num_concurrent_reqs=4` in `zl-netutils::dns::build_resolver` so blackholed IPv6 routes never stall wallet open |

---

## Detailed Findings

### F-01: Active Nakednet Metadata Leak in `zns:resolve` Even With Nym 4.0 Enabled
* **Location:** `public/electron.js:930-961` (`getZnsClient` / `ipcMain.handle("zns:resolve", ...)`).
* **Observed Behavior:** After upstream merged in-process Nym 4.0 (`zingolabs/zingo-pc` PR #531, `70630d68`), transaction broadcasts and ZEC fiat price fetches route through Nym, while `zns:resolve` still instantiates `new ZNS({ network })` from `zcashname-sdk` and performs direct clearnet/nakednet `fetch()` calls. Every recipient typed into Send leaks the user's IP address and intended counterparty to the ZNS indexer.
* **Fix in Zingo Sybyr:** Replace direct SDK transport with `public/znsIdentity.js` calling `getNative().mixnet_post(...)` through Nym 4.0 (`fresh exit per call`). When Nym is off, lookups fail closed (`mixnet-unavailable`) unless the user explicitly opts into clearnet and sees a clear route indicator (`clearnet` vs `via Nym · X.Xs`).

### F-02: Missing `POST` & Bounded Binary Fetch on `zl-netutils::NetworkAccess`
* **Location:** `zingolabs/zingolib` (`c50a0bdf`), `crates/netutils/src/uplink/access.rs`.
* **Observed Behavior:** `NetworkAccess` provides `get(&self, url: Uri) -> Result<HttpResponse, HttpGetError>` returning raw `hyper::body::Bytes`, which is ideal for binary-safe fetches, but ZNS JSON-RPC requires HTTP `POST` (`application/json`) and bounded deadlines/body limits to protect memory and UX latency.
* **Fix in Zingo Sybyr:** On `mynbaev1989-cell/zingolib` (`feat/mixnet-post` cut cleanly from exact pinned `c50a0bdf`), add `NetworkAccess::post_with_timeout`, `NetworkAccess::get_with_timeout`, optional `content_type` on `HttpResponse`, and `LightClient::network_access(&self) -> Option<NetworkAccess>`. Pin the exact 40-char commit `rev` in `native/Cargo.toml` for upstream-PR reproducibility.

### F-03: `LIGHTCLIENT` Lock Contention During Mixnet HTTP Calls
* **Location:** `native/src/lib.rs:2587-2598` (`zec_price_over_mixnet`).
* **Observed Behavior:** Holding `with_initialized_lightclient_read` across `RT.block_on(...)` blocks exclusive write-lock operations (`send`, `stop_sync`, wallet switch) for the entire 1–3 s Nym mixnet round trip.
* **Fix in Zingo Sybyr:** Following the same lock-free pattern used by `NETWORK_STATUS` (`native/src/lib.rs:467`), Sybyr's new ZNS network methods (`mixnet_post`, `mixnet_fetch_bytes`, `set_zns_custom_host`) clone `NetworkAccess(Arc<Inner>)` and release the `LIGHTCLIENT` read guard before awaiting Nym I/O (guarded against regressions in `native/src/lock_discipline_tests.rs`). The existing upstream `zec_price_over_mixnet` function retains its original locking behavior to keep the upstream diff minimal and remains a candidate for a separate upstream PR.

### F-04: Live ZNS RPC Schema & `with_proof` Behavior vs SDK Defaults
* **Observed Behavior (verified live 2026-12-18/19):**
  * `https://main.zcashnames.com` (synced `3,689,818+`) and `https://light.zcash.me/zns-mainnet` serve identical JSON-RPC `POST` schemas; `https://light.zcash.me/zns-testnet` (synced `4,758,876+`) resolves live testnet registrations (`almatymeetup`, `almatyvoter`).
  * `status` returns `{ synced_height, synced, viewing_key, treasury_address }`. Claim payments MUST target `treasury_address` (never a hardcoded/registry address), with `ZNS:claim:<term>:<name>:<ua>` <= 512 UTF-8 bytes and a +2% ZEC/USD volatility buffer (underpayments are refunded minus `100,000` zat fee per `zns-mint`).
  * Calling `resolve` with `with_proof: true` currently omits `proof` from live responses.
* **Fix in Zingo Sybyr:** Automatic failover between `main.zcashnames.com` and `light.zcash.me/zns-mainnet`, optional user-configured **Custom HTTPS ZNS Resolver** over Nym, opportunistic `verifyProof()` whenever `proof` is returned (without breaking live resolution when absent), and live `treasury_address` quoting.

### F-05: Avatar IP Leak, CSP Violation & Lookalike Spoofing in Zcash.me Profiles
* **Observed Behavior (verified live on `zechariah`):** `https://zcash.me/api/lookup/zechariah` is Mainnet-only, returns `profile_image_url` hosted on `fpwrazvgrmatlajjzdiq.supabase.co`, and can return empty `links[].label` strings or unverified suffixed usernames (e.g., `julian-1782`). Loading `profile_image_url` in the renderer would both leak the user's IP directly to Supabase and weaken Electron's strict `img-src` CSP.
* **Fix in Zingo Sybyr:** Keep CSP locked down; fetch avatar bytes in Rust over Nym (`mixnet_fetch_bytes` restricted to `zcash.me`, `*.zcash.me`, `*.supabase.co`, no redirects), enforce PNG/JPEG/WebP magic bytes <= 256 KiB (rejecting SVG/HTML), and render as a safe `data:` URI. Never overwrite a ZNS registry address with a Zcash.me address; lock `SendConfirmModal` on mismatch (Attack A3) and alert on Cyrillic/non-ASCII homoglyphs or suffixed clones.

### F-06: Privacy-Safe Reverse Lookup & Why Unsigned Name-Holder Petitions Are Out of Scope
* **Reverse Lookup Risk:** Querying a wallet's own Unified Addresses or transparent `t`-addresses against a ZNS indexer allows even a Nym-proxied indexer to correlate wallet ownership across transactions.
* **Unsigned Petitions Risk:** As explicitly documented in `buildz.cash/guides/TECHNICAL-GUIDE.md` (*Technical Limitations: Signature login — wishlist feature requiring broader wallet support*) and `appliedzcash.com/wishlist/signature-login/`, Zcash does not yet have a standardized wallet-wide viewing-key message-signing ZIP. Importing unauthenticated third-party JSON petition files without cryptographic proof of ZNS ownership allows trivial signature forgery.
* **Fix in Zingo Sybyr:** Reverse-lookup ONLY external `sent` Unified Addresses with explicit user trigger (0 passive network calls), randomized query order, and 150–450 ms inter-request jitter. For authenticated identity communication, ship opt-in shielded `sybyr:<name>` Reply-To memos clearly labeled as unverified sender claims until resolved on demand over Nym, plus `VerifyAddressModal` (`name.zcash` -> `check_my_address`) — zero fake cryptography.

### F-07: Windows 11 Teredo IPv6 Blackhole Triggers Deterministic 10 s `INDEXER_CONNECT_TIMEOUT` in `zl-netutils::dns`
* **Location:** `zingolabs/zingolib` (`c50a0bdf`), `crates/netutils/src/dns.rs:14-41` (`resolver_config` / `build_resolver`).
* **Observed Behavior (reproduced live on Windows 11 in Kazakhstan, 2026-12-19):**
  * Windows 11 exposes a connected `Teredo Tunneling Pseudo-Interface` with a default `::/0` IPv6 route that silently drops outbound TCP/443 packets (`2606:4700:4700::1111:443` -> `TIMEOUT`, whereas IPv4 `1.1.1.1:443` succeeds in `455 ms` and `testnet.zec.rocks:443` gRPC `GetLightdInfo` succeeds in `663 ms`).
  * `zl-netutils::dns::resolver_config()` feeds all IPv4 and IPv6 Cloudflare/Quad9 DoH/DoT endpoints into `hickory-resolver` using default `ResolverOpts` (`timeout = 5 s`, `attempts = 2`, `num_concurrent_reqs = 2`). Whenever IPv6 upstreams are selected first, DNS resolution stalls for `10 s` and exhausts `INDEXER_CONNECT_TIMEOUT` (`crates/netutils/src/time.rs:100`), causing `init_from_b64` and `get_latest_block_server` to fail with `tonic::transport::Error(TimedOut)`.
* **Fix in Zingo Sybyr:** In `mynbaev1989-cell/zingolib` (`feat/mixnet-post`), keep encrypted DoH/DoT (`Resolver::Encrypted`) intact while ordering IPv4 servers ahead of IPv6 and tuning `ResolverOpts` (`timeout = 2 s`, `num_concurrent_reqs = 4`) so a dead Teredo IPv6 path fails over cleanly within ~2 s instead of timing out wallet startup.
