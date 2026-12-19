# Zingo Sybyr

[![Zingo Sybyr Verification CI](https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml/badge.svg?branch=dev)](https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml)

**Zingo Sybyr** (Kazakh *«Сыбыр»* — *whisper*) extends official **Zingo PC** (`zingolabs/zingo-pc:dev`, in-process Nym 4.0) with a privacy-first **Zcash Name Service (ZNS)** identity layer. Every ZNS JSON-RPC `POST`, reverse lookup, Zcash.me profile check, and profile avatar travels over the in-process **Nym 4.0** mixnet with fail-closed privacy, anti-spoofing defenses, and zero new npm dependencies.

* **Zcash Build Weekend Kazakhstan (Dec 19–20, 2026)**
* **Dual Entry:** **Zingo × Zcash Name Service Challenge** & **Category II — Identity, Access & Communication**
* **Key Evidence Docs:** [Engineering Findings (`FINDINGS.md`)](FINDINGS.md) · [Threat Model (`docs/THREAT_MODEL.md`)](docs/THREAT_MODEL.md) · [Live Measurements (`docs/MEASUREMENTS.md`)](docs/MEASUREMENTS.md) · [Interface Contracts (`docs/SYBYR_CONTRACTS.md`)](docs/SYBYR_CONTRACTS.md) · [Deterministic Vectors (`vectors/sybyr-vectors.json`)](vectors/sybyr-vectors.json)

---

## 1. Team

| Member (GitHub) | Role & Owned Track |
|---|---|
| `@mynbaev1989-cell` | Team Lead, Chief Architect, Integration, CI/QA, Live Testnet & Release (`Track 4`) |
| `@Novichok-prog` | Rust Nym 4.0 `POST`/Binary Fetch, Lock-Free Neon Bridge & Electron Main IPC (`Track 1`) |
| `@erasyltregali-art` | Send Flow, Zcash.me Profile Card, Sybyr Spoof Shield & 1-Tap Contact Refresh (`Track 2`) |
| `@orazymbetayatolla-stack` | Private Reverse Lookup, Shielded Reply-To, Mixnet Doctor & In-App ZNS Claim (`Track 3`) |

*(Full teammate names will be finalized prior to Hard Feature Freeze on Dec 20, 15:00 UTC+5.)*

---

## 2. Project Description

After `zingolabs/zingo-pc` merged in-process Nym 4.0 (`PR #531`), transaction broadcasts and fiat price fetches moved onto the Nym mixnet, yet `zns:resolve` in `public/electron.js:939` still called the ZNS indexer directly over clearnet (`F-01`), leaking a user's IP address and recipient handle on every lookup. Meanwhile, verifying recipient identity before a shielded payment, reading human names in shielded history, refreshing saved ZNS contacts, and claiming a `.zcash` name remained fragmented or absent.

**Zingo Sybyr** closes this gap across all three layers of Zingo PC while keeping the diff clean, upstream-mergeable, and strictly compliant with `DESIGN.md`, SES lockdown, and `lavamoat/webpack/policy.json`:

![Zingo Sybyr Privacy-First ZNS Identity Architecture](docs/assets/sybyr-architecture.svg)

