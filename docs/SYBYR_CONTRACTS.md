# Zingo Sybyr — Final Architecture & Interface Contracts (v2 · Road to 100)

All line references verified against `zingo-pc` (`HEAD`) and pinned `zingolib` (`1b088d2c63fb`) on **2026-12-18**.

---

## 1. Verified Live External Endpoints & Protocol Facts

| Endpoint | Verified Live Behavior (2026-12-18) | Critical Constraints |
|---|---|---|
| `https://light.zcash.me/zns-testnet` | Synced `4,758,876`. `status` → `{ synced_height, synced, viewing_key, treasury_address }`. `resolve({ query })` works for forward (`"almatymeetup"`), reverse (`"utest1..."` → array of multiple names), and availability (`null`). | `with_proof: true` currently omits `proof` — verify via `zcashname-sdk`'s `verifyProof()` ONLY when `proof` is present; NEVER throw when absent. **ALWAYS pay `treasury_address` from live `status` (NEVER `registryAddress`).** |
| `https://light.zcash.me/zns-mainnet` | Synced `3,689,818`. Same JSON-RPC `POST` schema. | Also support optional user-configured **Custom ZNS Resolver URL** (`https://` port 443, routed via Nym). |
| `https://zcash.me/api/lookup/<name>` | HTTP `GET`, **Mainnet ONLY**. Verified live on `zechariah` (`display_name`, `address_verified: true`, `zns_active: true`, `bio`, `location`, `profile_image_url` on `fpwrazvgrmatlajjzdiq.supabase.co`, `links: [{ platform, label, url }]`). | On `chain === "test"`, do NOT call/mock — return `{ ok: false, reason: "mainnet-only" }`. `label` in `links` can be `""` (render `link.label \|\| link.platform`). Unverified profiles may have suffixed `username` (e.g. `julian-1782`). |
| `zns-mint` (`github.com/zcashme/zns-mint`, `mint/src/treasury/pricing.rs`) | Shielded tx to `treasury_address` with memo `ZNS:claim:<term>:<name>:<ua>` (`term` = `1y`..`99y` or `forever`, `name` = `^[a-z0-9]{1,63}$`, UTF-8 ≤ 512 B, no Ed25519 key needed). | Annual USD len 1..9 / 10+: `[12480, 2720, 920, 472, 188, 112, 48, 32, 24, 18]`; `forever = 4×`. Add **+2% volatility buffer** (underpayments refund minus `100,000` zat fee). At `$643.62/ZEC`, 10+ char `1y` ≈ `0.028 TAZ`. |

---

## 2. Layer 1 — Rust Nym `POST` & Binary Fetch Contract (Track 1)

Mirror the existing GET pipeline (`#![forbid(unsafe_code)]`, `socks5h://` remote DNS, `Role::PriceFetch`, `FETCH_BODY_LIMIT = 1 MiB`, `FETCH_CONNECT_TIMEOUT = 10s`):

1. **`zl-netutils/src/socks5_fetch.rs`** (beside `GetRequest` L113 & `ConduitDial::fetch_response` L233):
   - Add `PostRequest` + `ConduitDial::post_response(url, body, content_type, req_timeout, conn_timeout, body_limit)` (enforce request body `<= 64 KiB`, reuse `classify_error` + `HttpResponse`).
   - Add `ConduitDial::fetch_bytes(url, req_timeout, conn_timeout, body_limit) -> Result<HttpBytesResponse, HttpResponseError>` returning raw `Vec<u8>` + `status` + `content_type` (avoids `String::from_utf8_lossy` at L178 corrupting PNG/JPEG/WebP avatars!).
2. **`zingolib/src/mixnet/fetch.rs`** (L137) & **`zingolib/src/lightclient/mixnet.rs`** (L1106):
   - Add `post_url` + `LightClient::post_over_mixnet` and `fetch_bytes_url` + `LightClient::fetch_bytes_over_mixnet` using `Role::PriceFetch` (fast `session_dial` on `zingo-pc`; automatic 2-exit isolation on `zingo-mobile`).
