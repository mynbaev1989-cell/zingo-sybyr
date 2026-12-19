# Zingo Sybyr — Final Architecture & Interface Contracts (v2.3 · Nym 4.0 Official `dev`)

All line references verified against official `zingolabs/zingo-pc:dev` (`70630d68`, merged as `55be17c7`) and exact pinned `zingolabs/zingolib` rev `c50a0bdf1c393eca7a7b9431d723c273582206e2` (`crates/netutils/src/uplink/access.rs`, branched at `mynbaev1989-cell/zingolib:feat/mixnet-post`) on **2026-12-19**.

---

## 1. Verified Live External Endpoints & Protocol Facts

| Endpoint | Verified Live Behavior (2026-12-18/19) | Critical Constraints |
|---|---|---|
| `https://main.zcashnames.com` (failover: `https://light.zcash.me/zns-mainnet`) | Synced `3,689,818+`. Same JSON-RPC `POST` schema. | Support automatic failover between both mainnet endpoints + optional user-configured **Custom ZNS Resolver URL** (`https://` port 443, routed via Nym 4.0). |
| `https://light.zcash.me/zns-testnet` | Synced `4,758,876+`. `status` → `{ synced_height, synced, viewing_key, treasury_address }`. `resolve({ query })` works for forward (`"almatymeetup"`), reverse (`"utest1..."` → array of multiple names), and availability (`null`). | `with_proof: true` currently omits `proof` — verify via `zcashname-sdk`'s `verifyProof()` ONLY when `proof` is present; NEVER throw when absent. **ALWAYS pay `treasury_address` from live `status` (NEVER `registryAddress`).** |
| `https://zcash.me/api/lookup/<name>` | HTTP `GET`, **Mainnet ONLY**. Verified live on `zechariah` (`display_name`, `address_verified: true`, `zns_active: true`, `bio`, `location`, `profile_image_url` on `fpwrazvgrmatlajjzdiq.supabase.co`, `links: [{ platform, label, url }]`). | On `chain === "test"`, do NOT call/mock — return `{ ok: false, reason: "mainnet-only" }`. `label` in `links` can be `""` (render `link.label \|\| link.platform`). Unverified profiles may have suffixed `username` (e.g. `julian-1782`) — flag visually. |
| `zns-mint` (`github.com/zcashme/zns-mint`, `mint/src/treasury/pricing.rs`) | Shielded tx to `treasury_address` with memo `ZNS:claim:<term>:<name>:<ua>` (`term` = `1y`..`99y` or `forever`, `name` = `^[a-z0-9]{1,63}$`, UTF-8 ≤ 512 B, no Ed25519 key needed). | Annual USD len 1..9 / 10+: `[12480, 2720, 920, 472, 188, 112, 48, 32, 24, 18]`; `forever = 4×`. Add **+2% volatility buffer** (underpayments refund minus `100,000` zat fee). At `$643.62/ZEC`, 10+ char `1y` ≈ `0.028 TAZ`. |

---

## 2. Layer 1 — Rust Nym 4.0 In-Process `POST` & Binary Fetch Contract (Track 1)

Built cleanly on exact pinned `zingolabs/zingolib` rev `c50a0bdf1c393eca7a7b9431d723c273582206e2` (in-process Nym 4.0 — **no `nym-proxy.exe` sidecar**; `NetworkAccess` uses a **fresh Nym exit per call** and returns raw `hyper::body::Bytes` natively, fail-closed with `HttpGetError::SenderExposed`, matching 100% of `native/Cargo.toml` NU8 crate versions):

