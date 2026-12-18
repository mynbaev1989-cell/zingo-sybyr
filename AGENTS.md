# Zingo Sybyr — Team & AI Agent Rules (`AGENTS.md`)

**Project:** Zingo Sybyr ("Sybyr" = Kazakh for *whisper*) — privacy-first ZNS identity layer for Zingo PC.
**Event:** Zcash Build Weekend Kazakhstan · Cutoff: **2026-12-20 23:59 UTC+5** (feature freeze: **2026-12-20 15:00 UTC+5**).
**Dual submission (same repo, commit, demo):**
1. **Zingo × Zcash Name Service Challenge** ($700)
2. **Identity, Access & Communication** ($650)

Read `docs/SYBYR_CONTRACTS.md` before writing code. All 3 teammates (Antigravity / Claude Opus 5.5 / GPT) follow this file as the single source of truth.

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

## 2. Hard Invariants (NEVER Violate)

1. **ZERO new npm dependencies.** Do not modify `package.json` dependencies or break `lavamoat/webpack/policy.json`.
2. **Preserve CSP & SES lockdown.** NEVER add external hosts to `connect-src` or `img-src`, and NEVER call external `fetch()` from the renderer (`src/`). All network I/O runs in Electron main (`public/znsIdentity.js`) or Rust (`native/src/lib.rs`).
3. **No open proxy.** `mixnet_post` stays in main process (`getNative()`); do NOT expose raw `mixnet_post` in `public/preload.js`. Enforce exact host allowlist (`light.zcash.me`, `zcash.me`), HTTPS port 443 only.
4. **Fail-closed privacy by default.** Reverse lookup and Zcash.me lookups MUST route through Nym; clearnet fallback is ONLY allowed when explicitly opted-in by the user, and UI MUST display the true route (`via Nym · X.Xs` vs `clearnet`).
5. **Anti-spoofing invariant.** ZNS registry is always source of truth. NEVER overwrite a ZNS address with a `zcash.me` profile address; flag mismatch visually.
6. **Follow `DESIGN.md` & `src/theme/tokens.css`.** Reuse existing UI primitives (`src/components/ui/*`: `Badge`, `AlertBanner`, `Button`, `Modal`, `Switch`, `Avatar`).
7. **No mocks, no secrets.** Never fake Zcash transactions, Nym routes, or profiles. Never commit seeds, private keys, API keys, or personal phone/email data. Disclose pre-existing code and AI assistance in `README.md`.

## 3. Team Workflow & Branch Isolation (3 Parallel Tracks)

- **Chief AI Architect (Antigravity / Gemini 4 Neon XHigh):** owns `AGENTS.md`, `docs/SYBYR_CONTRACTS.md`, Track 3, integration merges, security/privacy review, and final release checks.
- **Track 1 (`track1/rust-nym-post` — Claude Opus 5.5):** Rust `POST` over Nym (`zingolib` fork + `native/src/lib.rs`) + Electron main `public/znsIdentity.js` + IPC registration (`public/electron.js`, `public/preload.js`).
- **Track 2 (`track2/send-profile-contacts` — GPT):** Renderer client `src/utils/zns.ts` + Send profile verification card (`NameResult.tsx`, `SendConfirmModal.tsx`) + 1-tap ZNS contact refresh (`Addressbook.tsx`, `recheckZnsContacts.ts`) + Jest tests.
- **Track 3 (`track3/history-claim-qa` — Antigravity):** History private reverse lookup (`History.tsx` + `src/utils/znsReverse.ts`) + Should/v1.1 In-App ZNS Claim modal (`ClaimZnsModal.tsx`) + Testnet TAZ verification, 8-section `README.md`, and 3-min demo.

## 4. Merge & Stop Gates

- Never commit directly to `main`; open a branch PR for each track.
- **Do NOT touch files owned by another track** (see file map in `docs/SYBYR_CONTRACTS.md`).
- **Stop & ask Chief Architect before:** changing any contract in `docs/SYBYR_CONTRACTS.md`, touching `package.json`, altering `public/preload.js` allowlists outside the spec, or changing `native/Cargo.toml` pinning.
- **Scope cut rule:** Track 3's In-App Claim Modal starts ONLY after Tracks 1–3 Must items pass tests. Name-Holder Petitions remain out of scope (Future Work only).