3. **`native/src/lib.rs`** (beside `mixnet_fetch` L153 & L2574):
   - Export `mixnet_post(url, body, content_type, timeout_ms) -> Promise<String>` → `{ status, body, via_socks5, rtt_ms }`.
   - Export `mixnet_fetch_bytes(url, max_bytes, timeout_ms) -> Promise<String>` → `{ status, content_type, body_base64, via_socks5, rtt_ms }` (no HTTP redirects).
   - Export `set_zns_custom_host(host: Option<String>) -> Result<()>` (stores validated custom HTTPS ZNS host in a Rust `Mutex<Option<String>>`; rejects IP literals, `localhost`, `.local`, userinfo, and ports != 443).
   - **Strict Rust URL & host guard:** require `scheme == "https"`, `port` absent or `443`, `userinfo` absent. `mixnet_post` allows ONLY exact hosts `light.zcash.me`, `zcash.me`, or the registered `custom_zns_host`. `mixnet_fetch_bytes` allows ONLY `zcash.me`, `*.zcash.me`, or `*.supabase.co`. None of these 3 methods is exposed in `public/preload.js` `_ALL_NATIVE_METHODS`.
4. **Upstream-PR Pinning:** Push Rust changes to `https://github.com/mynbaev1989-cell/zingolib` on branch **`feat/mixnet-post`** and pin its exact 40-char `rev` in `native/Cargo.toml` + `native/Cargo.lock` (NEVER leave a `path =` override, or `scripts/stage-nym-proxy.js:36` breaks on fresh clones).

---

## 3. Layer 2 — Electron Main IPC Contract (Track 1)

All logic lives in **`public/znsIdentity.js`** (thin handlers in `public/electron.js` L947; allowlisted in `public/preload.js` L166). Main calls `getNative().mixnet_post` / `mixnet_fetch` / `mixnet_fetch_bytes` directly (`electron.js:1427`).

### Frozen TypeScript Types (shared in `src/utils/zns.ts`)

```ts
export type ZnsRoute = "nym" | "clearnet" | "cache";
export type ZnsTrustVerdict = "verified-match" | "zns-only" | "address-mismatch" | "clearnet-warning";

export type ZnsResolveResult =
  | {
      ok: true;
      address: string;
      route: ZnsRoute;
      rttMs: number;
      txid?: string;
      height?: number;
      expiresAt?: string; // unix seconds string or "none" (forever)
      proofVerified?: boolean;
    }
  | {
      ok: false;
      reason: "not-found" | "network" | "mixnet-unavailable" | "unsupported-chain" | "invalid-name";
      route: ZnsRoute;
    };

export type ZnsReverseEntry = {
  names: Array<{ name: string; txid?: string; height?: number; expiresAt?: string }>;
  route: ZnsRoute;
  rttMs: number;
};

export type ZnsReverseBatchResult =
  | { ok: true; results: Record<string, ZnsReverseEntry> }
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
  avatarDataUri: string | null; // fetched via mixnet_fetch_bytes; PNG/JPEG/WebP magic bytes <= 256 KiB; NEVER SVG
  links: Array<{ platform: string; label: string; url: string }>; // url validated https:// only
};

export type ZnsProfileResult =
  | { ok: true; profile: ZcashMeProfile; addressMismatch: boolean; verdict: ZnsTrustVerdict; route: ZnsRoute; rttMs: number }
  | { ok: false; reason: "not-found" | "mainnet-only" | "mixnet-unavailable" | "network" | "invalid-name"; route: ZnsRoute };

export type ZnsClaimQuoteResult =
  | { ok: true; name: string; available: boolean; treasuryAddress: string; memo: string; term: string; usdPrice: number; estimatedZats: number | null; route: ZnsRoute }
  | { ok: false; reason: "invalid-name" | "invalid-address" | "memo-too-long" | "unsupported-chain" | "mixnet-unavailable" | "network" };

export type ZnsDoctorProbeResult = {
  ok: boolean;
  endpoint: string;
  status?: number;
  rttMs: number;
  viaSocks5?: string;
  syncedHeight?: number;
  viewingKey?: string;
  error?: string;
};
```

