# Zingo Sybyr: Live Measurements & Privacy Audit (`MEASUREMENTS.md`)

The team recorded the direct HTTPS reference at **2026-12-19T07:34:08.686Z**. Only this summary survives. The original counter counted completed HTTP responses, including error statuses. Sample notes do not establish that all five responses had identical data.

## 1. Direct Endpoint Baseline (Pre-Mixnet Reference, `N = 5`)

This reference ran outside the wallet, at a different time from the Nym run. It cannot isolate the cost of the mixnet.

| Endpoint & Operation | Method | Responses | Min | Median | Max | Sample notes |
|---|---|---:|---:|---:|---:|---|
| Mainnet ZNS (`main.zcashnames.com` · `status`) | `POST` | 5/5 | 143 ms | **164 ms** | 919 ms | synced=true · height=3692522 |
| Mainnet ZNS Failover (`light.zcash.me/zns-mainnet` · `status`) | `POST` | 5/5 | 120 ms | **128 ms** | 1015 ms | failover height=3692522 |
| Mainnet ZNS Resolve (`zechariah`, `with_proof: true`) | `POST` | 5/5 | 112 ms | **117 ms** | 124 ms | proof present=false |
| Testnet ZNS (`light.zcash.me/zns-testnet` · `status`) | `POST` | 5/5 | 117 ms | **121 ms** | 132 ms | height=4761670 · treasury=present |
| Testnet ZNS Resolve (`almatymeetup`, `with_proof: true`) | `POST` | 5/5 | 120 ms | **132 ms** | 165 ms | resolved=true |
| Zcash.me Profile API (`zechariah`, Mainnet) | `GET` | 5/5 | 121 ms | **153 ms** | 1720 ms | verified=true · avatarHost=fpwrazvgrmatlajjzdiq.supabase.co |

### Observations from the recorded baseline
* **Mainnet primary and fallback:** `main.zcashnames.com` and `light.zcash.me/zns-mainnet` both returned the same height for the sampled `status` calls.
* **Testnet live registry:** `light.zcash.me/zns-testnet` reports `treasury_address` in `status` and resolves `almatymeetup`.
* **Opportunistic proof handling (`F-04`):** `with_proof: true` returned `proof present=false` on Mainnet, so clients still need a policy for missing proofs.
* **Avatar host boundary (`F-05`):** `zcash.me/api/lookup/zechariah` serves avatars from `fpwrazvgrmatlajjzdiq.supabase.co`, validating Rust `mixnet_fetch_bytes` allowlist (`*.supabase.co`, `*.zcash.me`, `zcash.me`).

---

## 2. Uncached Nym 4.0 lookups and RAM cache (`N = 5`)

The team ran `node scripts/sybyr-bench.js --nym` at **2026-12-19T12:52:14.714Z**. Readiness polling took **14079 ms** after initialization. See [the archived samples](measurements-raw.json). This archived `N = 5` run predates the Dec 20 4-second hedged exit retry and Mainnet dual-indexer claim cross-check and is kept unmodified as the recorded baseline. A fresh JS client avoids its own cache. These samples do not identify individual Nym exits.

| Operation (Over In-Process Nym 4.0) | Success | Min | Median | Max | Verified Result |
|---|---:|---:|---:|---:|---|
| Mainnet ZNS Resolve (`zechariah`, uncached) | 5/5 | 1993 ms | **2466 ms** | 3256 ms | endpoint=https://main.zcashnames.com |
| Testnet ZNS Resolve (`almatymeetup`, uncached) | 5/5 | 2229 ms | **2583 ms** | 2829 ms | route=nym |
| Testnet ZNS Doctor Probe (`status`, uncached) | 5/5 | 1771 ms | **3246 ms** | 12488 ms | height=4762441 |
| Zcash.me Profile + Avatar OVER NYM (`zechariah`) | 5/5 | 6121 ms | **7552 ms** | 26713 ms | verdict=verified-match · avatar=PNG/JPEG/WebP over Nym |
| RAM cache hit (`zechariah`, five timed repeat lookups) | 5/5 | 0.003 ms | **0.005 ms** | 0.041 ms | `route=cache`, elapsed time measured locally |

The profile row uses the sum of reported profile and avatar RTTs. The original success counter required a successful profile. Only the first sample note records avatar presence, so the five timings cannot establish five successful image downloads. The maximum is also the nearest-rank p95 for five samples.

## 3. Instrumentation Scope & Verification Commands

* **Observed in this benchmark run:** `clearnetCallsObserved = 0` across all 5-run Nym 4.0 benchmarks (throwing `clearnetFetch` spy attached).
* **Instrumentation boundary.** This benchmark counts only the injected `clearnetFetch` callback. Live E2E separately instruments that callback and `globalThis.fetch` under SES. Rust refusal when Nym is off is covered separately in `uplink::tests::mixnet_off_refuses_every_get_and_post`. No OS-level packet capture is included.
* **Reproducible verification commands (run directly rather than reading static status text):**
  * `yarn sybyr:verify`: vector SHA-256 + production conformance, preload boundary, zero renderer `fetch()` (28 modules), LavaMoat upstream SHA-256 check, `lint:main`, 56 Electron main security tests, and 34 Jest suites (632 tests).
  * `node scripts/sybyr-e2e.js --live`: live Nym 4.0 E2E (requires active SES `lockdown` and Track 1 native exports).
  * `LAVAMOAT_GENERATE_POLICY=1 yarn script:build && git diff --exit-code lavamoat/webpack/policy.json`: production LavaMoat 0-diff build check.

## 4. Running a new benchmark

- `node scripts/sybyr-bench.js --baseline` sends direct HTTPS requests that expose the caller’s IP. It writes `dist-verify/baseline.md` and counts HTTP 200 responses with the expected fields.
- `node scripts/sybyr-bench.js --nym` requires the compiled addon. It writes `dist-verify/measurements-raw.json`. New profile samples require a matching profile and an avatar and measure elapsed time through image retrieval. Compare with the historical RTT sum cautiously.
- Neither mode changes the archived evidence. The verification command checks the recorded sample counts and statistics offline. It cannot attest to how they were collected.
