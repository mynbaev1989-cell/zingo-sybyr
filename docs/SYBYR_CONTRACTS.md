# Zingo Sybyr: Architecture & Interface Contracts

Verified against upstream `zingolabs/zingo-pc:dev` (`70630d68`) and pinned `zingolabs/zingolib` (`c50a0bdf1c393eca7a7b9431d723c273582206e2`, forked at `mynbaev1989-cell/zingolib:feat/mixnet-post` rev `96cf8075bb110c2f44d59533f4b17581b6f6f8d8`).

## 1. Live External Endpoints & Protocol Constraints

| Endpoint | Verified Live Behavior | Implementation Constraints |
|---|---|---|
| `https://main.zcashnames.com` (failover: `https://light.zcash.me/zns-mainnet`) | Identical JSON-RPC `POST` schema (`status`, `resolve`). | Automatic failover across both mainnet endpoints, plus optional user-configured **Custom ZNS Resolver URL** (`https://` port 443, routed via Nym 4.0). |
| `https://light.zcash.me/zns-testnet` | `status` returns `{ synced_height, synced, viewing_key, treasury_address }`; `resolve({ query })` handles forward names, reverse UAs (array of multiple names), and availability (`null`). | The recorded Mainnet sample omitted `proof` (`F-04`; Testnet proof availability was not established by that benchmark); call `verifyProof()` opportunistically when present without throwing when absent. Claim quotes always fetch `treasury_address` strictly from built-in endpoints (`builtInOnly = true`). |
| `https://zcash.me/api/lookup/<name>` | HTTP `GET`, Mainnet only. Returns `display_name`, `address_verified`, `zns_active`, `bio`, `location`, `profile_image_url` (`*.supabase.co`), and `links`. | On `chain === "test"`, return `{ ok: false, reason: "mainnet-only" }` without mocking. Render `link.label \|\| link.platform`. Flag unverified suffixed clones (e.g. `julian-1782`) and mixed-script/invisible characters in `displayName`. |
| `zns-mint` (`mint/src/treasury/pricing.rs`) | Shielded tx to live `treasury_address` carrying memo `ZNS:claim:<term>:<name>:<ua>` (`term` = `1y`..`5y` or `forever`, `name` = `^[a-z0-9]{1,63}$`, `<= 512` UTF-8 bytes). | Annual USD len 1..9 / 10+: `[12480, 2720, 920, 472, 188, 112, 48, 32, 24, 18]`; `forever = 4x`; `+2%` volatility buffer in integer cents. |

## 2. Layer 1: Rust Nym 4.0 In-Process `POST` & Binary Fetch

The fork starts from upstream `zingolabs/zingolib` rev `c50a0bdf1c393eca7a7b9431d723c273582206e2` (in-process Nym 4.0, no external proxy sidecar; fresh Nym exit per call; raw `hyper::body::Bytes`; fail-closed `HttpGetError::SenderExposed`):

1. **`crates/netutils/src/uplink/access.rs`:** Adds `NetworkAccess::get_with_timeout` and `NetworkAccess::post_with_timeout` (`<= 64 KiB` request, `<= 1 MiB` response, HTTPS only, no HTTP redirects, `HttpGetError::SenderExposed` when Nym is off) and `content_type` on `HttpResponse`.
2. **`crates/netutils/src/dns.rs` (`F-07`):** Orders IPv4 Cloudflare/Quad9 DoH/DoT endpoints ahead of IPv6 with `timeout = 2 s` and `num_concurrent_reqs = 4` so blackholed Windows 11 Teredo IPv6 routes do not stall `INDEXER_CONNECT_TIMEOUT`.
3. **`crates/zingolib`:** Exposes `LightClient::network_access(&self) -> Option<NetworkAccess>`.
4. **`native/src/lib.rs` (beside `NETWORK_STATUS` at HEAD L470; upstream `zec_price_over_mixnet` at HEAD L2590) & `native/src/lock_discipline_tests.rs`:**
   * `mixnet_post` and `mixnet_fetch_bytes` clone `NetworkAccess` under a brief `LIGHTCLIENT` read guard and drop it before `RT.block_on(...)`. `set_zns_custom_host` validates and updates local state synchronously.
   * Rust URL/host guard requires `https:`, port absent or `443`, no userinfo, no IP literals / `localhost` / `.local`, and exact allowlists: `mixnet_post` allows `main.zcashnames.com`, `light.zcash.me`, `zcash.me`, or registered `custom_zns_host`; `mixnet_fetch_bytes` allows `zcash.me`, `*.zcash.me`, or `*.supabase.co`.
   * None of the three native methods is exposed in `public/preload.js`.