### IPC Channels (`public/preload.js` `ALLOWED_INVOKE`)
- `"zns:resolve"` `(name, chain, opts?: { allowClearnet?: boolean }) => Promise<ZnsResolveResult>` — *backward-compatible with 2-arg callers; default fail-closed Nym; 5-min RAM cache; opportunistic `verifyProof()`.*
- `"zns:reverse"` `(addresses: string[], chain, opts?: { allowClearnet?: boolean }) => Promise<ZnsReverseBatchResult>` — *max 20 UAs/call; shuffled query order + 150–450 ms random jitter; 10-min RAM-only TTL cache; fail-closed Nym by default.*
- `"zns:profile"` `(name, chain, opts?: { znsAddress?: string; allowClearnet?: boolean }) => Promise<ZnsProfileResult>` — *mainnet only; dynamically allows exact `profile_image_url` host from response (e.g. `*.supabase.co`) via `mixnet_fetch_bytes`, checks PNG (`89 50 4E 47`) / JPEG (`FF D8 FF`) / WebP (`RIFF..WEBP`) magic bytes `<= 256 KiB`, rejects SVG & redirects.*
- `"zns:claimInfo"` `(name, term, address, chain, opts?: { zecUsdPrice?: number; allowClearnet?: boolean }) => Promise<ZnsClaimQuoteResult>` — *live `resolve` + `status` (`treasury_address`), +2% buffer, memo `<= 512` UTF-8 bytes.*
- `"zns:doctorProbe"` `(chain) => Promise<ZnsDoctorProbeResult>` — *fires live `status` JSON-RPC `POST` via Nym for `Nym Doctor`.*
- `"zns:getResolverConfig"` / `"zns:setResolverUrl"` — *optional Custom HTTPS ZNS Resolver URL (port 443, routed over Nym, calls `set_zns_custom_host`) + live registry `viewingKey`.*

### Opt-In Shielded Memo Reply-To Convention (Track 2 Sender ↔ Track 3 Receiver)
- **Format:** When user explicitly enables *"Include my ZNS Reply-To"* (default **OFF**) in `SendConfirmModal`, prepend line `sybyr:<name>\n` (or exact `sybyr:<name>` if message is empty), where `<name>` matches `/^[a-z0-9]{1,63}$/` and total memo stays `<= 512` UTF-8 bytes.
- **Anti-spoofing in `Messages.tsx`:** Display parsed Reply-To tag honestly as an **unverified sender-supplied handle** (`Reply-To: <name>.zcash`) until the user clicks **Verify / Reply** (which resolves `<name>.zcash` via Nym on demand — zero passive lookups).

---

## 4. Parallel Ownership Map (Zero File Overlap) & Binary Gates

| Track | Owner / AI | Owned Files (Exclusive) | Shared Touchpoints | Binary Pass/Fail Gate |
|---|---|---|---|---|
| **Track 1** (`track1/rust-nym-post`) | Teammate A (Claude Opus 5.5) | Forked `zingolib` (`feat/mixnet-post`: `socks5_fetch.rs`, `mixnet/fetch.rs`, `lightclient/mixnet.rs`), `native/src/lib.rs`, `native/Cargo.toml`, `native/Cargo.lock`, `public/znsIdentity.js`, `public/znsIdentity.test.js` | `public/electron.js` (register 7 IPC handlers), `public/preload.js` (add 6 new channel names) | `cargo test -p zl-netutils --features nym` + `cargo test -p zingolib --features nym mixnet::fetch` + `yarn neon` + `node public/znsIdentity.test.js` (incl. Attacks A1, A2, A4, A5) exit `0` |
| **Track 2** (`track2/send-profile-contacts`) | Teammate B (GPT) | `src/utils/zns.ts`, `src/utils/zns.test.ts`, `src/components/send/components/NameResult.tsx` *(keep props backward-compatible for Dashboard `QuickSend`!)*, `src/components/send/components/ZnsProfileCard.tsx`, `src/components/send/components/SendConfirmModal.tsx` *(Mismatch checkbox lock + opt-in `sybyr:<name>` Reply-To)*, `src/components/send/recheckZnsContacts.ts`, `src/components/addressBook/Addressbook.tsx`, `src/components/addressBook/refreshZnsContacts.ts`, + Jest tests | None (consumes frozen §3 IPC types) | `CI=true node scripts/test.js "zns\|NameResult\|ZnsProfile\|SendConfirm\|Addressbook\|recheckZns\|DashboardExtras" --watchAll=false` (incl. Attack A3) exits `0`; `yarn script:build` exits `0` |
| **Track 3** (`track3/history-claim-qa`) | Teammate C / Architect (Antigravity) | `src/utils/znsReverse.ts` *(strictly external `sent` UAs only — NEVER own UAs or `t`-addresses!)*, `src/components/history/History.tsx`, `src/components/history/components/TransferDrawer.tsx`, `src/components/messages/Messages.tsx` & `MessageCard.tsx` *(sent reverse + `sybyr:<name>` Reply-To + 1-click Reply)*, `src/components/receive/Receive.tsx` *(opt-in own ZNS badge)*, `src/components/receive/components/VerifyAddressModal.tsx` *(ZNS → `check_my_address`)*, `src/components/sideBar/components/MixnetModal.tsx` & `MixnetDoctor.tsx` *(ZNS POST probe)*, `src/components/walletBar/ClaimZnsModal.tsx` *(Should/v1.1)*, `scripts/sybyr-verify.js`, `README.md`, `docs/THREAT_MODEL.md` | `src/components/walletBar/WalletSwitcher.tsx` (Claim button), `src/i18n/translations/{en,ru}.json` (integration pass), `package.json` (`scripts["sybyr:verify"]` only — ZERO dep changes) | `yarn sybyr:verify` (runs all Sybyr Jest tests + `tokens.test.ts` + `LAVAMOAT_GENERATE_POLICY=1` 0-diff + `eslint`) exits `0`; live `ZNS:claim` + shielded memo confirmed on `testnet.zecblock.com` |

