# Zingo Sybyr — Team & AI Agent Rules (`AGENTS.md`)

**Project:** Zingo Sybyr ("Sybyr" = Kazakh for *whisper*) — privacy-first ZNS identity layer for Zingo PC.
**Base Version:** Official `zingolabs/zingo-pc:dev` (`70630d68`, merged as `55be17c7`, Nym 4.0 in-process + PR #531/#533, no `nym-proxy.exe`) & `zingolabs/zingolib` rev `c50a0bdf1c393eca7a7b9431d723c273582206e2` (`mynbaev1989-cell/zingolib` branch `feat/mixnet-post`).
**Event:** Zcash Build Weekend Kazakhstan · Cutoff: **2026-12-20 23:59 UTC+5** (feature freeze: **2026-12-20 15:00 UTC+5**).
**Dual entry (same repo, commit, demo at `buildz.cash/submit`):**
1. **Zingo × Zcash Name Service Challenge** ($700)
2. **Identity, Access & Communication** ($650)

Read `docs/SYBYR_CONTRACTS.md` (v2.3) before writing code. All 4 teammates follow this file as the single source of truth.

## 1. Environment & Verified Commands

Repo root: `zingo-pc/` (Windows 11 / macOS / Linux, Node 24/22, Yarn 1.22, Rust stable, CMake 4.4).
On Windows, keep Cargo artifacts outside OneDrive:
```powershell
$env:CARGO_TARGET_DIR = "C:\Users\Public\zingo-target"
```
- **Build native Rust addon (includes in-process Nym 4.0 — no `yarn mixnet` needed!):** `yarn neon`
- **Build frontend bundle:** `yarn script:build` (or `node scripts/generate-swapkit-secrets.js; node scripts/stage-ses.js; node scripts/build.js`)
- **Run app:** `yarn start`
- **Run Jest tests:** `$env:CI='true'; node scripts/test.js <path> --watchAll=false`
- **Run Rust tests (in forked zingolib):** `cargo test -p zl-netutils --features nym` and `cargo test -p zingolib --features nym`
- **Run Neon lock-discipline tests:** `cargo test --manifest-path native/Cargo.toml`
- **LavaMoat CI check:** `LAVAMOAT_GENERATE_POLICY=1 yarn script:build` → `git diff --exit-code -- lavamoat/webpack/policy.json`
- **Unified Sybyr gate (Track 4):** `yarn sybyr:verify` (add `--e2e` for offline SES native checks or `--live` for live Nym 4.0 E2E)

## 2. Hard Invariants (NEVER Violate)

1. **ZERO new npm dependencies.** Do not modify `package.json` dependencies or break `lavamoat/webpack/policy.json`.
2. **Preserve CSP & SES lockdown.** NEVER add external hosts to `connect-src` or `img-src`, and NEVER call external `fetch()` from the renderer (`src/`). All network I/O runs in Electron main (`public/znsIdentity.js`) or Rust (`native/src/lib.rs`).
3. **No open proxy & lock-free Neon.** `mixnet_post`, `mixnet_fetch_bytes`, and `set_zns_custom_host` stay in main process (`getNative()`); do NOT expose them in `public/preload.js`. Always clone `NetworkAccess` and **drop the `LIGHTCLIENT` lock BEFORE `RT.block_on`**. Enforce HTTPS port 443, no userinfo, no private/IP hosts: `mixnet_post` allows exact `main.zcashnames.com`, `light.zcash.me`, `zcash.me`, or registered custom ZNS host; `mixnet_fetch_bytes` allows `zcash.me`, `*.zcash.me`, `*.supabase.co` (no redirects, PNG/JPEG/WebP magic bytes ≤ 256 KiB, NEVER SVG).
4. **Fail-closed privacy & zero passive screen ZNS leaks.** Every ZNS and Zcash.me lookup routes over Nym 4.0 (`fresh exit per call`) by default (`HttpGetError::SenderExposed` when Nym is off). Nakednet/clearnet fallback is ONLY allowed on explicit user opt-in, and UI MUST display the true route (`via Nym · X.Xs` vs `clearnet`). Opening `History`, `Messages`, `Receive`, `Addressbook`, or `MixnetDoctor` fires **0** ZNS/Zcash.me network calls (startup migration of legacy ZNS contacts, upstream SwapKit `routableChains()`, and wallet sync remain separate documented routes). Multi-recipient pre-send rechecks, Reverse Lookup, and Address Book Refresh MUST shuffle + jitter (150–450 ms).
5. **Anti-spoofing & shielded privacy invariants.** ZNS registry is always source of truth — NEVER overwrite a ZNS address with a `zcash.me` address; lock `SendConfirmModal` on ZNS vs `zcash.me` mismatch AND whenever a ZNS name cannot be rechecked over Nym (`unchecked`) until explicit acknowledgement; warn on Cyrillic/non-ASCII homoglyphs, URI `.zcash`/`.zec` suffix spoofs, and unverified suffixed handles. In `History`/`Messages`, reverse-lookup ONLY external `sent` Unified Addresses (NEVER own UAs or `t`-addresses).
6. **Follow `DESIGN.md` & `src/theme/tokens.css`.** Do NOT rebrand Zingo or break `tokens.test.ts`. Reuse existing UI primitives (`src/components/ui/*`). Preserve `NameResult` prop compatibility for Dashboard `QuickSend`.
7. **Upstream-PR cleanliness & zero secrets.** Pin exact 40-char `zingolib` `rev` in `native/Cargo.toml` + `Cargo.lock` (NEVER leave `path =`). Never fake txids, Nym routes, or profiles. Never commit seeds, private keys, tokens, or personal phone/email data.

## 3. Team Workflow & Branch Isolation (4-Person Parallel Split)

- **Track 1 (`track1/rust-nym-post`) — `@Novichok-prog` (Claude Pro · Opus 5.5):** Forked `zingolib` (`mynbaev1989-cell/zingolib`, branch `feat/mixnet-post` cut from `c50a0bdf1c393eca7a7b9431d723c273582206e2`: `NetworkAccess::post_with_timeout` / `get_with_timeout` + `LightClient::network_access`) + lock-free `native/src/lib.rs` + `lock_discipline_tests.rs` + `public/znsIdentity.js` (7 IPC handlers, Mainnet failover, avatar bytes over Nym) + `public/znsIdentity.test.js`. *Skills: `ponytail`, `systematic-debugging`, `security-audit`.*
- **Track 2 (`track2/send-profile-contacts`) — `@erasyltregali-art` (ChatGPT Plus · Astra 6.3):** `src/utils/zns.ts` + Send/QuickSend 4-state `ZnsProfileCard.tsx` + debounce/cancel + **Sybyr Spoof Shield** (homoglyphs/suffixes) + `SendConfirmModal.tsx` (Mismatch lock + opt-in `sybyr:<name>` Reply-To) + 1-tap Address Book Refresh (shuffle/jitter + diff) + Jest tests. *Skills: `ponytail`, `systematic-debugging`, `unslop`.*
- **Track 3 (`track3/history-claim-qa`) — `@orazymbetayatolla-stack` (ChatGPT Plus · Astra 6.3):** Private Reverse Lookup (`znsReverse.ts`, `History.tsx`, `TransferDrawer.tsx`, `Messages.tsx` + 1-click Reply) + `Receive.tsx` own-ZNS badge + `VerifyAddressModal.tsx` (`check_my_address`) + `MixnetDoctor` ZNS POST probe & Custom Resolver + `ClaimZnsModal.tsx` (with native `renameWallet` opt-in *"Use `<name>.zcash` as my wallet name"*). *Skills: `ponytail`, `systematic-debugging`, `unslop`.*
- **Track 4 (`dev` — Chief Architect / QA / Release / Docs & Demo) — `@mynbaev1989-cell` (Antigravity · Gemini):** Integration merges into `dev`, native `yarn neon` builds, `scripts/sybyr-e2e.js` (SES `forbiddenFetch` spy), `scripts/sybyr-verify.js`, `.github/workflows/sybyr-ci.yml`, `vectors/sybyr-vectors.json` + `SHA256SUMS`, `FINDINGS.md` + upstream PR plan, `THREAT_MODEL.md`, `MEASUREMENTS.md` (`N=5` + 0-clearnet audit), verification bundle `dist-verify/sybyr-verification-build-weekend-2026.zip` (planned GitHub Release `build-weekend-2026`), 7-section `README.md` (official `/guides/PROJECT-README-TEMPLATE.md` + Rule 4.4 Upstream & AI Disclosure), live Testnet TAZ closed loop & demo. *Skills: `security-audit`, `readme-design`, `humanizer`.*

## 4. Merge & Stop Gates

- Never commit directly to `main`; merge track branches into `dev` at Gate 1 (Sat 20:00 UTC+5).
- **Do NOT touch files owned by another track** (see §4 file map in `docs/SYBYR_CONTRACTS.md`).
- **Stop & ask Chief Architect before:** changing any contract in `docs/SYBYR_CONTRACTS.md`, touching `package.json`, altering `public/preload.js` allowlists outside the spec, or changing `native/Cargo.toml` pinning.
- **Scope cut rule:** `ClaimZnsModal.tsx` starts ONLY after Tracks 1–3 Must items pass tests. Local JSON Name-Holder Petitions without IVK memo verification remain explicitly out of scope (documented in `THREAT_MODEL.md`).
