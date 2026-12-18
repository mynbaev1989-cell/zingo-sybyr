# Zingo Sybyr — Frozen Architecture & Interface Contracts

All line references verified against `zingo-pc` (commit `HEAD`) and pinned `zingolib` (`1b088d2c63fb`) on **2026-12-18**.

---

## 1. Verified Live External Endpoints

| Endpoint | Verified Behavior (2026-12-18) | Notes & Constraints |
|---|---|---|
| `https://light.zcash.me/zns-testnet` | Synced `4,758,876`. JSON-RPC `POST`: `status` → `{ synced_height, synced, viewing_key, treasury_address }`; `resolve({ query })` works for forward (`"almatymeetup"`), reverse (`"utest1..."`), and availability (`null`). | `with_proof: true` currently returns **no `proof` field** — verify Merkle proof ONLY if `proof` is present; NEVER throw when absent. |
| `https://light.zcash.me/zns-mainnet` | Synced `3,689,818`. Same JSON-RPC `POST` schema. | Used for mainnet forward/reverse/status. |
| `https://zcash.me/api/lookup/<name>` | HTTP `GET`. Mainnet directory ONLY. Returns `200` `{ username, display_name, address, address_verified, zns_active, last_verified_at, bio, location, profile_image_url, links }` or `404` `{"error":"not_found"}`. | On `chain === "test"`, do NOT call or mock — return `{ ok: false, reason: "mainnet-only" }`. |
| `zns-mint` (`github.com/zcashme/zns-mint`, `mint/src/treasury/pricing.rs`) | Shielded tx to `treasury_address` with memo `ZNS:claim:<term>:<name>:<ua>` (`term` = `1y`..`99y` or `forever`, `name` = `^[a-z0-9]{1,63}$`). | Annual USD by length 1..9 / 10+: `[12480, 2720, 920, 472, 188, 112, 48, 32, 24, 18]`; `forever = 4×` annual. `zats = usd * ceil(1e8 / usd_per_zec)` (+2% safety buffer). No Ed25519 key needed. |

---

## 2. Layer 1 — Rust Nym `POST` Contract (Track 1)

Mirror the existing GET pipeline verbatim (`#![forbid(unsafe_code)]`, `socks5h://` remote DNS, `FETCH_BODY_LIMIT = 1 MiB`, `FETCH_CONNECT_TIMEOUT = 10s`):

1. **`zl-netutils/src/socks5_fetch.rs`** (beside `GetRequest` at L113 and `ConduitDial::fetch_response` at L233):
   - Add `PostRequest` and `ConduitDial::post_response(&self, url: &str, body: &str, content_type: &str, request_timeout: Duration, connect_timeout: Duration, body_limit: usize) -> Result<HttpResponse, HttpResponseError>`.
   - Enforce request body limit (`<= 64 KiB`) before sending; reuse `classify_error` + `HttpResponse`.
2. **`zingolib/src/mixnet/fetch.rs`** (beside `fetch_url` at L137) & **`zingolib/src/lightclient/mixnet.rs`** (beside `fetch_over_mixnet` at L1106):
   - Add `post_url(...)` (reusing `acquire_fetch_client`, `close_arbitrated`, `close_unrecorded`) and `LightClient::post_over_mixnet(&self, url: http::Uri, body: String, content_type: String, timeout: Duration) -> Result<MixnetFetch, LightClientError>`.
3. **`native/src/lib.rs`** (beside `mixnet_fetch` at L153 & L2574):
   - Export `mixnet_post(url: String, body: String, content_type: String, timeout_ms: f64) -> Promise<String>`.
   - **Host allowlist inside Rust:** accept ONLY `https` port 443 and exact hosts `light.zcash.me`, `zcash.me`. Reject all others before touching Nym.
   - Return identical JSON shape to `mixnet_fetch` (L2589): `{ "status": u16, "body": String, "via_socks5": String, "rtt_ms": u64 }`.
4. **Pinning:** Push `zingolib` changes to our public GitHub fork and pin its commit rev in `native/Cargo.toml` + `native/Cargo.lock` so fresh clones build via `yarn setup && yarn build`.

---

## 3. Layer 2 — Electron Main IPC Contract (Track 1)

All new logic lives in **`public/znsIdentity.js`** (called from thin handlers in `public/electron.js` L947 and allowlisted in `public/preload.js` L166). Main invokes `getNative().mixnet_post` / `mixnet_fetch` directly (`electron.js` L1427); **`mixnet_post` is NOT added to `_ALL_NATIVE_METHODS` in `preload.js`**.

### Frozen TypeScript Types (shared in `src/utils/zns.ts`)

```ts
export type ZnsRoute = "nym" | "clearnet" | "cache";

export type ZnsResolveResult =
  | {
      ok: true;
      address: string;
      route: ZnsRoute;
      rttMs: number;
      txid?: string;
      height?: number;
      expiresAt?: string;
      proofVerified?: boolean;
    }
  | {
      ok: false;
      reason: "not-found" | "network" | "mixnet-unavailable" | "unsupported-chain" | "invalid-name";
      route: ZnsRoute;
    };

export type ZnsReverseBatchResult =
  | { ok: true; results: Record<string, { names: string[]; route: ZnsRoute; rttMs: number }> }
  | { ok: false; reason: "mixnet-unavailable" | "network" | "unsupported-chain" };

export type ZcashMeProfile = {
  username: string;
  displayName: string | null;
  address: string;
  addressVerified: boolean;
  znsActive: boolean;
  lastVerifiedAt: string | null;
  bio: string | null;
  location: string | null;
  avatarDataUri: string | null; // proxied via Nym in main: PNG/JPEG/WebP <= 256 KB, NEVER SVG
  links: Array<{ label?: string; url: string }>;
};

export type ZnsProfileResult =
  | { ok: true; profile: ZcashMeProfile; addressMismatch: boolean; route: ZnsRoute; rttMs: number }
  | { ok: false; reason: "not-found" | "mainnet-only" | "mixnet-unavailable" | "network" | "invalid-name"; route: ZnsRoute };

export type ZnsClaimQuoteResult =
  | { ok: true; name: string; available: boolean; treasuryAddress: string; memo: string; term: string; usdPrice: number; estimatedZats: number | null; route: ZnsRoute }
  | { ok: false; reason: "invalid-name" | "invalid-address" | "unsupported-chain" | "mixnet-unavailable" | "network" };
```