5. **Pinning:** All three direct `zingolib` crates in `native/Cargo.toml` (resolving all five workspace crates in `native/Cargo.lock`) pin exact 40-char rev `96cf8075bb110c2f44d59533f4b17581b6f6f8d8` from `mynbaev1989-cell/zingolib`.

## 3. Layer 2: Electron Main IPC Contract

Implementation lives in `public/znsIdentity.js`, wired via `registerZnsIpc` in `public/electron.js` (L947; replaces upstream `70630d68:public/electron.js:929-961`) and allowlisted in `public/preload.js` (`ALLOWED_INVOKE`). Electron Main calls `getNative()` (`public/electron.js` L1453; upstream `70630d68:L1433`) directly.

### Renderer TypeScript Types (`src/utils/zns.ts`)

```ts
export type ZnsRoute = "nym" | "clearnet" | "cache";
export type ZnsTrustVerdict = "verified-match" | "zns-only" | "address-mismatch" | "clearnet-warning";

export type ZnsResolveResult =
  | {
      ok: true;
      address: string;
      route?: ZnsRoute;
      rttMs?: number;
      txid?: string;
      height?: number;
      expiresAt?: string; // unix seconds string or "none" (forever)
      proofVerified?: boolean;
      endpoint?: string;
    }
  | {
      ok: false;
      reason: "not-found" | "network" | "mixnet-unavailable" | "unsupported-chain" | "invalid-name";
      route?: ZnsRoute;
    };

export type ZcashMeProfile = {
  username: string;
  displayName: string | null;
  address: string;
  addressVerified: boolean;
  znsActive: boolean;
  isSuffixedClone: boolean;
  lastVerifiedAt: string | null;
  bio: string | null;
  location: string | null;
  avatarDataUri: string | null; // fetched via mixnet_fetch_bytes OVER NYM; PNG/JPEG/WebP <= 256 KiB; NEVER SVG
  links: Array<{ platform: string; label: string; url: string }>;
};

export type ZnsProfileResult =
  | { ok: true; profile: ZcashMeProfile; addressMismatch: boolean; verdict: ZnsTrustVerdict; route: ZnsRoute; rttMs: number }
  | { ok: false; reason: "not-found" | "mainnet-only" | "mixnet-unavailable" | "network" | "invalid-name"; route: ZnsRoute };
```

### IPC Channels (`public/preload.js` `ALLOWED_INVOKE`)
* `"zns:resolve"` `(name, chain, opts?: { allowClearnet?: boolean; fresh?: boolean; builtInOnly?: boolean })`: fail-closed Nym 4.0 by default; Mainnet failover `main.zcashnames.com` <-> `light.zcash.me/zns-mainnet`; 5-min RAM cache (Nym answers only, bypassed when `fresh: true` or `builtInOnly: true`); opportunistic strict `verifyProof()`. When `builtInOnly: true`, custom resolvers and RAM cache are bypassed, and Mainnet responses are cross-checked against the second built-in indexer when reachable (conflicting valid addresses fail closed; lagging `null` or unreachable peers preserve availability).
* `"zns:reverse"` `(addresses: string[], chain, opts?: { allowClearnet?: boolean })`: max 20 UAs/call; Fisher-Yates shuffle + 150 to 450 ms random jitter; 10-min RAM-only TTL cache; fail-closed Nym 4.0 by default.
* `"zns:profile"` `(name, chain, opts?: { znsAddress?: string; allowClearnet?: boolean })`: Mainnet only; fetches `profile_image_url` over Nym via `mixnet_fetch_bytes`, validates PNG (`89 50 4E 47`) / JPEG (`FF D8 FF`) / WebP (`RIFF..WEBP`) magic bytes `<= 256 KiB`, rejects SVG and redirects, never fetches avatars over clearnet.
* `"zns:claimInfo"` `(name, term, address, chain, opts?: { zecUsdPrice?: number; allowClearnet?: boolean })`: fetches `status` (`treasury_address`) strictly from built-in endpoints (`builtInOnly = true`) so a custom resolver cannot redirect claim payments (and cross-checks the second built-in Mainnet indexer when reachable, blocking conflicting valid addresses); checks availability against built-in endpoints too, applies integer-cents +2% buffer, and enforces the 512-byte Zcash memo ceiling in Electron main (while the Send/Claim UI conservatively caps memos at 511 UTF-8 bytes via `MAX_MEMO_LENGTH`).
* `"zns:doctorProbe"` `(chain)`: fires live `status` JSON-RPC `POST` over Nym 4.0 for `MixnetDoctor`.
* `"zns:getResolverConfig"` `(chain, opts?: { clearLog?: boolean })` / `"zns:setResolverUrl"`: manages optional Custom HTTPS ZNS Resolver URL (port 443, calls `set_zns_custom_host`), returns cached registry `viewingKey` and `recentQueries` (bounded 50-entry RAM-only egress audit log, cleared per chain when `opts.clearLog === true`, never written to disk or exported in copied reports) with zero passive network traffic.