1. **`crates/netutils/src/uplink/access.rs`** (beside `NetworkAccess::get` L192 & `fetch` L290):
   - Extend `HttpResponse` (or add `content_type: Option<String>`) while preserving `status: http::StatusCode` and raw `body: Bytes` (zero UTF-8 corruption for PNG/JPEG/WebP avatars!).
   - Add `NetworkAccess::get_with_timeout(&self, url: Uri, deadline: Duration, max_bytes: usize) -> Result<HttpResponse, HttpGetError>` (fresh Nym exit per call, no HTTP redirects, `SenderExposed` when `self.0.nym` is `None`).
   - Add `NetworkAccess::post_with_timeout(&self, url: Uri, body: Bytes, content_type: &str, deadline: Duration) -> Result<HttpResponse, HttpGetError>` (enforce request body `<= 64 KiB`, response body `<= 1 MiB`, `https` only, no HTTP redirects, fresh Nym exit per call, fail-closed `SenderExposed`).
   - Unit tests in `zl-netutils`: `NotHttps`, `SenderExposed` (mixnet off), `BodyTooLarge` (`> 64 KiB` req & `> 1 MiB` resp), valid `POST` construction.
2. **`crates/zingolib`**:
   - Expose `LightClient::network_access(&self) -> Option<NetworkAccess>` (cloning `NetworkAccess(Arc<Inner>)` cleanly).
3. **`native/src/lib.rs`** (beside `NETWORK_STATUS` L467 & `zec_price_over_mixnet` L166/L2587) & **`native/src/lock_discipline_tests.rs`**:
   - **Lock-free Neon bridge:** clone `NetworkAccess` under a minimal `LIGHTCLIENT` read-lock (or store beside `NETWORK_STATUS`), **drop the lock guard BEFORE `RT.block_on(...)`** so 1–2s Nym HTTP calls NEVER stall wallet sync or sends! Add explicit lock-discipline test in `native/src/lock_discipline_tests.rs`.
   - Export `mixnet_post(url, body, content_type, timeout_ms) -> Promise<String>` → `{ status, body, rtt_ms }`.
   - Export `mixnet_fetch_bytes(url, max_bytes, timeout_ms) -> Promise<String>` → `{ status, content_type, body_base64, rtt_ms }` (no HTTP redirects).
   - Export `set_zns_custom_host(host: Option<String>) -> Result<()>` (stores validated custom HTTPS ZNS host in a Rust `Mutex<Option<String>>`; rejects IP literals, `localhost`, `.local`, userinfo, and ports != 443).
   - **Strict Rust URL & host guard:** require `scheme == "https"`, `port` absent or `443`, `userinfo` absent. `mixnet_post` allows ONLY exact hosts `main.zcashnames.com`, `light.zcash.me`, `zcash.me`, or registered `custom_zns_host`. `mixnet_fetch_bytes` allows ONLY `zcash.me`, `*.zcash.me`, or `*.supabase.co`. None of these 3 methods is exposed in `public/preload.js` `_ALL_NATIVE_METHODS` (L8).
4. **Upstream-PR Pinning:** Push Rust changes to `https://github.com/mynbaev1989-cell/zingolib` on branch **`feat/mixnet-post`** (already created from exact `c50a0bdf1c393eca7a7b9431d723c273582206e2`) and pin its exact 40-char `rev` in `native/Cargo.toml` + `native/Cargo.lock` (NEVER leave `path =`).

---

## 3. Layer 2 — Electron Main IPC Contract (Track 1)

