# Zingo Sybyr: Live Measurements & Privacy Audit (`MEASUREMENTS.md`)

Generated automatically by `node scripts/sybyr-bench.js` on **2026-12-19T07:34:08.686Z** (`N = 5` runs per endpoint).

## 1. Direct Endpoint Baseline (Pre-Mixnet Reference, `N = 5`)

These direct HTTPS measurements establish upstream endpoint latency, sync heights, failover health, and live schema facts before adding Nym 4.0 mixnet hops.

| Endpoint & Operation | Method | Success | Min | Median | Max | Verified Live Facts |
|---|---|---:|---:|---:|---:|---|
| Mainnet ZNS (`main.zcashnames.com` · `status`) | `POST` | 5/5 | 143 ms | **164 ms** | 919 ms | synced=true · height=3692522 |
| Mainnet ZNS Failover (`light.zcash.me/zns-mainnet` · `status`) | `POST` | 5/5 | 120 ms | **128 ms** | 1015 ms | failover height=3692522 |
| Mainnet ZNS Resolve (`zechariah`, `with_proof: true`) | `POST` | 5/5 | 112 ms | **117 ms** | 124 ms | proof present=false |
| Testnet ZNS (`light.zcash.me/zns-testnet` · `status`) | `POST` | 5/5 | 117 ms | **121 ms** | 132 ms | height=4761670 · treasury=present |
| Testnet ZNS Resolve (`almatymeetup`, `with_proof: true`) | `POST` | 5/5 | 120 ms | **132 ms** | 165 ms | resolved=true |
| Zcash.me Profile API (`zechariah`, Mainnet) | `GET` | 5/5 | 121 ms | **153 ms** | 1720 ms | verified=true · avatarHost=fpwrazvgrmatlajjzdiq.supabase.co |

### Protocol Observations Confirmed Automatically
* **Mainnet primary & failover parity:** `main.zcashnames.com` and `light.zcash.me/zns-mainnet` both answer identical JSON-RPC `POST` calls.
* **Testnet live registry:** `light.zcash.me/zns-testnet` reports `treasury_address` in `status` and resolves `almatymeetup`.
* **Opportunistic proof handling (`F-04`):** `with_proof: true` currently returns `proof present=false` on Mainnet, validating Sybyr's opportunistic verification strategy.
* **Avatar host boundary (`F-05`):** `zcash.me/api/lookup/zechariah` serves avatars from `fpwrazvgrmatlajjzdiq.supabase.co`, validating Rust `mixnet_fetch_bytes` allowlist (`*.supabase.co`, `*.zcash.me`, `zcash.me`).

---

## 2. In-Process Nym 4.0 Fresh-Exit vs RAM Cache (`N = 5`)

Measured automatically via `node scripts/sybyr-bench.js --nym` on **2026-12-19T10:32:52.742Z** (in-process Nym 4.0 boot: **6058 ms**, `clearnetCallsObserved = 0`, fresh Nym exit per uncached call; raw per-run samples saved to [`docs/measurements-raw.json`](measurements-raw.json)):

| Operation (Over In-Process Nym 4.0) | Success | Min | Median | Max | Verified Result |
|---|---:|---:|---:|---:|---|
| Mainnet ZNS Resolve (`zechariah`, fresh Nym exit) | 5/5 | 1937 ms | **2602 ms** | 3762 ms | endpoint=https://main.zcashnames.com |
| Testnet ZNS Resolve (`almatymeetup`, fresh Nym exit) | 5/5 | 2146 ms | **2329 ms** | 4841 ms | route=nym |
| Testnet ZNS Doctor Probe (`status`, fresh Nym exit) | 5/5 | 2335 ms | **3462 ms** | 12376 ms | height=4762090 |
| Zcash.me Profile + Avatar OVER NYM (`zechariah`) | 4/5 *(1 transient Nym gateway reconnect)* | 1735 ms | **2841 ms** | 7113 ms | verdict=verified-match · avatar=PNG/JPEG/WebP over Nym |
| RAM Cache Hit (`zechariah`, 5 timed repeat lookups) | 5/5 | 0.006 ms | **0.011 ms** | 0.048 ms | `route=cache` · 0 network calls |

## 3. Instrumentation Scope & Verification Commands

* **Observed in this benchmark run:** `clearnetCallsObserved = 0` across all 5-run Nym 4.0 benchmarks (throwing `clearnetFetch` spy attached).
* **Instrumentation boundary:** During the tested ZNS workflows, our JavaScript instrumentation observed `0` calls to `globalThis.fetch` and the injected clearnet transport; inside Rust, `zl-netutils::NetworkAccess` refuses all `GET`/`POST` requests with `HttpGetError::SenderExposed` when Nym is off (verified by `uplink::tests::mixnet_off_refuses_every_get_and_post`). Independent OS-level packet capture remains external verification.
* **Reproducible verification commands (run directly rather than reading static status text):**
  * `yarn sybyr:verify`: vector SHA-256 + production conformance, preload boundary, zero renderer `fetch()`, LavaMoat upstream SHA-256 check, `eslint:main`, 28 Electron main security tests, and 31 Jest suites.
  * `node scripts/sybyr-e2e.js --live`: live Nym 4.0 E2E (requires active SES `lockdown` and Track 1 native exports).
  * `LAVAMOAT_GENERATE_POLICY=1 node scripts/build.js && git diff --exit-code lavamoat/webpack/policy.json`: production LavaMoat 0-diff build check.
