<p align="center">
  <img src="docs/assets/sybyr-hero.svg" width="100%" alt="Zingo Sybyr: Pay .zcash names inside Zingo PC over in-process Nym 4.0 with zero clearnet leaks">
</p>

<p align="center">
  <a href="https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml"><img src="https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml/badge.svg?branch=dev" alt="Zingo Sybyr Verification CI"></a>
  <a href="https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/ci.yml"><img src="https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/ci.yml/badge.svg?branch=dev" alt="Upstream Zingo PC CI"></a>
  <img src="https://img.shields.io/badge/Nym_4.0-Fail--Closed-17C9A4?style=flat" alt="Nym 4.0 Fail-Closed">
  <img src="https://img.shields.io/badge/LavaMoat_Policy-0_Diff-29E07B?style=flat" alt="LavaMoat 0 Diff">
  <img src="https://img.shields.io/badge/New_npm_Deps-0-29E07B?style=flat" alt="0 New npm Dependencies">
  <img src="https://img.shields.io/badge/License-MIT-F4B728?style=flat" alt="MIT License">
</p>

<p align="center">
  <a href="#verify-in-one-command">Verify</a> ·
  <a href="#live-proof">Live proof</a> ·
  <a href="#2-project-description">Architecture</a> ·
  <a href="#3-zcash-integration">Privacy &amp; trust boundary</a> ·
  <a href="#4-installation">Install</a> ·
  <a href="docs/UPSTREAM_PR_PLAN.md">Upstream PR plan</a>
</p>

Send shielded Zcash payments to `.zcash` names inside **Zingo PC** without leaking your IP address to name indexers or avatar hosts. Built for Zcash Build Weekend Kazakhstan (Dec 19 to 20, 2026) as a dual entry for the **Zingo × Zcash Name Service Challenge** and **Category II: Identity, Access & Communication**.

### Verify in one command

After installing dependencies with `yarn setup`:

```bash
yarn sybyr:verify
```

Expected output: `ALL SYBYR VERIFICATION GATES PASSED.` This runs deterministic vector SHA-256 and production conformance checks, preload boundary verification, a 21-file renderer `no-fetch` scan, an exact upstream LavaMoat policy SHA-256 check (`0 diff`), Electron main ESLint, **44** Electron main security tests, and **31** Jest suites (**512** tests, including `src/theme/tokens.test.ts`). On a fresh clone, the script initializes the gitignored SwapKit placeholder file automatically without touching tracked files. Live Nym 4.0 checks (`node scripts/sybyr-e2e.js --live`) require the compiled `src/native.node` addon.

### Key engineering artifacts