All logic lives in **`public/znsIdentity.js`** (thin handlers in `public/electron.js` L939; allowlisted in `public/preload.js` L166). Main calls `getNative().mixnet_post` / `mixnet_fetch_bytes` / `set_zns_custom_host` directly (`electron.js:1433`).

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
      endpoint?: string;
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
  isSuffixedClone: boolean; // true if username has numeric suffix mismatch (e.g. julian-1782 vs julian)
  lastVerifiedAt: string | null;
  bio: string | null;
  location: string | null;
  avatarDataUri: string | null; // fetched via mixnet_fetch_bytes OVER NYM; PNG/JPEG/WebP magic bytes <= 256 KiB; NEVER SVG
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
  syncedHeight?: number;
  viewingKey?: string;
  error?: string;
};
```

### IPC Channels (`public/preload.js` `ALLOWED_INVOKE`)
- `"zns:resolve"` `(name, chain, opts?: { allowClearnet?: boolean }) => Promise<ZnsResolveResult>` — *backward-compatible with 2-arg callers; default fail-closed Nym 4.0; Mainnet failover `main.zcashnames.com` ↔ `light.zcash.me/zns-mainnet`; 5-min RAM cache; opportunistic `verifyProof()`.*
- `"zns:reverse"` `(addresses: string[], chain, opts?: { allowClearnet?: boolean }) => Promise<ZnsReverseBatchResult>` — *max 20 UAs/call; shuffled query order + 150–450 ms random jitter; 10-min RAM-only TTL cache; fail-closed Nym 4.0 by default.*
- `"zns:profile"` `(name, chain, opts?: { znsAddress?: string; allowClearnet?: boolean }) => Promise<ZnsProfileResult>` — *mainnet only; fetches `profile_image_url` OVER NYM via `mixnet_fetch_bytes` (`zcash.me`, `*.zcash.me`, `*.supabase.co`), verifies PNG (`89 50 4E 47`) / JPEG (`FF D8 FF`) / WebP (`RIFF..WEBP`) magic bytes `<= 256 KiB`, rejects SVG & redirects.*
- `"zns:claimInfo"` `(name, term, address, chain, opts?: { zecUsdPrice?: number; allowClearnet?: boolean }) => Promise<ZnsClaimQuoteResult>` — *live `resolve` + `status` (`treasury_address`), +2% buffer, memo `<= 512` UTF-8 bytes.*
- `"zns:doctorProbe"` `(chain) => Promise<ZnsDoctorProbeResult>` — *fires live `status` JSON-RPC `POST` over Nym 4.0 for `Nym Doctor`.*
- `"zns:getResolverConfig"` / `"zns:setResolverUrl"` — *optional Custom HTTPS ZNS Resolver URL (port 443, routed over Nym 4.0, calls `set_zns_custom_host`) + live registry `viewingKey`.*

### Opt-In Shielded Memo Reply-To Convention (Track 2 Sender ↔ Track 3 Receiver)
- **Format:** When user explicitly enables *"Include my ZNS Reply-To"* (default **OFF**) in `SendConfirmModal`, prepend line `sybyr:<name>\n` (or exact `sybyr:<name>` if message is empty), where `<name>` matches `/^[a-z0-9]{1,63}$/` and total memo stays `<= 512` UTF-8 bytes.
- **Anti-spoofing in `Messages.tsx`:** Display parsed Reply-To tag honestly as an **unverified sender-supplied handle** (`Reply-To: <name>.zcash`) until the user clicks **Verify / Reply** (which resolves `<name>.zcash` via Nym on demand — zero passive lookups).

---

## 4. Parallel Ownership Map (4 People · Zero File Overlap) & Binary Gates

| Track | Role / Skills | Owned Files (Exclusive) | Shared Touchpoints | Binary Pass/Fail Gate |
|---|---|---|---|---|
| **Track 1** (`track1/rust-nym-post`) | `@Novichok-prog` (Claude Pro · Opus 5.5)<br>Rust + Electron IPC<br>*`ponytail`, `systematic-debugging`, `security-audit`* | Forked `zingolib` (`feat/mixnet-post` off `c50a0bdf1c393eca7a7b9431d723c273582206e2`: `crates/netutils/src/uplink/access.rs`, `crates/zingolib`), `native/src/lib.rs`, `native/src/lock_discipline_tests.rs`, `native/Cargo.toml`, `native/Cargo.lock`, `public/znsIdentity.js`, `public/znsIdentity.test.js` | `public/electron.js` (register 7 IPC handlers), `public/preload.js` (add 6 new channel names) | `cargo test -p zl-netutils --features nym` + `cargo test --manifest-path native/Cargo.toml` + `yarn neon` + `node public/znsIdentity.test.js` (Attacks A1, A2, A4, A5) exit `0` |
| **Track 2** (`track2/send-profile-contacts`) | `@erasyltregali-art` (ChatGPT Plus · Astra 6.3)<br>Send + Spoof Shield + Contacts<br>*`ponytail`, `systematic-debugging`, `unslop`* | `src/utils/zns.ts`, `src/utils/zns.test.ts`, `src/components/send/components/NameResult.tsx` *(keep `QuickSend` props compat + 350ms debounce + stale-ID cancel + retry)*, `src/components/send/components/ZnsProfileCard.tsx` *(4-state Trust Verdict + **Sybyr Spoof Shield** Cyrillic homoglyphs & suffixed clones)*, `src/components/send/components/SendConfirmModal.tsx` *(Mismatch lock + opt-in `sybyr:<name>` Reply-To)*, `src/components/send/recheckZnsContacts.ts`, `src/components/addressBook/Addressbook.tsx`, `src/components/addressBook/refreshZnsContacts.ts` *(shuffle + 150–450ms jitter + diff review)*, + Jest tests | None (consumes frozen §3 IPC types) | `CI=true node scripts/test.js "zns\|NameResult\|ZnsProfile\|SendConfirm\|Addressbook\|recheckZns\|DashboardExtras" --watchAll=false` (incl. Attack A3 + homoglyph test) exits `0`; `yarn script:build` exits `0` |
| **Track 3** (`track3/history-claim-qa`) | `@orazymbetayatolla-stack` (ChatGPT Plus · Astra 6.3)<br>History + Messages + Receive + Claim<br>*`ponytail`, `systematic-debugging`, `unslop`* | `src/utils/znsReverse.ts` *(external `sent` UAs only — NEVER own UAs or `t`-addresses!)*, `src/components/history/History.tsx`, `src/components/history/components/TransferDrawer.tsx`, `src/components/messages/Messages.tsx` & `MessageCard.tsx` *(sent reverse + `sybyr:<name>` Reply-To + 1-click Reply)*, `src/components/receive/Receive.tsx` *(opt-in own ZNS badge)*, `src/components/receive/components/VerifyAddressModal.tsx` *(ZNS → `check_my_address`)*, `src/components/sideBar/components/MixnetModal.tsx` & `MixnetDoctor.tsx` *(integrate `ZNS POST` probe into new `Run diagnostics` + Custom Resolver)*, `src/components/walletBar/ClaimZnsModal.tsx` *(with opt-in checkbox "Use `<name>.zcash` as my wallet name" calling native `renameWallet(currentWallet.id, "<name>.zcash")`)* | `src/components/walletBar/WalletSwitcher.tsx` (Claim button + pass `renameWallet`), `src/i18n/translations/{en,ru}.json` (integration pass) | Jest tests for `znsReverse`, `History`, `Messages`, `Receive`, `VerifyAddress`, `MixnetDoctor`, `ClaimZns` exit `0`; `yarn script:build` exits `0` |
| **Track 4** (`dev` · Architect / QA / Release / Docs) | `@mynbaev1989-cell` (Antigravity · Gemini)<br>Integration + Security + CI + Demo<br>*`security-audit`, `readme-design`, `humanizer`* | `scripts/sybyr-e2e.js` *(SES `lockdown` + throwing `forbiddenFetch` spy proving 0 clearnet calls on live `native.node`)*, `scripts/sybyr-verify.js`, `.github/workflows/sybyr-ci.yml`, `vectors/sybyr-vectors.json`, `vectors/SHA256SUMS`, `FINDINGS.md`, `docs/THREAT_MODEL.md`, `docs/MEASUREMENTS.md`, `README.md` *(strict 7-section `/guides/PROJECT-README-TEMPLATE.md` + Rule 4.4 Upstream & AI Disclosure)* | `package.json` (`scripts["sybyr:verify"]` only — ZERO dep changes) | `yarn sybyr:verify` (all Jest + `tokens.test.ts` + `znsIdentity.test.js` + `LAVAMOAT_GENERATE_POLICY=1` 0-diff + `eslint` + `sybyr-e2e.js`) exits `0`; green GitHub Actions CI; live closed-loop `ZNS:claim → renameWallet → resolve → check_my_address → shielded memo` confirmed on `testnet.zecblock.com` |

---

## 5. Non-Negotiable Privacy & UX Invariants (All Tracks)

1. **Zero passive-screen network leaks (`MixnetDoctor.tsx`):** opening `History`, `Messages`, `Receive`, `Addressbook`, or `MixnetDoctor` fires **0** network calls until explicit user action.
2. **Design discipline (`DESIGN.md` + `unslop`):** use existing CSS tokens only (`--fg-nym`, `--fg-accent`, `--fg-warning`, `--fg-danger`); sentence case; active verbs; do NOT rebrand Zingo's theme; reserve red bold emphasis strictly for **Address Mismatch** and **Homoglyph Spoof** alerts.
3. **Hard Feature Freeze:** **Sunday Dec 20, 15:00 UTC+5** → fresh-clone test at 15:30 → `humanizer` README pass (7 official sections from `/guides/PROJECT-README-TEMPLATE.md` + Rule 4.4 Upstream & AI Disclosure) + SVG diagrams → 2:40 dual-wallet (`Ctrl+K`: Mainnet `zechariah.zcash` with avatar OVER NYM + Testnet live closed loop `zingosybyr.zcash` + wallet rename) demo → Telegram `t.me/zcashkz/595` (tag all 4 teammates) + `buildz.cash/submit` (both `Identity, Access & Communication` and `Zingo × Zcash Name Service Challenge`, all 4 Luma emails, verify exact commit on default branch `dev`) before **21:00 UTC+5**.

---

## 6. Judge-Verification & Upstream Packaging Upgrades (v2.3 · Track 4)

To score **95–99/100** on the official ZBW rubric (`Functionality 30%`, `Use of Zcash 25%` [Tie-breaker #1], `Usefulness 20%`, `Privacy & Security 15%`, `Code & Docs 10%`):

1. **`FINDINGS.md` + Upstream Draft PR:** Document verified real-code findings `F-01`–`F-06` (`zns:resolve` nakednet leak in `electron.js:939` even after Nym 4.0 PR #531, missing `POST` on `NetworkAccess`, `light.zcash.me` `status`/`with_proof` vs `zcashname-sdk@0.12.0` drift, `*.supabase.co` avatar CSP boundary, shielded History own-UA leak, and why third-party shielded petitions require an unstandardized viewing-key signature spec per `buildz.cash/guides/TECHNICAL-GUIDE.md` & `appliedzcash.com/wishlist/signature-login/`) + open a clean Draft PR / compare link (`zingolib` `feat/mixnet-post`).
2. **Green GitHub Actions CI (`.github/workflows/sybyr-ci.yml`):** Fast Ubuntu CI job running `public/znsIdentity.test.js` (Attacks A1/A2/A4/A5), Sybyr Jest suite (Attack A3 + Spoof Shield), and `tokens.test.ts` (Attack A6) directly on the submitted commit.
3. **SES-Lockdown Live E2E Proof (`scripts/sybyr-e2e.js`):** Boots compiled `src/native.node` under SES `lockdown` with a throwing `forbiddenFetch` spy, verifying `mixnet_post` (`almatymeetup`), `mixnet_fetch_bytes` (live avatar of `zechariah` OVER NYM!), SSRF host rejection, and fail-closed `SenderExposed` with `0` clearnet calls.
4. **Deterministic Test Vectors (`vectors/sybyr-vectors.json` + `SHA256SUMS`):** Shared JSON fixtures verified by Rust & Node/Jest (`ZNS:claim` pricing + 2% buffer, SSRF rejections, PNG/JPEG/WebP vs SVG magic bytes, address mismatch, Cyrillic homoglyphs, `sybyr:<name>` Reply-To).
5. **Multi-Run & Socket Measurements (`docs/MEASUREMENTS.md`):** `N = 5` real runs (Nym 4.0 fresh-exit vs RAM cache `0 ms`) on `main.zcashnames.com`, `light.zcash.me/zns-testnet`, and `zcash.me/api/lookup/zechariah`, plus empirical Electron `webRequest` / OS socket audit confirming `0` outbound nakednet packets when Nym is enabled.
6. **GitHub Release (`build-weekend-2026`) + `sybyr-verification-build-weekend-2026.zip` + 16:9 YouTube Mirror:** Attach zipped verification logs, `SHA256SUMS`, `MEASUREMENTS.md`, and live `testnet.zecblock.com` txids to the exact submitted commit, plus a crisp 2:40 1080p live walkthrough video (`GitHub · Release · Findings · Upstream PR · YouTube` + all 4 `@handles`).
