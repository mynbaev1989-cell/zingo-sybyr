# Zingo Sybyr — Team & AI Agent Rules (`AGENTS.md`)

**Project:** Zingo Sybyr ("Sybyr" = Kazakh for *whisper*) — privacy-first ZNS identity layer for Zingo PC.
**Event:** Zcash Build Weekend Kazakhstan · Cutoff: **2026-12-20 23:59 UTC+5** (feature freeze: **2026-12-20 15:00 UTC+5**).
**Dual submission (same repo, commit, demo):**
1. **Zingo × Zcash Name Service Challenge** ($700)
2. **Identity, Access & Communication** ($650)

Read `docs/SYBYR_CONTRACTS.md` (v2 · Road to 100) before writing code. All 3 teammates (Antigravity / Claude Opus 5.5 / GPT) follow this file as the single source of truth.

## 1. Environment & Verified Commands

Repo root: `zingo-pc/` (Windows 11, Node 24/22, Yarn 1.22, Rust stable, CMake 4.4).
On Windows, keep Cargo artifacts outside OneDrive:
```powershell
$env:CARGO_TARGET_DIR = "C:\Users\Public\zingo-target"
```
- **Build native Rust addon:** `yarn neon`
- **Build frontend bundle:** `yarn script:build` (or `node scripts/generate-swapkit-secrets.js; node scripts/stage-ses.js; node scripts/build.js`)
- **Build Nym proxy:** `yarn mixnet`
- **Run app:** `yarn start`
- **Run Jest tests:** `$env:CI='true'; node scripts/test.js <path> --watchAll=false`
- **Run Rust tests (in forked zingolib):** `cargo test -p zl-netutils --features nym` and `cargo test -p zingolib --features nym mixnet::fetch`
- **LavaMoat CI check:** `LAVAMOAT_GENERATE_POLICY=1 yarn script:build` → `git diff --exit-code -- lavamoat/webpack/policy.json`
- **Unified Sybyr gate (added by Track 3):** `yarn sybyr:verify`

## 2. Hard Invariants (NEVER Violate)

1. **ZERO new npm dependencies.** Do not modify `package.json` dependencies or break `lavamoat/webpack/policy.json`.
2. **Preserve CSP & SES lockdown.** NEVER add external hosts to `connect-src` or `img-src`, and NEVER call external `fetch()` from the renderer (`src/`). All network I/O runs in Electron main (`public/znsIdentity.js`) or Rust (`native/src/lib.rs`).
3. **No open proxy.** `mixnet_post`, `mixnet_fetch_bytes`, and `set_zns_custom_host` stay in main process (`getNative()`); do NOT expose them in `public/preload.js`. Enforce HTTPS port 443 only, no userinfo, no private/IP hosts: `mixnet_post` allows exact `light.zcash.me`, `zcash.me`, or explicitly configured custom ZNS host; `mixnet_fetch_bytes` allows `zcash.me`, `*.zcash.me`, `*.supabase.co` (no redirects, magic-bytes PNG/JPEG/WebP ≤ 256 KiB, NEVER SVG).
4. **Fail-closed privacy & zero passive leaks.** Reverse lookup and Zcash.me lookups MUST route through Nym; clearnet fallback is ONLY allowed on explicit user opt-in, and UI MUST display the true route (`via Nym · X.Xs` vs `clearnet`). Opening `History`, `Messages`, `Receive`, `Addressbook`, or `MixnetDoctor` fires **0** network calls.
5. **Anti-spoofing & shielded privacy invariants.** ZNS registry is always source of truth — NEVER overwrite a ZNS address with a `zcash.me` profile address; lock `SendConfirmModal` on mismatch until explicit checkbox. In `History`/`Messages`, reverse-lookup ONLY external `sent` Unified Addresses (NEVER own UAs or `t`-addresses).
6. **Follow `DESIGN.md` & `src/theme/tokens.css`.** Reuse existing UI primitives (`src/components/ui/*`: `Badge`, `AlertBanner`, `Button`, `Modal`, `Switch`, `Avatar`). Preserve `NameResult` prop compatibility for Dashboard `QuickSend`.
7. **Upstream-PR cleanliness & zero secrets.** Pin exact 40-char `zingolib` `rev` in `native/Cargo.toml` + `Cargo.lock` (NEVER leave a `path =` override, or `stage-nym-proxy.js` breaks). Never fake txids, Nym routes, or profiles. Never commit seeds, private keys, tokens, or personal phone/email data.

## 3. Team Workflow & Branch Isolation (3 Parallel Tracks)

- **Chief AI Architect (Antigravity / Gemini 4 Neon XHigh):** owns `AGENTS.md`, `docs/SYBYR_CONTRACTS.md`, Track 3, integration merges, security/privacy review, and final release checks.
- **Track 1 (`track1/rust-nym-post` — Claude Opus 5.5):** Rust `POST` + binary `fetch_bytes` over Nym (`zingolib` `feat/mixnet-post` + `native/src/lib.rs`) + Electron main `public/znsIdentity.js` + IPC registration (`public/electron.js`, `public/preload.js`) + `znsIdentity.test.js`.
- **Track 2 (`track2/send-profile-contacts` — GPT):** Renderer client `src/utils/zns.ts` + Send/QuickSend 4-state Profile Card (`NameResult.tsx`, `ZnsProfileCard.tsx`) + `SendConfirmModal.tsx` (Mismatch checkbox lock + opt-in `sybyr:<name>` Reply-To) + 1-tap ZNS Contact Refresh (`Addressbook.tsx`, `recheckZnsContacts.ts`, `refreshZnsContacts.ts`) + Jest tests.
- **Track 3 (`track3/history-claim-qa` — Antigravity):** Private Reverse Lookup (`znsReverse.ts`, `History.tsx`, `TransferDrawer.tsx`, `Messages.tsx`, `MessageCard.tsx` + 1-click Reply) + `Receive.tsx` own-ZNS badge + `VerifyAddressModal.tsx` (`check_my_address`) + `MixnetDoctor` ZNS POST probe & Custom Resolver + Should/v1.1 `ClaimZnsModal.tsx` + `yarn sybyr:verify`, `README.md`, and 2:40 demo.

## 4. Merge & Stop Gates

- Never commit directly to `main`; work on your assigned track branch and merge into `dev` at Gate 1.
- **Do NOT touch files owned by another track** (see §4 file map in `docs/SYBYR_CONTRACTS.md`).
- **Stop & ask Chief Architect before:** changing any contract in `docs/SYBYR_CONTRACTS.md`, touching `package.json`, altering `public/preload.js` allowlists outside the spec, or changing `native/Cargo.toml` pinning.
- **Scope cut rule:** Track 3's In-App Claim Modal starts ONLY after Tracks 1–3 Must items pass tests. Name-Holder Petitions remain out of scope (Future Work only).