| Artifact | What it proves |
|---|---|
| [`FINDINGS.md`](FINDINGS.md) | 8 verified upstream findings (`F-01` to `F-08`), including `zns:resolve` clearnet leak, Teredo IPv6 DNS timeout, and `zcashname-sdk@0.12.0` proof validation gaps |
| [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) | Attack A1 to A6 proofs (SSRF, silent clearnet downgrade, address mismatch, SVG avatar XSS, traffic analysis) |
| [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md) & [`measurements-raw.json`](docs/measurements-raw.json) | Live `N = 5` direct vs in-process Nym 4.0 latency samples (`5/5` pass, `clearnetCallsObserved = 0`) |
| [`docs/SYBYR_CONTRACTS.md`](docs/SYBYR_CONTRACTS.md) | Frozen Rust, Neon, IPC, and UI contracts |
| [`docs/UPSTREAM_PR_PLAN.md`](docs/UPSTREAM_PR_PLAN.md) | 4 independent upstream PRs for `zingolib` and `zingo-pc`, plus SDK fixes for `zcashname-sdk` |
| [`docs/ZCASHNAME_SDK_ADVISORY.md`](docs/ZCASHNAME_SDK_ADVISORY.md) | Reproducible security advisory (`ZNS-01` to `ZNS-07`), offline Node PoC, and proposed patch for `zcashname-sdk@0.12.0` |
| **Upstream diffs** | [`zingolabs/zingo-pc:70630d68...dev`](https://github.com/zingolabs/zingo-pc/compare/70630d68...mynbaev1989-cell:zingo-sybyr:dev) · [`zingolabs/zingolib:c50a0bdf...feat/mixnet-post`](https://github.com/zingolabs/zingolib/compare/c50a0bdf1c393eca7a7b9431d723c273582206e2...mynbaev1989-cell:zingolib:feat/mixnet-post) |

---

## Live proof

<p align="center">
  <img src="docs/assets/sybyr-mainnet-profile-nym.png" width="100%" alt="Zingo Sybyr resolving zechariah.zcash on Mainnet with live 30 KB JPEG avatar fetched inside Rust over Nym 4.0">
  <br>
  <sub><b>Mainnet zero-leak recipient check:</b> <code>zechariah.zcash</code> resolved over Nym 4.0 with its live 30 KB JPEG avatar fetched inside Rust (<code>0</code> renderer image requests, strict CSP intact).</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/sybyr-testnet-replyto-confirm.png" width="100%" alt="Testnet Send confirmation with renamed zingosybyr.zcash wallet, opt-in Reply-To checkbox, and pre-sign ZNS re-check over Nym">
      <br>
      <sub><b>Testnet live payment &amp; Reply-To:</b> wallet renamed to <code>zingosybyr.zcash</code> after on-chain claim, pre-sign ZNS re-check over Nym, and opt-in <code>sybyr:zingosybyr</code> memo.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/sybyr-spoof-shield.png" width="100%" alt="Sybyr Spoof Shield blocking Cyrillic homoglyph zеchariah.zcash locally with zero network requests">
      <br>
      <sub><b>Sybyr Spoof Shield:</b> Cyrillic homoglyph <code>zеchariah.zcash</code> blocked locally before any IPC or Nym request fires.</sub>
    </td>
  </tr>
</table>

### On-chain testnet and mainnet verification (Dec 19, 2026)

| Flow | Network | Verified result |
|---|---|---|
| **In-app `ZNS:claim` + wallet rename** | Testnet | Registered `zingosybyr.zcash` (1y, `0.02698294 TAZ`) via Nym 4.0. Confirmed TXID [`eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4`](https://testnet.zecblock.com/transactions/eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4). Received on-chain `zns-mint` receipt (`registered until 19 Dec 2027`, [ZNS Explorer](https://testnet.zcashnames.com/explorer?name=zingosybyr)), verified ownership via `check_my_address`, and natively renamed the wallet to `zingosybyr.zcash`. |
| **Shielded payment + `sybyr:zingosybyr` Reply-To** | Testnet | Sent `0.001 TAZ` to `almatymeetup.zcash` via Nym 4.0 with opt-in `sybyr:zingosybyr` memo. Confirmed TXID [`714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64`](https://testnet.zecblock.com/transactions/714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64). Reverse-resolved in History and Messages as `almatymeetup.zcash, almatyvoter.zcash`. |
| **Zero-leak Mainnet profile + avatar** | Mainnet | Resolved `zechariah.zcash` over Nym (`1.7 s` in live UI capture; `2.5 s` `N = 5` median in [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)) and fetched its live JPEG avatar (`30,643`-char `data:image/jpeg;base64` URI) inside Rust over Nym 4.0 (`0` JavaScript `fetch()` or injected clearnet calls under SES `lockdown` in `scripts/sybyr-e2e.js --live`). |

---

## 1. Team

| Member | GitHub | Role and owned track |
|---|---|---|
| **Erlan Erasyl** | `@mynbaev1989-cell` | Team lead, chief architect, integration, CI/QA, live Testnet & release (`Track 4`) |
| **Nurbolat Nurgaliyev** *(Нурболат Нургалиев)* | `@Novichok-prog` | Rust Nym 4.0 `POST`/binary fetch, lock-free Neon bridge, Electron Main IPC & `zcashname-sdk` advisory (`Track 1`) |
| **Yerassyl** | `@erasyltregali-art` | Send flow, Zcash.me profile card, Sybyr Spoof Shield & 1-tap contact refresh (`Track 2`) |
| **Ayatolla** | `@orazymbetayatolla-stack` | Private reverse lookup, shielded Reply-To, Mixnet Doctor & in-app ZNS claim (`Track 3`) |

---

## 2. Project description

After `zingolabs/zingo-pc` merged in-process Nym 4.0 (`PR #531`), transaction broadcasts and USD fiat fetches moved onto the mixnet, while `zns:resolve` still called `zcashname-sdk` directly over clearnet (`upstream 70630d68:public/electron.js:939`, `F-01`). Zingo PC also lacked a private way to verify Zcash.me recipient profiles without leaking user IPs to `*.supabase.co` avatar hosts (`F-05`), had no private reverse lookup in shielded history, no one-tap refresh for saved ZNS contacts, and no in-app `.zcash` registration flow.

**Zingo Sybyr** (Kazakh *"Сыбыр"*, whisper) closes those leaks across Rust (`zingolib` and `zl-netutils`), Neon, Electron Main, and React while keeping **0 new npm dependencies**, **0 diff on `lavamoat/webpack/policy.json`**, and full `src/theme/tokens.test.ts` compliance.

<p align="center">
  <img src="docs/assets/sybyr-architecture.svg" width="100%" alt="Zingo Sybyr three-layer privacy architecture from React renderer through Electron Main IPC to Rust and Nym 4.0">
</p>

### What changed across the stack

1. **In-process Nym 4.0 `POST` and binary fetch (`zingolib` + lock-free Neon):** Adds `NetworkAccess::post_with_timeout` and `get_with_timeout` on [`mynbaev1989-cell/zingolib` (`feat/mixnet-post`)](https://github.com/mynbaev1989-cell/zingolib/tree/feat/mixnet-post) with fresh Nym exits per call, a Rust-enforced HTTPS:443 host allowlist (blocking IP literals, hex-IPv4 such as `0x7f.0x1`, trailing dots, and local TLDs), zero redirects, and lock-free `NetworkAccess` cloning so mixnet latency never blocks wallet sync (`F-02`, `F-03`). Also fixes `zl-netutils::dns` so blackholed Windows 11 Teredo IPv6 routes fail over to IPv4 DoH/DoT in `0.51 s` instead of stalling past the `10 s` `INDEXER_CONNECT_TIMEOUT` (`F-07`).
2. **Recipient verification and Sybyr Spoof Shield (Send and QuickSend):** Fetches `zcash.me/api/lookup/<name>` and recipient avatars (`*.supabase.co` / `*.zcash.me`) inside Rust over Nym (`PNG`/`JPEG`/`WebP` magic-byte checked `<= 256 KiB`, SVG rejected, `F-05`). Blocks Cyrillic, Greek, Bidi-isolate, and invisible-character spoofs (`zеchariah.zcash`, `\uFEFFalice.zcash`) locally before IPC, validates strict Merkle proof shapes (`F-08`), and locks `SendConfirmModal` on ZNS vs Zcash.me address mismatches (`Attack A3`). ZNS remains the payment address source of truth.
3. **Private reverse lookup and opt-in shielded Reply-To (History and Messages):** Fires **0** network requests on screen open. Clicking **Resolve names via Nym** queries only external `sent` Unified Addresses (excluding wallet-owned UAs checked locally via `check_my_address` and all transparent `t`-addresses) in shuffled order with `150` to `450 ms` random jitter (`Attack A5`). `SendConfirmModal` offers opt-in `sybyr:<name>` Reply-To memos (disabled on `ZNS:` protocol memos and transparent/Deshielded outputs) with on-demand Nym verification in Messages.
4. **One-tap ZNS Address Book refresh:** Re-checks saved `.zcash`/`.zec` contacts over Nym with shuffle + jitter, rejects cross-chain or clearnet answers, and shows a reviewable diff modal before saving changes.
5. **In-app `.zcash` name registration and wallet rename (`zns-mint`):** Queries live availability, built-in `treasury_address` (never overridable by a custom resolver), and `+2%` buffered ZEC pricing over Nym, blocks duplicate in-flight claims, builds the shielded `ZNS:claim:<term>:<name>:<ua>` payment (`<= 512` UTF-8 bytes), verifies on-chain registration after confirmation, and optionally runs native `renameWallet`.
6. **Mixnet Doctor ZNS probe and custom resolver:** Adds a live ZNS JSON-RPC `POST` probe inside `MixnetDoctor` (showing latency, synced height, and registry viewing key) plus an HTTPS Custom ZNS Resolver routed over Nym with safe rollback on storage errors.

---

## 3. Zcash integration

### Protocols, libraries, and infrastructure

* **ZingoLib (`zingolib` v9.0.0 / `zl-netutils` / `pepper-sync`):** Shielded Orchard/Ironwood light-client wallet, `check_my_address`, shielded memo transactions, and embedded **Nym 4.0** mixnet (`nym-sdk` 4.0.0) with no external proxy binary.
* **Zcash Name Service (`zcashname-sdk@0.12.0` + JSON-RPC `POST`):** Mainnet primary `https://main.zcashnames.com` with failover to `https://light.zcash.me/zns-mainnet`, and Testnet `https://light.zcash.me/zns-testnet`.
* **ZNS Mint protocol (`zns-mint`):** Shielded payment to live `treasury_address` carrying memo `ZNS:claim:<term>:<name>:<ua>`.
* **Zcash.me directory API:** Mainnet recipient profile verification (`https://zcash.me/api/lookup/<name>`), routed over Nym 4.0 with binary avatar fetching inside Rust.

### Privacy model: what stays private and who can access what

| Data or action | What remains private | Who can access what and residual risks |
|---|---|---|
| **History & Messages reverse lookups** | User IP address; History and Messages exclude known wallet-owned UAs (checked locally via `check_my_address`) and transparent `t`-addresses | Nym entry and exit nodes never see both user IP and HTTPS payload; ZNS indexers see isolated fresh-exit queries. Shuffle + `150` to `450 ms` jitter reduce cross-query linkage; timing correlation remains a residual risk |
| **Receive screen name check** | User IP address; `0` network calls on screen open | Receive submits a single user-selected wallet Unified Address through Nym only after an explicit click ("Check my ZNS name") |
| **Zcash.me profiles and avatars** | User IP address (`*.supabase.co` is never contacted by the renderer) | Profile JSON and avatar bytes are fetched inside Rust over Nym; the renderer receives only a validated `data:` URI |
| **Shielded claims and Reply-To memos** | Sender, amount, and memo plaintext on-chain | Encrypted in the Zcash shielded pool; only the recipient (or the `zns-mint` treasury viewing key for `ZNS:claim`) can decrypt the memo. Registering a ZNS name publicly binds the chosen Unified Address to that name on-chain |
| **Clearnet fail-closed default** | No silent downgrade when Nym is off (`HttpGetError::SenderExposed`) | All renderer UI flows are strictly Nym-only fail-closed; the Electron IPC contract supports explicit per-call `allowClearnet: true` (never cached), and UI highlights `clearnet` with warning styling if ever returned |

### Trust boundary

* **Trusted:** The local OS and device, the compiled Rust `zingolib`/Nym 4.0 client, and the honesty of the built-in ZNS endpoints until live indexers include `with_proof` Merkle proofs (`F-04`) and clients cross-check `proof.root` against an independent indexer or on-chain root commitment (single-response `verifyProof()` validates proof structure and inclusion against the indexer's own reported root only).
* **Untrusted:** Renderer JavaScript (confined by SES `lockdown`, strict CSP, and LavaMoat), `zcash.me` profile payloads and `*.supabase.co` avatar bytes, sender-supplied `sybyr:<name>` Reply-To tags, individual Nym entry/exit nodes, and any user-configured custom ZNS resolver (blocked from supplying `treasury_address` or availability during name claims).
* **Out of scope / residual:** Compromised local OS, global passive timing correlation across mixnet traffic, the public on-chain address binding inherent to registering a `.zcash` name, and upstream non-ZNS direct routes (SwapKit and non-USD fiat rates, as documented in `MixnetModal`).

---

## 4. Installation

### Prerequisites

* **Node.js** `>= 18` (tested on Node `22` and `24`) and **Yarn** `1.22.22`
* **Rust** (stable toolchain) and **CMake** (required only when rebuilding `native/src/lib.rs` via `yarn neon`; frontend, main-process security tests, and Jest verification run with Node and Yarn alone)

### Clone and install

```bash
git clone https://github.com/mynbaev1989-cell/zingo-sybyr.git
cd zingo-sybyr
yarn setup
```

On Windows, place Cargo build artifacts outside cloud-synced folders to avoid file locks:

```powershell
$env:CARGO_TARGET_DIR = "C:\Users\Public\zingo-target"
```

### Build native Nym 4.0 addon and frontend bundle

`native/Cargo.toml` pins our exact `zingolib` fork commit (`96cf8075bb110c2f44d59533f4b17581b6f6f8d8`) so `yarn neon` builds reproducibly from source:

```bash
yarn neon
yarn script:build
```

---

## 5. Running the project

```bash
yarn start
```

* **Testnet:** Open the wallet switcher (`Ctrl+K`) with Testnet TAZ (`faucet.testnet.valargroup.dev`) to test live `zingosybyr.zcash` / `almatymeetup.zcash` resolution, reverse history lookup, `VerifyAddressModal`, and in-app `ZNS:claim` registration against `https://light.zcash.me/zns-testnet`.
* **Mainnet:** Create or select a Mainnet wallet (`Ctrl+K`) to inspect live Zcash.me profile verification and Nym-proxied avatar rendering on `zechariah.zcash` with zero spend.
* **Production LavaMoat build:**

```bash
yarn start:prod
```

---

## 6. Testing

Run the unified verification gate:

```bash
yarn sybyr:verify
```

Expected output: `ALL SYBYR VERIFICATION GATES PASSED.`

### Additional verification commands

```bash
# SES lockdown + throwing forbiddenFetch E2E check on compiled src/native.node
node scripts/sybyr-e2e.js

# Live Nym 4.0 end-to-end verification (requires active SES lockdown + Track 1 native exports)
node scripts/sybyr-e2e.js --live

# Multi-run (N=5) Nym 4.0 latency measurements -> docs/MEASUREMENTS.md + docs/measurements-raw.json
node scripts/sybyr-bench.js --nym

# Full repository Jest suite (182 suites, 2,240 tests)
node scripts/test.js --watchAll=false

# Rust URL guard & lock-discipline tests (--test-threads=1 on Windows)
cargo test --release --manifest-path native/Cargo.toml zns_guard_tests -- --test-threads=1
cargo test --release --manifest-path native/Cargo.toml mixnet -- --test-threads=1

# Package reproducible release bundle + SHA-256 checksum
node scripts/pack-verification.js
```

Every push to `dev` runs both `.github/workflows/sybyr-ci.yml` and upstream `.github/workflows/ci.yml` on Ubuntu automatically.

---

## 7. Project limitations

### Known protocol and scope limitations

1. **No unsigned local name-holder petitions (`F-06`):** As noted in `buildz.cash/guides/TECHNICAL-GUIDE.md` (*Signature login*, wishlist item) and `appliedzcash.com/wishlist/signature-login/`, Zcash does not yet have a standardized wallet-wide viewing-key message-signing ZIP. We excluded unsigned JSON petition imports because third-party encrypted memos cannot be cryptographically verified without an IVK or a standard signature spec.
2. **Sender-supplied Reply-To tags:** `sybyr:<name>` inside shielded memos is labeled as an unverified sender-supplied handle until the user triggers on-demand Nym resolution.
3. **`with_proof` indexer behavior (`F-04`, `F-08`):** Live ZNS indexers currently omit `proof` even when `with_proof: true` is sent. Sybyr validates proof fields strictly before calling `zcashname-sdk`'s `verifyProof()` whenever a proof is present, without blocking live resolution when absent.
4. **Zcash.me Mainnet-only profiles:** `https://zcash.me/api/lookup/<name>` covers Mainnet only; Testnet lookups return `{ ok: false, reason: "mainnet-only" }` rather than mocking profiles.
5. **Instrumentation boundary:** `scripts/sybyr-e2e.js --live` and `scripts/sybyr-bench.js --nym` verify `0` JavaScript `fetch()` and injected clearnet calls under SES `lockdown`, while Rust `zl-netutils::NetworkAccess` unit tests verify fail-closed refusal (`HttpGetError::SenderExposed`). Independent OS-level packet capture remains external verification.
6. **Testnet funds for claim flows:** Per ZBW Rule 4.5, in-app `ZNS:claim` registration is tested and demonstrated on Zcash Testnet using TAZ.

### Upstream attribution and AI disclosure (ZBW rules 4.4 and 4.6)

* **Upstream code and licenses:** Zingo Sybyr is forked from [`zingolabs/zingo-pc`](https://github.com/zingolabs/zingo-pc) (MIT License, base `dev` `70630d68`) and [`zingolabs/zingolib`](https://github.com/zingolabs/zingolib) (MIT License, base `c50a0bdf1c393eca7a7b9431d723c273582206e2`), reusing `zcashname-sdk`, `ses`, and `LavaMoat` with **0 added npm dependencies** and **0 modifications to `lavamoat/webpack/policy.json`**.
* **Team-authored work:** All Sybyr components (Rust `NetworkAccess::post_with_timeout` and `get_with_timeout`, `zl-netutils::dns` IPv4-first failover fix, lock-free Neon `mixnet_post` / `mixnet_fetch_bytes` / `set_zns_custom_host`, `public/znsIdentity.js` + 44 security tests, `ZnsProfileCard` + Sybyr Spoof Shield, `SendConfirmModal` mismatch lock and opt-in Reply-To, 1-tap Address Book refresh, `znsReverse.ts` + History/Messages/Receive/VerifyAddress/MixnetDoctor/ClaimZns integration, deterministic vectors, `sybyr:verify`, `sybyr-e2e.js`, CI, and documentation) were produced by our 4-person team during Zcash Build Weekend Kazakhstan.
* **AI tool usage disclosure:** AI coding assistants (Gemini via Antigravity, Claude Opus 5.5, and ChatGPT Astra 6.3) generated and revised substantial portions of the Rust, Electron, React, automated tests, and documentation under team-defined interface contracts (`AGENTS.md`, `docs/SYBYR_CONTRACTS.md`). Team members defined the architecture, selected the implementation approach, integrated the tracks, ran the documented automated checks and live Testnet/Mainnet flows, and reviewed the resulting diffs. Verification scope and remaining limitations are documented in `docs/MEASUREMENTS.md`.