### IPC Channels (`public/preload.js` `ALLOWED_INVOKE`)
- `"zns:resolve"` `(name: string, chain: string, opts?: { allowClearnet?: boolean }) => Promise<ZnsResolveResult>` — *backward-compatible with existing 2-arg callers; default `allowClearnet: false` (fail-closed Nym when mixnet is active).*
- `"zns:reverse"` `(addresses: string[], chain: string, opts?: { allowClearnet?: boolean }) => Promise<ZnsReverseBatchResult>` — *max 20 addresses per call; staggered 150–450 ms jitter between Nym RPC calls; main-process 10-min TTL cache; fail-closed (`allowClearnet: false`) by default.*
- `"zns:profile"` `(name: string, chain: string, opts?: { znsAddress?: string; allowClearnet?: boolean }) => Promise<ZnsProfileResult>` — *mainnet only; fetches `https://zcash.me/api/lookup/<name>` via Nym; validates avatar magic bytes (PNG/JPEG/WebP, <= 256 KB) before base64 data URI.*
- `"zns:claimInfo"` `(name: string, term: string, address: string, chain: string, opts?: { zecUsdPrice?: number; allowClearnet?: boolean }) => Promise<ZnsClaimQuoteResult>` — *queries `resolve` + `status` via Nym, formats `ZNS:claim:<term>:<name>:<address>`, computes USD & zats quote.*

---

## 4. Parallel Ownership Map (Zero File Overlap) & Binary Gates

| Track | Owner / AI | Owned Files (Exclusive) | Shared Integration Touchpoints | Binary Pass/Fail Gate |
|---|---|---|---|---|
| **Track 1** (`track1/rust-nym-post`) | Teammate A (Claude Opus 5.5) | Forked `zingolib` (`socks5_fetch.rs`, `mixnet/fetch.rs`, `lightclient/mixnet.rs`), `native/src/lib.rs`, `native/Cargo.toml`, `native/Cargo.lock`, `public/znsIdentity.js`, `public/znsIdentity.test.js` | `public/electron.js` (register 4 IPC handlers), `public/preload.js` (add 3 channel names) | `cargo test -p zl-netutils --features nym` + `cargo test -p zingolib --features nym mixnet::fetch` + `yarn neon` + `node public/znsIdentity.test.js` ALL exit 0 |
| **Track 2** (`track2/send-profile-contacts`) | Teammate B (GPT) | `src/utils/zns.ts`, `src/utils/zns.test.ts`, `src/components/send/components/NameResult.tsx`, `src/components/send/components/ZnsProfileCard.tsx`, `src/components/send/components/SendConfirmModal.tsx`, `src/components/send/recheckZnsContacts.ts`, `src/components/addressBook/Addressbook.tsx`, `src/components/addressBook/refreshZnsContacts.ts`, + tests | None (consumes frozen IPC types from §3) | `CI=true node scripts/test.js "zns|NameResult|SendConfirm|Addressbook|recheckZns" --watchAll=false` exits 0; `yarn script:build` exits 0 |
| **Track 3** (`track3/history-claim-qa`) | Teammate C / Architect (Antigravity) | `src/utils/znsReverse.ts`, `src/utils/znsReverse.test.ts`, `src/components/history/History.tsx`, `src/components/history/components/TransferRow.tsx`, `src/components/walletBar/ClaimZnsModal.tsx` *(Should/v1.1)*, `README.md`, `docs/THREAT_MODEL.md` | `src/components/walletBar/WalletSwitcher.tsx` (1 button for Claim modal, only after Must passes) | `CI=true node scripts/test.js "znsReverse|History|ClaimZns" --watchAll=false` exits 0; `LAVAMOAT_GENERATE_POLICY=1 yarn script:build && git diff --exit-code -- lavamoat/webpack/policy.json` exits 0; live testnet tx confirmed on `testnet.zecblock.com` |

---

## 5. Integration Sequence (No Merge Conflicts)

1. **All 3 tracks start in parallel** using the frozen TypeScript types in §3 (Tracks 2 & 3 mock IPC responses in Jest unit tests via `src/__mocks__/electronBridge.ts` — never in production runtime).
2. **Gate 1 (Sat evening):** Chief Architect reviews & merges `track1` → `track2` → `track3` into `main`, runs full `yarn neon && yarn script:build && yarn test:run`.
3. **Gate 2 (Sun 15:00 UTC+5 — Feature Freeze):** Security/privacy audit (0 secrets, 0 new deps, LavaMoat clean, live Nym + Testnet TAZ run) → record ≤ 2:50 demo → post to `t.me/zcashkz/595` → submit **twice** on `buildz.cash/submit` (`Zingo × ZNS` + `Identity, Access & Communication`) with `git rev-parse HEAD` before **21:00 UTC+5**.
