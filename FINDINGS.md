# Zingo Sybyr: Verified Engineering Findings (`FINDINGS.md`)

The wallet baseline is `zingolabs/zingo-pc` at `70630d68`. The Rust fork starts at `zingolabs/zingolib` revision `c50a0bdf1c393eca7a7b9431d723c273582206e2`. The findings distinguish code review, team-reported network runs and automated checks. See [measurements](docs/MEASUREMENTS.md) for sample sizes.

---

## Summary Table

| ID | Component | Severity | Root Cause | Sybyr Fix / Mitigation |
|---|---|---|---|---|
| **F-01** | `upstream 70630d68:public/electron.js:929-961` | **High (Privacy)** | `zns:resolve` calls `zcashname-sdk` directly over nakednet even when Nym 4.0 Mixnet Mode is active | Route all ZNS JSON-RPC `POST` calls through `NetworkAccess::post_with_timeout` over in-process Nym 4.0 (fail closed with `SenderExposed`) |
| **F-02** | `zingolib` `crates/netutils/src/uplink/access.rs` | **High (Capability)** | `NetworkAccess` exposes `get()` (`GET` only); no `POST` method or bounded timeout/size limits for JSON-RPC or binary avatar fetch | Add `NetworkAccess::post_with_timeout` (<= 64 KiB req / <= 1 MiB resp, HTTPS-only, no redirects) and `get_with_timeout` + `LightClient::network_access()` |
| **F-03** | `upstream 70630d68:native/src/lib.rs:2587-2598` (here `2590-2601`) | **Medium (concurrency)** | The price path holds a client read guard across a network wait. | The two new network methods drop the guard before waiting. The host setter uses a separate mutex. |
| **F-04** | `light.zcash.me` vs `zcashname-sdk@0.12.0` | **Medium (Protocol Drift)** | Live `status` returns `{ synced_height, synced, viewing_key, treasury_address }`; `with_proof: true` omitted `proof` in a sample | Pay `treasury_address` from live `status` (never hardcoded/registry address); run `verifyProof()` opportunistically when `proof` is present without throwing when omitted; automatic failover `main.zcashnames.com` <-> `light.zcash.me/zns-mainnet` |
| **F-05** | `zcash.me/api/lookup/<name>` & Electron CSP | **High (Privacy / XSS)** | Profile avatars are hosted on `*.supabase.co`; rendering raw remote `<img src>` leaks user IP and breaks strict `img-src` CSP; unverified handles can carry numeric suffixes (`julian-1782`) | Fetch avatar bytes in Rust over Nym (`mixnet_fetch_bytes`), reject redirects, validate PNG/JPEG/WebP magic bytes <= 256 KiB (NEVER SVG), pass safe `data:` URI to renderer; add **Sybyr Spoof Shield** for homoglyphs, suffixed clones, and ZNS vs Zcash.me address mismatches |
| **F-06** | Shielded History & Unsigned Name-Holder Petitions | **High (Privacy / Integrity)** | Reverse-looking up own wallet UAs or transparent `t`-addresses leaks wallet identity to indexers; third-party JSON petitions over encrypted shielded memos cannot be cryptographically verified without IVK or a standardized viewing-key signature spec | Reverse-lookup ONLY external `sent` UAs with shuffled order + 150-450 ms jitter; explicitly reject spoofable unsigned JSON petitions (citing `buildz.cash/guides/TECHNICAL-GUIDE.md` and `appliedzcash.com/wishlist/signature-login/`) in favor of honest opt-in `sybyr:<name>` Reply-To memos verified on demand |
| **F-07** | `zingolib` `crates/netutils/src/dns.rs:14-41` (Windows 11 / Teredo IPv6) | **High (Availability)** | `resolver_config()` mixes IPv6 Cloudflare/Quad9 DoH/DoT endpoints with `hickory-resolver` defaults (`timeout=5s`, `num_concurrent_reqs=2`); on Windows 11 with a `::/0` Teredo blackhole route (`2606:4700:4700::1111` silently drops packets while IPv4 `1.1.1.1:443` answers in 455 ms), DNS stalls past `INDEXER_CONNECT_TIMEOUT` (10 s) and fails `init_from_b64` | Order IPv4 DoH/DoT servers first and race with `timeout=2s`, `num_concurrent_reqs=4` in `zl-netutils::dns::build_resolver`; on the affected Windows 11 host, DNS lookup completed in `0.51 s` after the change |
| **F-08** | `zcashname-sdk@0.12.0` (`dist/zns.cjs:61-69, 358-368, 612-627`) | **High (Integrity)** | `ZNS.verifyProof()` hashes `reg.name` without checking it matches the queried name, accepts `proof.index = undefined`/`NaN` when `path` is empty, and decodes non-hex `root`/`path` strings to `0x00` bytes without failing | Enforce `result.name === name` in `resolve()`, validate integer `nonce`/`index` and strict 64-char hex `root`/`path` in `defaultVerifyProof()` before calling the SDK, and refuse to accept or cache any `proofVerified === false` response (regression test `AUDIT-01` in `public/znsIdentity.test.js`) |

