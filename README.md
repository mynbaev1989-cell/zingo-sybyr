# Zingo Sybyr

[![Zingo Sybyr Verification CI](https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml/badge.svg?branch=dev)](https://github.com/mynbaev1989-cell/zingo-sybyr/actions/workflows/sybyr-ci.yml)

Send shielded Zcash payments to human-readable `.zcash` names inside **Zingo PC** without exposing your IP address to name indexers or avatar hosts. Built for Zingo PC users who want to verify who they are paying before authorizing a shielded transaction.

### What changes for users
* Pay `zechariah.zcash` or `almatymeetup.zcash` via in-process **Nym 4.0**, fixing upstream Zingo PC's clearnet `zns:resolve` leak (`upstream 70630d68:public/electron.js:939`, `F-01`).
* Verify a recipient's Zcash.me profile and avatar over Nym with zero remote image requests from the renderer (`F-05`), blocking Cyrillic homoglyphs and address mismatches before signing.
* Discover recipient names in shielded History and Messages on demand, refresh saved ZNS contacts in one tap, and include opt-in `sybyr:<name>` Reply-To memos.
* Register a `.zcash` name directly inside the wallet (`zns-mint`), verify on-chain registration, and natively rename the wallet to `<name>.zcash`.

### Verify in one command
After installing dependencies with `yarn setup`:
```bash
yarn sybyr:verify
```
Expected output: `ALL SYBYR VERIFICATION GATES PASSED.` (runs deterministic vector SHA-256 and production conformance, preload boundary check, zero renderer `fetch()` check, LavaMoat 0-diff check, Electron main ESLint, 34 Electron main security tests, and 31 Jest suites including `tokens.test.ts`). Live Nym 4.0 checks (`node scripts/sybyr-e2e.js --live`) require the compiled `src/native.node` addon.

* **Event:** Zcash Build Weekend Kazakhstan (Dec 19 to 20, 2026)
* **Dual Entry:** Zingo × Zcash Name Service Challenge & Category II (Identity, Access & Communication)
* **Evidence Docs:** [Engineering Findings (`FINDINGS.md`)](FINDINGS.md) · [Privacy & Threat Model (`docs/THREAT_MODEL.md`)](docs/THREAT_MODEL.md) · [Live Measurements (`docs/MEASUREMENTS.md`)](docs/MEASUREMENTS.md) · [Raw Benchmark Samples (`docs/measurements-raw.json`)](docs/measurements-raw.json) · [Interface Contracts (`docs/SYBYR_CONTRACTS.md`)](docs/SYBYR_CONTRACTS.md) · [Deterministic Vectors (`vectors/sybyr-vectors.json`)](vectors/sybyr-vectors.json)
* **Upstream Diffs:** [`zingolabs/zingo-pc:70630d68...mynbaev1989-cell/zingo-sybyr:dev`](https://github.com/zingolabs/zingo-pc/compare/70630d68...mynbaev1989-cell:zingo-sybyr:dev) · [`zingolabs/zingolib:c50a0bdf...mynbaev1989-cell/zingolib:feat/mixnet-post`](https://github.com/zingolabs/zingolib/compare/c50a0bdf1c393eca7a7b9431d723c273582206e2...mynbaev1989-cell:zingolib:feat/mixnet-post)

![Zingo Sybyr resolving zechariah.zcash on Mainnet with live 30 KB JPEG avatar fetched over Nym 4.0](docs/assets/sybyr-mainnet-profile-nym.png)

## 1. Team

| Member (GitHub) | Role & Owned Track |
|---|---|
| `@mynbaev1989-cell` | Team Lead, Chief Architect, Integration, CI/QA, Live Testnet & Release (`Track 4`) |
| `@Novichok-prog` | Rust Nym 4.0 `POST`/Binary Fetch, Lock-Free Neon Bridge & Electron Main IPC (`Track 1`) |
| `@erasyltregali-art` | Send Flow, Zcash.me Profile Card, Sybyr Spoof Shield & 1-Tap Contact Refresh (`Track 2`) |
| `@orazymbetayatolla-stack` | Private Reverse Lookup, Shielded Reply-To, Mixnet Doctor & In-App ZNS Claim (`Track 3`) |

## 2. Project Description

After `zingolabs/zingo-pc` merged in-process Nym 4.0 (`PR #531`), transaction broadcasts and USD fiat fetches moved onto the mixnet, while `zns:resolve` kept calling `zcashname-sdk` directly over clearnet (`F-01`). At the same time, Zingo PC had no way to verify a recipient's Zcash.me profile without leaking the user's IP to `*.supabase.co` avatar hosts (`F-05`), no private reverse resolution in shielded history, no one-tap refresh for saved ZNS contacts, and no in-app flow to claim a `.zcash` name.

Zingo Sybyr (Kazakh *"Сыбыр"*, whisper) adds a complete private ZNS identity layer across `zingolib` (Rust), Neon, Electron Main, and React while adding **0 npm dependencies**, keeping `lavamoat/webpack/policy.json` at **0 diff**, and passing `src/theme/tokens.test.ts`.

![Zingo Sybyr Privacy-First ZNS Identity Architecture](docs/assets/sybyr-architecture.svg)

### Capabilities Built
1. **In-Process Nym 4.0 `POST` & Binary Fetch (`zingolib` + Lock-Free Neon):** Adds `NetworkAccess::post_with_timeout` and `get_with_timeout` on [`mynbaev1989-cell/zingolib` (`feat/mixnet-post`)](https://github.com/mynbaev1989-cell/zingolib/tree/feat/mixnet-post) with fresh Nym exits per call, a Rust-enforced HTTPS:443 host allowlist, zero HTTP redirects, and lock-free `NetworkAccess` cloning for all new ZNS methods so mixnet latency never blocks wallet sync (`F-02`, `F-03`). Also fixes `zl-netutils::dns` so blackholed Windows 11 Teredo IPv6 routes fail over to IPv4 DoH/DoT in `0.51 s` instead of hitting the 10 s `INDEXER_CONNECT_TIMEOUT` (`F-07`).
2. **Recipient Verification & Sybyr Spoof Shield (Send & QuickSend):** Send fetches `zcash.me/api/lookup/<name>` and recipient avatars (`*.supabase.co` / `*.zcash.me`) inside Rust over Nym (`PNG`/`JPEG`/`WebP` magic-byte verified, SVG rejected, `F-05`), while both Send and QuickSend block mixed-script/Cyrillic homoglyphs locally (`zеchariah.zcash`) and run the pre-sign `SendConfirmModal` address-mismatch lock (`Attack A3`). ZNS remains the address source of truth.
3. **Private Reverse Lookup & Opt-In Shielded Reply-To (History & Messages):** Fires **0** network requests on screen open. Clicking **Resolve names via Nym** queries only external `sent` Unified Addresses (excluding known wallet-owned UAs verified via `check_my_address` and all transparent `t`-addresses) in shuffled order with 150 to 450 ms random jitter (`Attack A5`). `SendConfirmModal` offers an opt-in `sybyr:<name>` shielded memo Reply-To (blocked on protocol `ZNS:` memos at both UI and `getSendManyJSON` serializer layers) with on-demand Nym verification in Messages.
4. **1-Tap ZNS Address Book Refresh:** Re-checks saved `.zcash`/`.zec` contacts over Nym with shuffle + jitter and shows a diff modal before saving any changed address.
5. **In-App `.zcash` Name Registration + Wallet Rename (`zns-mint`):** Queries live availability, built-in `treasury_address` (never overridable by a custom resolver), and +2% buffered ZEC pricing over Nym, blocks duplicate in-flight claim payments, builds the shielded `ZNS:claim:<term>:<name>:<ua>` transaction (`<= 512` UTF-8 bytes), verifies on-chain registration after confirmation, and optionally runs Zingo PC's native `renameWallet` so the wallet adopts `<name>.zcash`.
6. **Mixnet Doctor ZNS Probe & Custom Resolver:** Adds a live ZNS JSON-RPC `POST` health probe to `MixnetDoctor` (displaying live latency, synced height, and registry viewing key) plus an HTTPS Custom ZNS Resolver routed through Nym.

### Live On-Chain Testnet & Mainnet Verification (Dec 19, 2026)

| Proof | Network | Verified Live Result |
|---|---|---|
| **In-App `ZNS:claim` + Wallet Rename** | Testnet | Registered `zingosybyr.zcash` (1y, `0.02698294 TAZ`) via Nym 4.0. Confirmed TXID: [`eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4`](https://testnet.zecblock.com/transactions/eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4). Received on-chain `zns-mint` receipt (`registered until 19 Dec 2027`, [ZNS Explorer](https://testnet.zcashnames.com/explorer?name=zingosybyr)), verified ownership via `check_my_address`, and natively renamed wallet to `zingosybyr.zcash`. |
| **Shielded Payment + `sybyr:zingosybyr` Reply-To** | Testnet | Sent `0.001 TAZ` to `almatymeetup.zcash` via Nym 4.0 with opt-in `sybyr:zingosybyr` memo. Confirmed TXID: [`714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64`](https://testnet.zecblock.com/transactions/714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64). Reverse-resolved in History & Messages as `almatymeetup.zcash, almatyvoter.zcash`. |
| **Zero-Leak Mainnet Profile + Avatar** | Mainnet | Resolved `zechariah.zcash` over Nym (`1.7 s` in live UI capture; `2.6 s` `N=5` median in [`MEASUREMENTS.md`](docs/MEASUREMENTS.md)) and fetched its live JPEG avatar (`30,643`-char `data:image/jpeg;base64` URI) inside Rust over Nym 4.0 (`0` JavaScript `fetch()` or injected clearnet calls under SES `lockdown` in `scripts/sybyr-e2e.js --live`). |

![Testnet Send confirmation with renamed zingosybyr.zcash wallet, opt-in Reply-To, and pre-sign ZNS re-check over Nym](docs/assets/sybyr-testnet-replyto-confirm.png)

![Sybyr Spoof Shield blocking Cyrillic homoglyph zеchariah.zcash locally with zero network requests](docs/assets/sybyr-spoof-shield.png)

## 3. Zcash Integration

### Protocols, Libraries & Infrastructure Used
* **ZingoLib (`zingolib` v9.0.0 / `zl-netutils` / `pepper-sync`):** Shielded Orchard/Ironwood light-client wallet, `check_my_address`, shielded memo transactions, and embedded **Nym 4.0** mixnet (`nym-sdk` 4.0.0) with no external proxy binary.
* **Zcash Name Service (`zcashname-sdk@0.12.0` + JSON-RPC `POST`):** Mainnet primary `https://main.zcashnames.com` with failover to `https://light.zcash.me/zns-mainnet`, and Testnet `https://light.zcash.me/zns-testnet`.
* **ZNS Mint Protocol (`zns-mint`):** Shielded payment to live `treasury_address` carrying memo `ZNS:claim:<term>:<name>:<ua>`.
* **Zcash.me Directory API:** Mainnet recipient profile verification (`https://zcash.me/api/lookup/<name>`), routed over Nym 4.0 with binary avatar fetching inside Rust.

### Privacy Model: What Remains Private & Who Can Access What
| Data / Action | What Remains Private | Who Can Access What & Residual Risks |
|---|---|---|
| **History & Messages Reverse Lookups** | User IP address; History and Messages exclude known wallet-owned UAs (checked locally via `check_my_address`) and transparent `t`-addresses | Nym entry and exit nodes never see both user IP and HTTPS payload; ZNS indexers see isolated fresh-exit queries. Shuffle + 150 to 450 ms jitter reduce cross-query linkage; timing correlation remains a residual risk |
| **Receive Screen Name Check** | User IP address; 0 network calls on screen open | Receive permits submitting a single user-selected wallet Unified Address through Nym only after explicit click ("Check my ZNS name") |
| **Zcash.me Profiles & Avatars** | User IP address (`*.supabase.co` is never contacted by the renderer) | Profile JSON and avatar bytes are fetched inside Rust over Nym; the renderer receives only a validated `data:` URI |
| **Shielded Claims & Reply-To Memos** | Sender, amount, and memo plaintext on-chain | Encrypted in the Zcash shielded pool; only the recipient (or the `zns-mint` treasury viewing key for `ZNS:claim`) can decrypt the memo. Registering a ZNS name publicly associates the chosen Unified Address with that name on-chain |
| **Clearnet Fail-Closed Default** | No silent downgrade when Nym is off (`HttpGetError::SenderExposed`) | All renderer UI flows are strictly Nym-only fail-closed; the Electron IPC contract supports explicit per-call `allowClearnet: true` (never cached), and UI surfaces a warning tone if `clearnet` is ever returned |

### Trust Boundary
* **Trusted:** The local OS/device, the compiled Rust `zingolib`/Nym 4.0 client, and the honesty of the built-in ZNS endpoints until live indexers include `with_proof` Merkle proofs (`F-04`).
* **Untrusted:** Renderer JavaScript (confined by SES `lockdown`, strict CSP, and LavaMoat), `zcash.me` profile payloads and `*.supabase.co` avatar bytes, sender-supplied `sybyr:<name>` Reply-To tags, individual Nym entry/exit nodes, and any user-configured custom ZNS resolver (blocked from supplying `treasury_address` during name claims).
* **Out of Scope / Residual:** Compromised local OS, global passive timing correlation across mixnet traffic, the public on-chain address binding inherent to registering a `.zcash` name, and upstream non-ZNS direct routes (SwapKit and non-USD fiat rates, as documented in `MixnetModal`).

Full Attack A1 to A6 proofs live in [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md); verified upstream findings `F-01` to `F-07` live in [`FINDINGS.md`](FINDINGS.md).

## 4. Installation

### Prerequisites
* **Node.js** `>= 18` (tested on Node `22` and `24`) and **Yarn** `1.22.22`
* **Rust** (stable toolchain) and **CMake** (required only when rebuilding `native/src/lib.rs` via `yarn neon`; frontend, main-process security tests, and Jest verification run with Node + Yarn alone)

### Clone & Install
```bash
git clone https://github.com/mynbaev1989-cell/zingo-sybyr.git
cd zingo-sybyr
yarn setup
```

On Windows, place Cargo build artifacts outside cloud-synced folders to avoid file locks:
```powershell
$env:CARGO_TARGET_DIR = "C:\Users\Public\zingo-target"
```

### Build Native Nym 4.0 Addon & Frontend Bundle
`native/Cargo.toml` pins our exact `zingolib` fork commit (`96cf8075bb110c2f44d59533f4b17581b6f6f8d8`) so `yarn neon` builds reproducibly from source:
```bash
yarn neon
yarn script:build
```

## 5. Running the Project

```bash
yarn start
```

* **Testnet:** Open the wallet switcher (`Ctrl+K`) with Testnet TAZ (`faucet.testnet.valargroup.dev`) to test live `zingosybyr.zcash` / `almatymeetup.zcash` resolution, reverse history lookup, `VerifyAddressModal`, and in-app `ZNS:claim` registration against `https://light.zcash.me/zns-testnet`.
* **Mainnet:** Create or select a Mainnet wallet (`Ctrl+K`) to inspect live Zcash.me profile verification and Nym-proxied avatar rendering on `zechariah.zcash` with zero spend.
* **Production LavaMoat build:**
```bash
yarn start:prod
```

## 6. Testing

Run the unified verification gate:
```bash
yarn sybyr:verify
```
Expected output: `ALL SYBYR VERIFICATION GATES PASSED.`

### Additional Verification Commands
```bash
# SES lockdown + throwing forbiddenFetch E2E check on compiled src/native.node
node scripts/sybyr-e2e.js

# Live Nym 4.0 end-to-end verification (requires active SES lockdown + Track 1 native exports)
node scripts/sybyr-e2e.js --live

# Multi-run (N=5) Nym 4.0 latency measurements -> docs/MEASUREMENTS.md + docs/measurements-raw.json
node scripts/sybyr-bench.js --nym

# Full repository Jest suite (182 suites, 2,222 tests)
node scripts/test.js --watchAll=false

# Rust lock-discipline & netutils tests (--test-threads=1 on Windows)
cargo test --release --manifest-path native/Cargo.toml -- --test-threads=1

# Package reproducible release bundle + SHA-256 checksum
node scripts/pack-verification.js
```

Every push to `dev` and track branches runs `.github/workflows/sybyr-ci.yml` on Ubuntu automatically.

## 7. Project Limitations

### Known Protocol & Scope Limitations
1. **No Unsigned Local Name-Holder Petitions (`F-06`):** As documented in `buildz.cash/guides/TECHNICAL-GUIDE.md` (*Signature login*, wishlist item) and `appliedzcash.com/wishlist/signature-login/`, Zcash does not yet have a standardized wallet-wide viewing-key message-signing ZIP (unlike early work such as `ZecAuth` or messaging proposals like `ZIP Draft #1435` / Zunker Post). We excluded unsigned JSON petition imports because third-party encrypted memos cannot be cryptographically verified without an IVK or a standard signature spec.
2. **Sender-Supplied Reply-To Tags:** `sybyr:<name>` inside shielded memos is labeled as an unverified sender-supplied handle until the user triggers on-demand Nym resolution.
3. **`with_proof` Indexer Behavior (`F-04`):** Live ZNS indexers currently omit `proof` even when `with_proof: true` is sent. Sybyr runs `verifyProof()` opportunistically when a proof is present without blocking live resolution.
4. **Zcash.me Mainnet-Only Profiles:** `https://zcash.me/api/lookup/<name>` covers Mainnet only; Testnet lookups return `{ ok: false, reason: "mainnet-only" }` rather than mocking profiles.
5. **Instrumentation Boundary:** `scripts/sybyr-e2e.js --live` and `scripts/sybyr-bench.js --nym` verify `0` JavaScript `fetch()` and injected clearnet calls under SES `lockdown`, while Rust `zl-netutils::NetworkAccess` unit tests verify fail-closed refusal (`HttpGetError::SenderExposed`). Independent OS-level packet capture remains external verification.
6. **Testnet Funds for Claim Flows:** Per ZBW Rule 4.5, in-app `ZNS:claim` registration is tested and demonstrated on Zcash Testnet using TAZ.

### Upstream Attribution & AI Disclosure (ZBW Rules 4.4 & 4.6)
* **Upstream Pre-Existing Code & Licenses:** Zingo Sybyr is forked from [`zingolabs/zingo-pc`](https://github.com/zingolabs/zingo-pc) (MIT License, base `dev` `70630d68`) and [`zingolabs/zingolib`](https://github.com/zingolabs/zingolib) (MIT License, base `c50a0bdf1c393eca7a7b9431d723c273582206e2`), reusing `zcashname-sdk`, `ses`, and `LavaMoat` with **0 added npm dependencies** and **0 modifications to `lavamoat/webpack/policy.json`**.
* **Team-Authored Work:** All Sybyr components (Rust `NetworkAccess::post_with_timeout` and `get_with_timeout`, `zl-netutils::dns` IPv4-first failover fix, lock-free Neon `mixnet_post` / `mixnet_fetch_bytes` / `set_zns_custom_host`, `public/znsIdentity.js` + security tests, `ZnsProfileCard` + Sybyr Spoof Shield, `SendConfirmModal` mismatch lock and opt-in Reply-To, 1-tap Address Book Refresh, `znsReverse.ts` + History/Messages/Receive/VerifyAddress/MixnetDoctor/ClaimZns integration, deterministic vectors, `sybyr:verify`, `sybyr-e2e.js`, CI, and security documentation) were produced by our 4-person team during Zcash Build Weekend Kazakhstan.
* **AI Tool Usage Disclosure:** AI coding assistants (Gemini via Antigravity, Claude Opus 5.5, and ChatGPT Astra 6.3) generated and revised substantial portions of the Rust, Electron, React, automated tests, and documentation under team-defined interface contracts (`AGENTS.md`, `docs/SYBYR_CONTRACTS.md`). Team members defined the architecture, selected the implementation approach, integrated the tracks, ran the documented automated checks and live Testnet/Mainnet flows, and reviewed the resulting diffs. Verification scope and remaining limitations are documented in `docs/MEASUREMENTS.md`.