---

## 5. Non-Negotiable Privacy & UX Invariants (All Tracks)

1. **Zero passive-screen network leaks (`MixnetDoctor.tsx:74`):** opening `History`, `Messages`, `Receive`, `Addressbook`, or `MixnetDoctor` fires **0** network calls until explicit user action.
2. **Design discipline (`DESIGN.md` + `frontend-design` + `unslop`):** use existing CSS tokens only (`--fg-nym`, `--fg-accent`, `--fg-warning`, `--fg-danger`); sentence case; active verbs; bold visual emphasis reserved strictly for the red **Address Mismatch** alert.
3. **Hard Feature Freeze:** **Sunday Dec 20, 15:00 UTC+5** → fresh-clone test at 15:30 → `humanizer` README pass + SVG diagrams → 2:40 dual-wallet (`Ctrl+K`: Mainnet `zechariah.zcash` + Testnet `zingosybyr.zcash`) demo → Telegram `t.me/zcashkz/595` (tag all 4 teammates) + **2 form submissions** on `buildz.cash/submit` before **21:00 UTC+5**.

---

## 6. Judge-Verification & Upstream Packaging Upgrades (v2.1 · Track 4 / Architect)

To beat 93–96/100 elite submissions on the official ZBW rubric (`Functionality 30%`, `Use of Zcash 25%` [Tie-breaker #1], `Usefulness 20%`, `Privacy & Security 15%`, `Code & Docs 10%`), package these 6 lightweight evidence artifacts before submission:

1. **`FINDINGS.md` + Upstream Draft PR / Compare Link:** Document verified real-code findings `F-01`–`F-06` (`socks5_fetch.rs` GET-only clearnet leak, `from_utf8_lossy` binary avatar corruption, `light.zcash.me` `status`/`with_proof` vs `zcashname-sdk@0.12.0` drift, `*.supabase.co` avatar CSP boundary, shielded History own-UA leak, `Role::PriceFetch` desktop `session_dial` vs mobile 2-exit) and link a clean Draft PR / compare branch (`zingolib` `feat/mixnet-post`).
2. **GitHub Actions CI (`.github/workflows/sybyr-ci.yml`):** Fast Ubuntu CI job running `public/znsIdentity.test.js` (Attacks A1/A2/A4/A5), Sybyr Jest suite (Attack A3), and `tokens.test.ts` (Attack A6) so the submitted commit displays a green ✅ badge directly on GitHub.
3. **Deterministic Test Vectors (`vectors/sybyr-vectors.json` + `SHA256SUMS`):** Shared JSON fixture verified by Rust & Node/Jest covering `ZNS:claim` pricing + 2% buffer across lengths 1..15 + `forever`, SSRF URL rejections, PNG/JPEG/WebP vs SVG magic bytes, address-spoofing mismatch, and `sybyr:<name>` Reply-To parsing.
4. **Multi-Run Measurements (`docs/MEASUREMENTS.md`):** `N = 5` real measured runs comparing Clearnet vs Nym Cold vs Nym Warm (`session_dial`) vs RAM Cache (`0 ms`) on `light.zcash.me` and `zcash.me/api/lookup/zechariah`, plus verified `0` outbound clearnet packets when Nym is enabled.
5. **GitHub Release (`build-weekend-2026`) + `sybyr-verification-build-weekend-2026.zip`:** Attach zipped outputs of `yarn sybyr:verify`, 6-attack security logs, `SHA256SUMS`, `MEASUREMENTS.md`, and live `testnet.zecblock.com` txids to the exact submitted commit so judges can audit every claim in 15 seconds without compiling locally.
6. **High-Signal Telegram + YouTube Packaging:** 2:40 1080p video with a clean 16:9 opening cover (`Clearnet ZNS Leak → Nym Mixnet Identity`), YouTube mirror link, crisp factual Telegram post (`GitHub · Release · Findings · Upstream PR · YouTube` + `@handles` of all 4 teammates), and zero marketing hype.