---

## Detailed Findings

### F-01: Active Nakednet Metadata Leak in `zns:resolve` Even With Nym 4.0 Enabled
* **Location:** `upstream 70630d68:public/electron.js:929-961` (`getZnsClient` / `ipcMain.handle("zns:resolve", ...)` at L939; replaced on `dev` HEAD by `registerZnsIpc` at L947).
* **Observed Behavior:** After upstream merged in-process Nym 4.0 (`zingolabs/zingo-pc` PR #531, `70630d68`), transaction broadcasts and ZEC fiat price fetches route through Nym, while `zns:resolve` still instantiates `new ZNS({ network })` from `zcashname-sdk` and performs direct clearnet/nakednet `fetch()` calls. Uncached ZNS name lookups typed into Send could expose the user's IP address and queried name to the ZNS indexer.
* **Fix in Zingo Sybyr:** Replace direct SDK transport with `public/znsIdentity.js` calling `getNative().mixnet_post(...)` through Nym 4.0 (`fresh exit per call`). All Sybyr directory lookups are strictly fail-closed Nym-only; the Electron IPC contract supports explicit per-call `allowClearnet: true` (never cached) and surfaces a clear route badge (`clearnet` vs `via Nym · X.Xs`).

### F-02: Missing `POST` & Bounded Binary Fetch on `zl-netutils::NetworkAccess`
* **Location:** `zingolabs/zingolib` (`c50a0bdf`), `crates/netutils/src/uplink/access.rs`.
* **Observed Behavior:** `NetworkAccess` provides `get(&self, url: Uri) -> Result<HttpResponse, HttpGetError>` returning raw `hyper::body::Bytes`, which is ideal for binary-safe fetches, but ZNS JSON-RPC requires HTTP `POST` (`application/json`) and bounded deadlines/body limits to protect memory and UX latency.
* **Fix in Zingo Sybyr:** On `mynbaev1989-cell/zingolib` (`feat/mixnet-post` cut cleanly from exact pinned `c50a0bdf`), add `NetworkAccess::post_with_timeout`, `NetworkAccess::get_with_timeout`, optional `content_type` on `HttpResponse`, and `LightClient::network_access(&self) -> Option<NetworkAccess>`. Pin the exact 40-char commit `rev` in `native/Cargo.toml` for upstream-PR reproducibility.

### F-03: `LIGHTCLIENT` Lock Contention During Mixnet HTTP Calls
* **Location:** `upstream 70630d68:native/src/lib.rs:2587-2598` (`HEAD:2590-2601`, `zec_price_over_mixnet`).
* **Effect.** A writer waiting for the same lock may be delayed. The measurements do not quantify the impact on sending or sync.
* **Scope.** `mixnet_post` and `mixnet_fetch_bytes` clone the handle under a read guard in `native/src/lib.rs:2746`. `over_mixnet` waits after the guard drops (`:2756`). `set_zns_custom_host` (`:2832`) validates and updates local state under a mutex. The existing price path is unchanged. See `over_mixnet_drops_the_client_lock_before_block_on` in `native/src/lock_discipline_tests.rs:616`.

### F-04: Live ZNS RPC Schema & `with_proof` Behavior vs SDK Defaults
* **Observed Behavior (verified live 2026-12-18/19):**
  * The [reference run](docs/MEASUREMENTS.md) recorded height 3692522 at `https://main.zcashnames.com` and `https://light.zcash.me/zns-mainnet`. The Testnet sample from `https://light.zcash.me/zns-testnet` recorded height 4761670 and a lookup of `almatymeetup`.
  * `status` returns `{ synced_height, synced, viewing_key, treasury_address }`. Claim payments MUST target `treasury_address` (never a hardcoded/registry address), with `ZNS:claim:<term>:<name>:<ua>` <= 512 UTF-8 bytes and a +2% ZEC/USD volatility buffer (underpayments are refunded minus `100,000` zat fee per `zns-mint`).
  * The Mainnet sample omitted `proof` despite `with_proof: true`.
* **Fix in Zingo Sybyr:** Automatic failover between `main.zcashnames.com` and `light.zcash.me/zns-mainnet`, optional user-configured **Custom HTTPS ZNS Resolver** over Nym, opportunistic `verifyProof()` whenever `proof` is returned (without breaking live resolution when absent), and live `treasury_address` quoting.

### F-05: Avatar IP Leak, CSP Violation & Lookalike Spoofing in Zcash.me Profiles
* **Observed Behavior (verified live on `zechariah`):** `https://zcash.me/api/lookup/zechariah` is Mainnet-only, returns `profile_image_url` hosted on `fpwrazvgrmatlajjzdiq.supabase.co`, and can return empty `links[].label` strings or unverified suffixed usernames (e.g., `julian-1782`). Loading `profile_image_url` in the renderer would both leak the user's IP directly to Supabase and weaken Electron's strict `img-src` CSP.
* **Fix in Zingo Sybyr:** Keep CSP locked down; fetch avatar bytes in Rust over Nym (`mixnet_fetch_bytes` restricted to `zcash.me`, `*.zcash.me`, `*.supabase.co`, no redirects), enforce PNG/JPEG/WebP magic bytes <= 256 KiB (rejecting SVG/HTML), and render as a safe `data:` URI. Never overwrite a ZNS registry address with a Zcash.me address; lock `SendConfirmModal` on mismatch (Attack A3) and alert on Cyrillic/non-ASCII homoglyphs or suffixed clones.

### F-06: Privacy-Safe Reverse Lookup & Why Unsigned Name-Holder Petitions Are Out of Scope
* **Reverse Lookup Risk:** Querying a wallet's own Unified Addresses or transparent `t`-addresses against a ZNS indexer allows even a Nym-proxied indexer to correlate wallet ownership across transactions.
* **Petitions.** An unsigned memo cannot establish authorship. Signature login appears in `buildz.cash/guides/TECHNICAL-GUIDE.md` and `appliedzcash.com/wishlist/signature-login/`. The team did not implement petitions.
* **Scope.** History and Messages check external outgoing UAs on request, with shuffling and 150–450 ms jitter. Receive can submit one wallet UA on request. `VerifyAddressModal` resolves `name.zcash` or `name.zec` before `check_my_address`. A `sybyr:<name>` memo remains sender-supplied after the name resolves.

### F-07: Team-reported Windows 11 Teredo IPv6 timeout and 10 s `INDEXER_CONNECT_TIMEOUT` in `zl-netutils::dns`
* **Location:** `zingolabs/zingolib` (`c50a0bdf`), `crates/netutils/src/dns.rs:14-41` (`resolver_config` / `build_resolver`).
* **Observed Behavior (reproduced live on Windows 11 in Kazakhstan, 2026-12-19):**
  * Windows 11 exposes a connected `Teredo Tunneling Pseudo-Interface` with a default `::/0` IPv6 route that silently drops outbound TCP/443 packets (`2606:4700:4700::1111:443` -> `TIMEOUT`, whereas IPv4 `1.1.1.1:443` succeeds in `455 ms` and `testnet.zec.rocks:443` gRPC `GetLightdInfo` succeeds in `663 ms`).
  * `zl-netutils::dns::resolver_config()` feeds all IPv4 and IPv6 Cloudflare/Quad9 DoH/DoT endpoints into `hickory-resolver` using default `ResolverOpts` (`timeout = 5 s`, `attempts = 2`, `num_concurrent_reqs = 2`). Whenever IPv6 upstreams are selected first, DNS resolution stalls for `10 s` and exhausts `INDEXER_CONNECT_TIMEOUT` (`crates/netutils/src/time.rs:100`), causing `init_from_b64` and `get_latest_block_server` to fail with `tonic::transport::Error(TimedOut)`.
* **Fix in Zingo Sybyr:** In `mynbaev1989-cell/zingolib` (`feat/mixnet-post`, rev `96cf8075`), keep encrypted DoH/DoT (`Resolver::Encrypted`) intact while ordering IPv4 servers ahead of IPv6 and tuning `ResolverOpts` (`timeout = 2 s`, `num_concurrent_reqs = 4`). The team reports `cargo test -p zl-netutils dns::tests` (9/9 passing, live DoH lookup completing in `0.51 s` on the affected Windows 11 host instead of stalling past the 10 s `INDEXER_CONNECT_TIMEOUT`).

### F-08: Permissive Merkle Proof and Cross-Name Validation in `zcashname-sdk@0.12.0`
* **Location:** `zcashname-sdk@0.12.0`, `dist/zns.cjs:61-69` (`hexToBytes`), `358-368` (`verifyProof`), `612-627` (`hashLeaf`).
* **Observed Behavior (reproduced against installed `zcashname-sdk@0.12.0`, 2026-12-19):**
  * `ZNS.verifyProof(reg)` hashes `reg.name` rather than binding verification to the caller's queried name.
  * When `proof.path` is empty, `proof.index` is not checked to be a non-negative integer (`undefined` or `NaN` passes).
  * `hexToBytes()` silently converts invalid hex characters (such as `"zz"`) to `0x00` bytes rather than rejecting malformed 32-byte hashes.
  * Without caller-side guards, a malicious custom resolver could answer a query for `alice` with `{ name: "mallory", address: "u1...", nonce: 1, last_action: "CLAIM", proof: { index: undefined, path: [], root: <hashLeaf(mallory)> } }` and pass verification.
* **Fix in Zingo Sybyr:** In `public/znsIdentity.js` (`resolve()` and `defaultVerifyProof()`), reject any response where `result.name !== undefined && result.name !== name`, require safe non-negative integers for `nonce` and `proof.index`, enforce `BigInt(proof.index) >> BigInt(proof.path.length) === 0n` (closing an additional `zcashname-sdk@0.12.0` gap where high bits of `index >= 2^path.length` are ignored), enforce `/^[0-9a-f]{64}$/i` on `proof.root` and every `proof.path` entry (length `<= 64`), and pass only the allowlisted struct to `zcashname-sdk`. Both layers refuse to trust a failed proof: Electron main sets `proofVerified: false` and refuses to cache the answer, and the renderer (`src/utils/zns.ts`, `src/utils/znsReverse.ts`) rejects any response with `proofVerified === false`. Covered by regression tests `AUDIT-01` and `AUDIT-R5` in `public/znsIdentity.test.js`; full 7-finding advisory (`ZNS-01`–`ZNS-07`), offline PoC, and proposed upstream patch are documented in [`docs/ZCASHNAME_SDK_ADVISORY.md`](docs/ZCASHNAME_SDK_ADVISORY.md).
