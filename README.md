<p align="center">
  <img src="docs/assets/sybyr-hero.svg" width="100%" alt="Zingo Sybyr: Pay .zcash names inside Zingo PC over in-process Nym 4.0 with no silent clearnet fallback">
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

Send shielded payments to `.zcash` names in **Zingo PC**. Look up recipients, profiles and avatars through Nym and review the address before signing.

Zcash Build Weekend Kazakhstan (19–20 December 2026) · Primary category II, **Identity, Access & Communication** · Zingo × ZNS challenge, **[Integrating Zcash Names into Zingo](https://buildz.cash/challenge/zingo)**

### Verify in one command

After installing dependencies with `yarn setup`:

```bash
yarn sybyr:verify
```

Expected output: `ALL SYBYR VERIFICATION GATES PASSED.` This runs deterministic vector SHA-256 and production conformance checks, offline sample consistency checks, preload boundary verification, a 28-file renderer `no-fetch` scan, an exact upstream LavaMoat policy SHA-256 check (`0 diff`), Electron main ESLint, **56** Electron main security tests, and **34** Jest suites (**632** tests, including `src/theme/tokens.test.ts`, `src/i18n/I18nProvider.test.tsx`, `src/utils/spoofShield.test.ts`, and `ToAddrBox.test.tsx`). On a fresh clone, the script initializes the gitignored SwapKit placeholder file automatically without touching tracked files. The default command excludes native and live checks. Add `--e2e` for offline native checks or `--live` for both. Each requires SES and a matching `src/native.node` addon.

### Key engineering artifacts

| Artifact | What it proves |
|---|---|
| [`FINDINGS.md`](FINDINGS.md) | 8 engineering findings (`F-01` to `F-08`), including `zns:resolve` clearnet leak, Teredo IPv6 DNS timeout, and `zcashname-sdk@0.12.0` proof validation gaps |
| [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) | Controls and test coverage for A1 to A6 (SSRF, silent clearnet downgrade, address mismatch, SVG avatar XSS, traffic analysis) |
| [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md) & [`measurements-raw.json`](docs/measurements-raw.json) | Direct HTTPS summary and five recorded attempts per Nym operation. The injected fallback counter stayed at zero. |
| [`docs/SYBYR_CONTRACTS.md`](docs/SYBYR_CONTRACTS.md) | Frozen Rust, Neon, IPC, and UI contracts |
| [`docs/UPSTREAM_PR_PLAN.md`](docs/UPSTREAM_PR_PLAN.md) | 4 proposed upstream PRs (with explicit merge order) for `zingolib` and `zingo-pc`, including open Draft PR [`zingolabs/zingolib#3434`](https://github.com/zingolabs/zingolib/pull/3434) |
| [`docs/ZCASHNAME_SDK_ADVISORY.md`](docs/ZCASHNAME_SDK_ADVISORY.md) | Reproducible security advisory (`ZNS-01` to `ZNS-07`), offline Node PoC, and proposed patch for `zcashname-sdk@0.12.0` |
| **Upstream PR & diffs** | Draft PR [`zingolabs/zingolib#3434`](https://github.com/zingolabs/zingolib/pull/3434) · [`zingolabs/zingo-pc:70630d68...dev`](https://github.com/zingolabs/zingo-pc/compare/70630d68...mynbaev1989-cell:zingo-sybyr:dev) |

### Verify live on-chain Testnet ZNS records without installing

These live Testnet ZNS registrations are queried over Nym 4.0 during `node scripts/sybyr-e2e.js --live` and can be checked directly in the public explorer:

| Name | Testnet TXID | Block | Explorer |
|---|---|---|---|
| `zingosybyr.zcash` | `21e9c761f031e4cdf06eb34c4225ace500d802aa3b554b27a2ef5678bb9f0553` | `4762038` | [View on testnet.zcashnames.com](https://testnet.zcashnames.com/explorer?name=zingosybyr) |
| `almatymeetup.zcash` | `97de0167b6a57471a73c8d2330143183e62cd6133d0a29d0d985ebcbb391042a` | `4756701` | [View on testnet.zcashnames.com](https://testnet.zcashnames.com/explorer?name=almatymeetup) |
| `almatyvoter.zcash` | `370fcf05e9994364aef3ea3cf0211c936d7cf41dd0d3c245731562773b23f449` | `4756391` | [View on testnet.zcashnames.com](https://testnet.zcashnames.com/explorer?name=almatyvoter) |

---

## Live proof

<p align="center">
  <img src="docs/assets/sybyr-mainnet-profile-nym.png" width="100%" alt="Zingo Sybyr resolving zechariah.zcash on Mainnet with live 30 KB JPEG avatar fetched inside Rust over Nym 4.0">
  <br>
  <sub><b>Mainnet recipient check.</b> Zingo displays the profile and avatar for <code>zechariah.zcash</code>. The renderer receives image data from the main process.</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/sybyr-testnet-replyto-confirm.png" width="100%" alt="Testnet Send confirmation with renamed zingosybyr.zcash wallet, opt-in Reply-To checkbox, and pre-sign ZNS re-check over Nym">
      <br>
      <sub><b>Testnet payment review.</b> The screen shows the wallet alias, pre-sign address check and opt-in <code>sybyr:zingosybyr</code> memo before submission.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/sybyr-spoof-shield.png" width="100%" alt="Sybyr Spoof Shield blocking Cyrillic homoglyph zеchariah.zcash locally with zero network requests">
      <br>
      <sub><b>Sybyr Spoof Shield.</b> A mixed-script recipient triggers a local warning.</sub>
    </td>
  </tr>
</table>

### Testnet transactions and Mainnet lookup (19 December 2026)

ZecBlock lists the following three shielded transactions on 19 December 2026. The registry identifies the second one as the claim. A public TXID alone cannot establish a shielded amount, memo, ownership or network route.

| Action | What was observed | Explorer |
|---|---|---|
| Claim payment | The team reports `0.02698294 TAZ` for one year. | Block 4,762,037 · [`eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4`](https://testnet.zecblock.com/tx/eb3a8618da9cee0305c83e9cb3770027a1c6a0bf22373380f659628c45bd5da4) |
| Register `zingosybyr.zcash` | [ZNS Explorer](https://testnet.zcashnames.com/explorer?name=zingosybyr) lists the claim through 19 December 2027. The team reports a local `check_my_address` match and wallet rename. | Block 4,762,038 · [`21e9c761f031e4cdf06eb34c4225ace500d802aa3b554b27a2ef5678bb9f0553`](https://testnet.zecblock.com/tx/21e9c761f031e4cdf06eb34c4225ace500d802aa3b554b27a2ef5678bb9f0553) |
| Pay `almatymeetup.zcash` | `0.001 TAZ` with `sybyr:zingosybyr`. The team saw both `almatymeetup.zcash` and `almatyvoter.zcash` on reverse lookup. | Block 4,762,048 · [`714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64`](https://testnet.zecblock.com/tx/714a58004df4114075c5ce3bcaefed16404c1887454d4105b7162f970ea55b64) |

The team used `zechariah.zcash` for a read-only Mainnet profile and avatar check. The median uncached name lookup took 2,466 ms in the [five-run sample](docs/MEASUREMENTS.md).

---

## 1. Team

| Member | GitHub | Role and owned track |
|---|---|---|
| **Erlan Erasyl** | `@mynbaev1989-cell` | Team lead, chief architect, integration, CI/QA, live Testnet & release (`Track 4`) |
| **Nurbolat Nurgaliyev** *(Нурболат Нургалиев)* | `@Novichok-prog` | Rust Nym 4.0 `POST`/binary fetch, Neon bridge (read guard dropped before I/O), Electron Main IPC & `zcashname-sdk` advisory (`Track 1`) |
| **Yerassyl** | `@erasyltregali-art` | Send flow, Zcash.me profile card, Sybyr Spoof Shield & 1-tap contact refresh (`Track 2`) |
| **Ayatolla** | `@orazymbetayatolla-stack` | Private reverse lookup, shielded Reply-To, Mixnet Doctor & in-app ZNS claim (`Track 3`) |

---

## 2. Project description

In upstream Zingo PC (`70630d68`), the embedded mixnet from PR #531 handled broadcasts and USD price requests. The name lookup in `public/electron.js:939` still used the SDK’s direct network path (`F-01`). A wallet user could therefore reveal their IP to the name service before paying.

**Sybyr** (Kazakh “Сыбыр”, whisper) extends the existing Nym transport to identity queries. It reuses the project’s npm dependencies, LavaMoat policy and theme tokens.

<p align="center">
  <img src="docs/assets/sybyr-architecture.svg" width="100%" alt="Zingo Sybyr three-layer privacy architecture from React renderer through Electron Main IPC to Rust and Nym 4.0">
</p>

### What changed across the stack

1. **Network transport.** [The zingolib fork](https://github.com/mynbaev1989-cell/zingolib/tree/feat/mixnet-post) adds `NetworkAccess::post_with_timeout` and `get_with_timeout`. The Neon bridge restricts HTTPS hosts and drops the wallet read guard before waiting for network replies (`F-02`, `F-03`). `public/znsIdentity.js` adds a Nym-only 4-second hedged exit retry (`callWithNymHedge`) so a stalled Nym exit races a second fresh exit without ever falling back to clearnet, while fast errors (`SenderExposed`, allowlist) fail immediately. The fork also changes DNS server ordering on Windows (`F-07`).
2. **Recipient verification and 3-layer Sybyr Spoof Shield (Send and QuickSend):** Fetches `zcash.me/api/lookup/<name>` and recipient avatars (`*.supabase.co` / `*.zcash.me`) inside Rust over Nym (`PNG`/`JPEG`/`WebP` magic-byte checked `<= 256 KiB`, SVG rejected, `F-05`) and renders the profile card in Send (with full mismatch, clone, poisoning, and typosquat checks enforced in `SendConfirmModal` for both Send and QuickSend). Offers an opt-in **Check `.zcash` name via Nym** button when a user pastes a raw shielded Unified Address (zero passive queries, requires bidirectional reverse + fresh forward Nym match before attaching the name and loading the profile card without modifying the pasted address). Blocks Cyrillic, Greek, Bidi-isolate, and invisible-character spoofs (`zеchariah.zcash`, `\uFEFFalice.zcash`) locally before IPC, validates strict Merkle proof shapes (`F-08`), locks `SendConfirmModal` on ZNS vs Zcash.me address mismatches (`Attack A3`) or unreachable pre-send ZNS rechecks (`unchecked`) until the user explicitly acknowledges the warning, closes review immediately if an external `zcash:` URI mutates recipients mid-review, and runs local zero-ZNS-network HRP-aware 5+5 address-poisoning detection, 1-edit ZNS typosquatting alerts against saved contacts, and prior-payment history (`src/utils/spoofShield.ts`). ZNS remains the payment address source of truth.
3. **Private reverse lookup, History search, Dashboard display, Discreet Mode, and opt-in shielded Reply-To:** Opening History, Dashboard, or Messages starts no ZNS queries. Clicking **Resolve names via Nym** queries only external `sent` Unified Addresses (excluding wallet-owned UAs checked locally via `check_my_address` and all transparent `t`-addresses) in shuffled order with `150` to `450 ms` random jitter (`Attack A5`), enables searching History by resolved `.zcash` names, displays already-resolved names in Dashboard `RecentTransfers` with zero passive lookups, and masks resolved ZNS rows while Discreet Mode is active. `SendConfirmModal` offers opt-in `sybyr:<name>` Reply-To memos (disabled on `ZNS:` protocol memos and transparent/Deshielded outputs) with on-demand Nym verification in Messages.
4. **One-tap ZNS Address Book refresh:** Re-checks saved `.zcash`/`.zec` contacts over Nym with shuffle + jitter, rejects cross-chain or clearnet answers, and shows a reviewable diff modal before saving changes.
5. **In-app `.zcash` name registration and wallet rename (`zns-mint`):** Queries live availability, built-in `treasury_address` (never overridable by a custom resolver, and cross-checked against the second built-in Mainnet indexer when reachable so conflicting valid addresses block the claim quote), and `+2%` buffered ZEC pricing over Nym, blocks duplicate in-flight or recently confirmed claims, persists active pending claim tracking locally across wallet restarts for up to 7 days (unless verified or stopped earlier), builds the shielded `ZNS:claim:<term>:<name>:<ua>` payment (`<= 511` UTF-8 bytes in UI, inside the 512-byte Zcash memo ceiling enforced by Electron main), checks the confirmed payment and resolves the registered address again via built-in ZNS endpoints (cross-checking the second built-in Mainnet indexer when reachable against conflicting valid addresses), and optionally runs native `renameWallet`. English and Russian localization (`src/i18n/translations/{en,ru}.json`) covers all 182 Sybyr UI strings across modals, recipient warnings, reverse-lookup statuses, and Mixnet Doctor details (upstream `MixnetModal` copy remains English).
6. **Mixnet Doctor ZNS probe, RAM-only query audit log, and custom resolver:** Adds a live ZNS JSON-RPC `POST` probe inside `MixnetDoctor` (showing latency, synced height, and registry viewing key), an opt-in RAM-only **Nym ZNS query log** (last 50 outbound ZNS/Zcash.me/avatar queries with Nym vs clearnet counters, Discreet Mode masking, and one-click clear; never written to disk or exported in copied reports), and an HTTPS Custom ZNS Resolver routed over Nym with safe rollback on storage errors.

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
| **History & Messages reverse lookups** | The wallet checks ownership locally with `check_my_address` and filters out incoming, wallet-owned and transparent addresses. | The resolver sees each eligible outgoing UA. Shuffling and 150–450 ms jitter reduce ordering information. Timing correlation remains possible. |
| **Receive screen name check** | User IP address; `0` ZNS or Zcash.me requests on screen open | Receive submits a single user-selected wallet Unified Address through Nym only after an explicit click ("Check my ZNS name") |
| **Zcash.me profiles and avatars** | User IP address (`*.supabase.co` is never contacted by the renderer) | Profile JSON and avatar bytes are fetched inside Rust over Nym; the renderer receives only a validated `data:` URI |
| **Shielded claims** | The wallet checks availability and treasury at built-in endpoints and builds the memo locally. A shielded payment hides its amount and memo from public readers. | The treasury and relevant viewing-key holders can read the memo. Registration publicly binds the chosen UA to the name. |
| **Reply-To** | The optional tag travels in a shielded memo. | The recipient and relevant viewing-key holders can read it. A lookup discloses the name to the resolver and cannot authenticate the sender. |
| **Clearnet fail-closed default** | No silent downgrade when Nym is off (`HttpGetError::SenderExposed`); `public/electron.js` passes `clearnetFetch: null` | Production ZNS IPC in Electron main has no wired clearnet transport (renderer cannot invoke `net.fetch` via `zns:*`); the underlying `znsIdentity.js` factory supports injected clearnet only in isolated unit tests, and UI highlights `clearnet` with warning styling if ever returned |

### Trust boundary

* **Trusted:** The local OS and device, the compiled Rust `zingolib`/Nym 4.0 client, and the honesty of the built-in ZNS endpoints until live indexers include `with_proof` Merkle proofs (`F-04`) and clients cross-check `proof.root` against an independent indexer or on-chain root commitment (single-response `verifyProof()` validates proof structure and inclusion against the indexer's own reported root only).
* **Untrusted:** Renderer JavaScript (confined by SES `lockdown`, strict CSP, and LavaMoat), `zcash.me` profile payloads and `*.supabase.co` avatar bytes, sender-supplied `sybyr:<name>` Reply-To tags, individual Nym entry/exit nodes, and any user-configured custom ZNS resolver (blocked from supplying `treasury_address` or availability during name claims).
* **Out of scope / residual:** Compromised local OS, global passive timing correlation across mixnet traffic, the public on-chain address binding inherent to registering a `.zcash` name, local plaintext disk state outside RAM caches (`localStorage` pending claim tracking for up to 7 days until verified, stopped, or wallet-deleted; custom resolver URL in `settings.json`; saved `znsAlias` in `AddressBook.json`), single-indexer Testnet (`ENDPOINTS.test` has one built-in server), main-process presence confirmation on `zns:setResolverUrl` (planned for upstream PR 2), and upstream non-ZNS direct routes (SwapKit and non-USD fiat rates, as documented in `MixnetModal`).

---

## 4. Installation

### Pre-built demo packages (fastest way to test)

Cross-platform isolated builds (`Zingo Sybyr`, app ID `io.github.mynbaev1989.zingo-sybyr`, keeping wallets, AddressBook, Keychain, and settings separate from any existing Zingo PC install) are built by `.github/workflows/sybyr-release.yml` and published to [GitHub Releases](https://github.com/mynbaev1989-cell/zingo-sybyr/releases) alongside `sybyr-verification-build-weekend-2026.zip` and `SHA256SUMS.txt`. If no public release is published yet, [build from source](#build-from-source-prerequisites) below.

| Platform | Package | How to run (unsigned / ad-hoc demo build) |
|---|---|---|
| **Windows 10/11 (x64)** | `zingo-sybyr-windows-x64.zip` | Unzip and launch `Zingo Sybyr.exe` (SmartScreen: **More info** -> **Run anyway**) |
| **macOS Apple Silicon (arm64)** | `zingo-sybyr-mac-arm64.dmg` | Ad-hoc signed (not notarized): drag to `Applications`, then run `xattr -dr com.apple.quarantine "/Applications/Zingo Sybyr.app"` and open |
| **Linux (x64, Ubuntu 22.04+)** | `zingo-sybyr-x86_64.AppImage` | `chmod +x zingo-sybyr-x86_64.AppImage && ./zingo-sybyr-x86_64.AppImage --appimage-extract-and-run` |

**Zero-funds judge walkthrough:**
1. Verify downloaded package checksums against `SHA256SUMS.txt`, then launch **Zingo Sybyr**, create an empty **Mainnet** wallet, and wait for the sidebar badge to show **Mixnet ready**.
2. Open **Send**, type `zechariah.zcash`, and select the resolved result to inspect live Nym 4.0 resolution, the verified Zcash.me profile card, and the 30 KB JPEG avatar fetched inside Rust over Nym.
3. Click **Clear recipient** and paste `zеchariah.zcash` (Cyrillic `е`) to verify local **Sybyr Spoof Shield** blocks it with zero ZNS or Zcash.me network calls.
4. Click **Mixnet ready** in the sidebar (or **Settings -> Manage Nym**) and click **Nym ZNS query log** to inspect the RAM-only outbound ZNS/Zcash.me/avatar audit log (`0` clearnet ZNS calls; note that optional **Run diagnostics** probes the wallet sync server directly as labeled).
5. Turn off Nym for the session inside the modal, try an uncached `.zcash` lookup in **Send**, and confirm it refuses fail-closed without silently falling back to clearnet; then turn Nym back on.

### Build from source: prerequisites

* **Node.js** 22 or 24 and **Yarn** `1.22.22`
* **Rust** (stable), **CMake** and a C/C++ toolchain for `yarn neon`. Focused verification works without the native addon. The production build, full Jest suite and native E2E require `src/native.node`.

### Clone and install

```bash
git clone -b dev https://github.com/mynbaev1989-cell/zingo-sybyr.git
cd zingo-sybyr
# Optional: pin to the exact submission commit SHA
# git checkout <submission-sha>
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

# Five attempts per operation via Nym. New data goes to dist-verify/measurements-raw.json.
node scripts/sybyr-bench.js --nym

# Full repository Jest suite (183 suites, 2,296 tests; includes URI tests that load src/native.node)
node scripts/test.js --watchAll=false

# Rust URL guard & lock-discipline tests (--test-threads=1 on Windows)
cargo test --release --manifest-path native/Cargo.toml zns_guard_tests -- --test-threads=1
cargo test --release --manifest-path native/Cargo.toml mixnet -- --test-threads=1

# Package verification bundle + SHA-256 checksum
node scripts/pack-verification.js
```

Every push to `dev` runs both `.github/workflows/sybyr-ci.yml` and upstream `.github/workflows/ci.yml` on Ubuntu automatically.

---

## 7. Project limitations

### Known protocol and scope limitations

1. **Name-holder petitions (`F-06`).** This version does not implement signed petitions or signature login. See `buildz.cash/guides/TECHNICAL-GUIDE.md` and `appliedzcash.com/wishlist/signature-login/`.
2. **Sender-supplied Reply-To.** Resolving `sybyr:<name>` checks a destination. Anyone can write the tag.
3. **`with_proof` indexer behavior (`F-04`, `F-08`):** The recorded Mainnet sample omitted `proof` even when `with_proof: true` is sent. Sybyr validates proof fields strictly before calling `zcashname-sdk`'s `verifyProof()` whenever a proof is present, without blocking live resolution when absent. Until live indexers return verifiable proofs with cross-checked roots, a custom resolver remains non-authoritative (and is blocked from claim pricing and verification).
4. **Zcash.me Mainnet-only profiles:** `https://zcash.me/api/lookup/<name>` covers Mainnet only; Testnet lookups return `{ ok: false, reason: "mainnet-only" }` rather than mocking profiles.
5. **Instrumentation.** `scripts/sybyr-e2e.js --live` monitors `globalThis.fetch` and the injected clearnet transport under SES. `scripts/sybyr-bench.js --nym` monitors only the injected transport. Neither observes all DNS or socket traffic. See [measurements](docs/MEASUREMENTS.md).
6. **Testnet funds and hardcoded claim tiers:** Per ZBW Rule 4.5, in-app `ZNS:claim` registration is tested and demonstrated on Zcash Testnet using TAZ. Because indexer `status` does not return USD pricing tiers, `ANNUAL_USD` mirrors current `zns-mint/pricing.rs` tiers with a `+2%` ZEC quote buffer.

### Upstream attribution and AI disclosure (ZBW rules 4.4 and 4.6)

* **Upstream code and licenses (Rule 4.6):** Zingo Sybyr reuses the upstream codebase and dependencies with **0 added npm dependencies** and **0 modifications to `lavamoat/webpack/policy.json`**:

| Component | Version / Base | License | Source |
|---|---|---|---|
| `zingolabs/zingo-pc` | `dev` `70630d68` | MIT | [github.com/zingolabs/zingo-pc](https://github.com/zingolabs/zingo-pc) |
| `zingolabs/zingolib` | `c50a0bdf` | MIT | [github.com/zingolabs/zingolib](https://github.com/zingolabs/zingolib) |
| `zcashname-sdk` | `0.12.0` | MIT | [github.com/zcashme/ZNS](https://github.com/zcashme/ZNS) |
| `ses` | `2.3.0` | Apache-2.0 | [github.com/endojs/endo](https://github.com/endojs/endo) |
| `@lavamoat/webpack` / `lavamoat-core` | `3.0.1` / `19.0.1` | Apache-2.0 / MIT | [github.com/LavaMoat/lavamoat](https://github.com/LavaMoat/lavamoat) |

* **Work completed before Build Weekend:** Before the official start, we prepared the architecture contracts (`docs/SYBYR_CONTRACTS.md`), team workflow (`AGENTS.md`), verification plan, and upstream baseline inspection (`zingolabs/zingo-pc` `70630d68`, `zingolabs/zingolib` `c50a0bdf`).
* **Work completed during Build Weekend:** During Zcash Build Weekend Kazakhstan, our 4-person team implemented and integrated the Rust Nym 4.0 transport extensions (`NetworkAccess::post_with_timeout`, `get_with_timeout`, `zl-netutils::dns` IPv4-first failover), Neon bridge that releases the wallet read guard before network I/O (`mixnet_post`, `mixnet_fetch_bytes`, `set_zns_custom_host`), `public/znsIdentity.js` + security tests, `ZnsProfileCard` + 3-layer Sybyr Spoof Shield, `SendConfirmModal` mismatch/unchecked locks and opt-in Reply-To, 1-tap Address Book refresh, `znsReverse.ts` + History/Dashboard/Messages/Receive/VerifyAddress/MixnetDoctor/ClaimZns integration, deterministic vectors, `sybyr:verify`, `sybyr-e2e.js`, CI, live Testnet transactions, read-only Mainnet checks, and supporting documentation.
* **AI tool usage disclosure:** AI coding assistants (Google Antigravity / Gemini, Claude Code, and ChatGPT / Codex) generated and revised substantial portions of the Rust, Electron, React, automated tests, and documentation under team-defined interface contracts (`AGENTS.md`, `docs/SYBYR_CONTRACTS.md`). Team members defined the architecture, selected the implementation approach, integrated the tracks, ran the documented automated checks and live Testnet/Mainnet flows, and reviewed the resulting diffs. Verification scope and remaining limitations are documented in `docs/MEASUREMENTS.md`.