### Opt-In Shielded Memo Reply-To Convention
* When the user enables *"Include my ZNS Reply-To"* (default **OFF**) in `SendConfirmModal`, `getSendManyJSON.ts` prepends `sybyr:<name>\n` (or `sybyr:<name>` if memo is empty), where `<name>` matches `/^[a-z0-9]{1,63}$/` and UTF-8 memo length stays `<= 512` bytes.
* Protocol memos starting with `ZNS:` are never tagged with Reply-To (enforced in both `SendConfirmModal.tsx` and `getSendManyJSON.ts`).
* `MessageCard.tsx` labels incoming `sybyr:<name>` tags explicitly as unverified sender claims even after a Nym lookup checks the destination.

## 4. Module Ownership & Verification Gates

| Layer | Key Modules | Automated Verification |
|---|---|---|
| **Rust & Electron Main** | `mynbaev1989-cell/zingolib:feat/mixnet-post`, `native/src/lib.rs`, `native/src/lock_discipline_tests.rs`, `public/znsIdentity.js`, `public/znsIdentity.test.js`, `public/electron.js`, `public/preload.js` | `cargo test` (`zl-netutils` + `native`), `node public/znsIdentity.test.js` (55 tests), `yarn lint:main`, `scripts/sybyr-e2e.js` |
| **Send, Profile & Contacts** | `src/utils/zns.ts`, `NameResult.tsx`, `ZnsProfileCard.tsx`, `SendConfirmModal.tsx`, `ToAddrBox.tsx`, `getSendManyJSON.ts`, `QuickPanels.tsx`, `Addressbook.tsx`, `refreshZnsContacts.ts` | Jest suites (`zns`, `NameResult`, `ZnsProfileCard`, `SendConfirmModal`, `Addressbook`, `refreshZnsContacts`, `getSendManyJSON`, `DashboardExtras`) |
| **History, Messages, Receive, Doctor & Claim** | `src/utils/znsReverse.ts`, `History.tsx`, `TransferDrawer.tsx`, `Messages.tsx`, `MessageCard.tsx`, `Receive.tsx`, `VerifyAddressModal.tsx`, `MixnetDoctor.tsx`, `MixnetModal.tsx`, `ClaimZnsModal.tsx`, `WalletSwitcher.tsx` | Jest suites (`znsReverse`, `History`, `TransferDrawer`, `Messages`, `Receive`, `VerifyAddressModal`, `MixnetDoctor`, `ClaimZnsModal`) |
| **Verification, Vectors & Evidence** | `scripts/sybyr-verify.js`, `scripts/sybyr-e2e.js`, `scripts/sybyr-bench.js`, `scripts/pack-verification.js`, `vectors/sybyr-vectors.json`, `vectors/SHA256SUMS`, `src/utils/sybyrVectors.test.ts`, `.github/workflows/sybyr-ci.yml`, `FINDINGS.md`, `docs/THREAT_MODEL.md`, `docs/MEASUREMENTS.md`, `docs/UPSTREAM_PR_PLAN.md`, `docs/ZCASHNAME_SDK_ADVISORY.md` | `yarn sybyr:verify` (34 Sybyr Jest suites / 626 tests including `tokens.test.ts`, `I18nProvider.test.tsx`, `spoofShield.test.ts`, `ToAddrBox.test.tsx`, and `sybyrVectors.test.ts`, 28-file renderer no-fetch scan, LavaMoat upstream SHA-256 check, 55 main tests, production vector conformance) + GitHub Actions CI |

## 5. Privacy & Design Invariants
1. **Zero passive-screen ZNS network leaks:** Opening `History`, `Messages`, `Receive`, `Addressbook`, or `MixnetDoctor` fires 0 ZNS / Zcash.me network calls until explicit user action (upstream Mainnet SwapKit `routableChains()` on Address Book and background wallet sync remain separate documented upstream routes).
2. **UI is strictly fail-closed Nym-only:** No renderer screen offers a silent clearnet fallback; `allowClearnet: true` exists only as an explicit opt-in parameter on the Electron IPC contract and is never cached.
3. **Design & supply-chain discipline:** Zero added npm dependencies, 0-diff `lavamoat/webpack/policy.json` (verified by SHA-256), and full `src/theme/tokens.test.ts` compliance.