### Capabilities Built
1. **In-Process Nym 4.0 `POST` & Binary Fetch (`zingolib` + Lock-Free Neon):** Adds `NetworkAccess::post_with_timeout` and `get_with_timeout` on our pinned fork [`mynbaev1989-cell/zingolib` (`feat/mixnet-post`)](https://github.com/mynbaev1989-cell/zingolib/tree/feat/mixnet-post) with fresh Nym exits per call, strict Rust HTTPS:443 host allowlists, zero HTTP redirects, and lock-free `NetworkAccess` cloning so mixnet latency never stalls wallet sync (`F-02`, `F-03`).
2. **Recipient Verification & Sybyr Spoof Shield (Send & QuickSend):** Fetches `zcash.me/api/lookup/<name>` **and recipient avatars** (`*.supabase.co` / `*.zcash.me`) over Nym (`PNG`/`JPEG`/`WebP` magic-byte verified, SVG rejected, `F-05`). ZNS remains the immutable address source of truth; mismatches lock `SendConfirmModal` until explicit confirmation (`Attack A3`), alongside Cyrillic/zero-width homoglyph and suffixed-clone alerts.
3. **Private Reverse Lookup & Opt-In Shielded Reply-To (History & Messages):** Fires **0** network calls on screen open. Explicit trigger resolves **only external `sent` Unified Addresses** (never own wallet UAs or transparent `t`-addresses) over Nym with shuffled order and 150–450 ms random jitter (`Attack A5`). Supports opt-in `sybyr:<name>` shielded memo Reply-To with on-demand Nym verification and 1-click reply.
4. **1-Tap ZNS Address Book Refresh:** Re-checks saved `.zcash`/`.zec` contacts over Nym with shuffle + jitter and presents a diff review before saving any updated Unified Address.
5. **In-App `.zcash` Name Registration + Wallet Rename (`zns-mint`):** Quotes live availability, `treasury_address`, and +2% volatility-buffered ZEC pricing, builds the shielded `ZNS:claim:<term>:<name>:<ua>` transaction (`<= 512` UTF-8 bytes), and offers an opt-in checkbox (**«Use `<name>.zcash` as my wallet name»**) wired to Zingo PC's native `renameWallet`.
6. **Mixnet Doctor ZNS Probe & Custom Resolver:** Integrates a live ZNS JSON-RPC `POST` health probe into `MixnetDoctor` and supports user-configured HTTPS Custom ZNS Resolvers routed through Nym.

---

## 3. Zcash Integration

### Protocols, Libraries & Infrastructure Used
* **ZingoLib (`zingolib` v9.0.0 / `zl-netutils` / `pepper-sync`):** Shielded Orchard/NU8 light-client wallet, `check_my_address`, shielded memo transactions, and embedded **Nym 4.0** mixnet (`nym-sdk` 4.0.0) without external proxy binaries.
* **Zcash Name Service (`zcashname-sdk@0.12.0` + JSON-RPC `POST`):** Mainnet primary `https://main.zcashnames.com` with automatic failover to `https://light.zcash.me/zns-mainnet`, plus Testnet `https://light.zcash.me/zns-testnet`.
* **ZNS Mint Protocol (`zns-mint`):** Shielded payment to live `treasury_address` carrying memo `ZNS:claim:<term>:<name>:<ua>`.
* **Zcash.me Directory API:** Mainnet recipient profile verification (`https://zcash.me/api/lookup/<name>`), routed over Nym 4.0 with binary avatar fetching inside Rust.

### Privacy Model — What Remains Private & Who Can Access What
| Data / Action | What Remains Private | Who Can Access What |
|---|---|---|
| **ZNS Forward / Reverse Lookups** | User IP address, wallet identity, and cross-query timing | Nym entry/exit nodes never see both user IP and HTTPS payload; ZNS indexer sees only isolated fresh-exit queries, never own wallet UAs or `t`-addresses |
| **Zcash.me Profiles & Avatars** | User IP address (`*.supabase.co` never contacted directly by renderer) | Profile/avatar fetched inside Rust over Nym; renderer receives only a validated `data:` URI |
| **Shielded Claims & Reply-To Memos** | Sender, recipient, amount, and memo contents on-chain | Encrypted in Zcash shielded pool; only the intended recipient (or `zns-mint` treasury viewing key for `ZNS:claim`) can decrypt the memo |
| **Clearnet Fail-Closed Default** | No silent downgrade when Nym is off (`HttpGetError::SenderExposed`) | Clearnet is used only when the user explicitly opts in, and the UI displays `clearnet` instead of `via Nym` |

See [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) for the full Attack A1–A6 matrix and [`FINDINGS.md`](FINDINGS.md) for verified upstream findings `F-01`–`F-06`.

---

## 4. Installation

### Prerequisites
* **Node.js** `>= 18` (tested on Node `22` / `24`) and **Yarn** `1.22.22`
* **Rust** (stable toolchain) and **CMake** (required only for compiling `native/src/lib.rs` via `yarn neon`; frontend/Jest checks run with Node + Yarn alone)

### Clone & Install
```bash
git clone https://github.com/mynbaev1989-cell/zingo-sybyr.git
cd zingo-sybyr
yarn setup
```

*(On Windows, keep Cargo artifacts outside cloud-synced folders to avoid file locking:)*
```powershell
$env:CARGO_TARGET_DIR = "C:\Users\Public\zingo-target"
```

### Build Native Nym 4.0 Addon & Frontend Bundle
```bash
yarn neon
yarn script:build
```

---

## 5. Running the Project

```bash
yarn start
```

* Use **Testnet** (`Ctrl+K` wallet switcher) with Testnet TAZ (from `faucet.testnet.valargroup.dev` or `fauzec.com`) to test live `almatymeetup.zcash` resolution, reverse lookup, `VerifyAddressModal`, and in-app `ZNS:claim` registration against `https://light.zcash.me/zns-testnet`.
* Switch to **Mainnet** (`Ctrl+K`) to inspect live Zcash.me profile verification and Nym-proxied avatar rendering on `zechariah.zcash` without spending funds.
* Production build with LavaMoat Compartments:
```bash
yarn start:prod
```

---

## 6. Testing

Run the unified verification gate (validates `vectors/sybyr-vectors.json` + `SHA256SUMS` math conformance, preload least-privilege boundary, zero renderer `fetch()`, zero LavaMoat policy diff, `eslint` on Electron main scripts, Electron main security tests, and Jest suites including `tokens.test.ts`):

```bash
yarn sybyr:verify
```

### Additional Verification Commands
```bash
# SES lockdown + throwing forbiddenFetch E2E check on compiled src/native.node
node scripts/sybyr-e2e.js

# Multi-run (N=5) endpoint & latency measurements -> docs/MEASUREMENTS.md
node scripts/sybyr-bench.js --baseline

# Rust lock-discipline & netutils tests
cargo test --manifest-path native/Cargo.toml

# Package reproducible release bundle + SHA-256 checksum
node scripts/pack-verification.js
```

Every push to `dev` and track branches executes `.github/workflows/sybyr-ci.yml` automatically on Ubuntu.

---

## 7. Project Limitations

### Known Protocol & Scope Limitations
1. **No Unsigned Local Name-Holder Petitions (`F-06`):** As noted in `buildz.cash/guides/TECHNICAL-GUIDE.md` (*Signature login — wishlist feature requiring broader wallet support*) and `appliedzcash.com/wishlist/signature-login/`, Zcash does not yet have a standardized wallet-wide viewing-key message-signing ZIP. We deliberately excluded unsigned JSON petition imports because third-party encrypted memos cannot be cryptographically verified without an IVK or standardized signature spec.
2. **Sender-Supplied Reply-To Tags:** `sybyr:<name>` inside shielded memos is displayed explicitly as an **unverified sender-supplied handle** until the user triggers on-demand Nym resolution.
3. **`with_proof` Indexer Behavior (`F-04`):** Live ZNS indexers currently omit `proof` even when `with_proof: true` is sent; Sybyr verifies proofs opportunistically when present without blocking live resolution.
4. **Zcash.me Mainnet-Only Profiles:** `https://zcash.me/api/lookup/<name>` covers Mainnet only; Testnet lookups return `{ ok: false, reason: "mainnet-only" }` rather than mocking profiles.
5. **Testnet Funds for Experimental Claim Flows:** Per ZBW Rule 4.6, in-app `ZNS:claim` registration is demonstrated and verified using Testnet TAZ.

### Upstream Attribution & AI Disclosure (ZBW Rules 4.3 & 4.4)
* **Upstream Pre-Existing Code & Licenses:** Zingo Sybyr is forked from [`zingolabs/zingo-pc`](https://github.com/zingolabs/zingo-pc) (MIT License, base `dev` `70630d68`) and [`zingolabs/zingolib`](https://github.com/zingolabs/zingolib) (MIT/Apache-2.0, base `c50a0bdf1c393eca7a7b9431d723c273582206e2`), reusing `zcashname-sdk`, `ses`, and `LavaMoat` with **zero added npm dependencies** and **zero modifications to `lavamoat/webpack/policy.json`**.
* **Team-Authored Work:** All Sybyr components — Rust `NetworkAccess::post_with_timeout` / `get_with_timeout`, lock-free Neon `mixnet_post` / `mixnet_fetch_bytes` / `set_zns_custom_host`, `public/znsIdentity.js` + security tests, `ZnsProfileCard` + Sybyr Spoof Shield, `SendConfirmModal` mismatch lock & Reply-To, 1-tap Address Book Refresh, `znsReverse.ts` + History/Messages/Receive/VerifyAddress/MixnetDoctor/ClaimZns integration, deterministic vectors, `sybyr:verify`, `sybyr-e2e.js`, CI, and security documentation — were designed, implemented, reviewed, and verified by our 4-person team during Zcash Build Weekend Kazakhstan.
* **AI Tool Usage Disclosure:** Our team used AI coding assistants (Gemini via Antigravity for architecture, cross-review, verification tooling, and documentation; Claude Opus 5.5 for Track 1 Rust/IPC; ChatGPT Astra 6.3 for Tracks 2–3 TypeScript/React/Jest) under explicit interface contracts (`AGENTS.md`, `docs/SYBYR_CONTRACTS.md`). Every line of submitted code is reviewed, tested locally and in CI, and explainable by the team.
