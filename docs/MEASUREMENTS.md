# Zingo Sybyr — Live Measurements & Privacy Audit (`MEASUREMENTS.md`)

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

Measured automatically via `node scripts/sybyr-bench.js --nym` on **2026-12-19T09:34:03.822Z** (in-process Nym 4.0 boot: **3026 ms**, `clearnetCalls = 0`, fresh Nym exit per uncached call):

| Operation (Over In-Process Nym 4.0) | Success | Min | Median | Max | Verified Result |
|---|---:|---:|---:|---:|---|
| Mainnet ZNS Resolve (`zechariah`, fresh Nym exit) | 5/5 | 2040 ms | **2581 ms** | 7025 ms | endpoint=https://main.zcashnames.com |
| Testnet ZNS Resolve (`almatymeetup`, fresh Nym exit) | 5/5 | 1755 ms | **2191 ms** | 12605 ms | route=nym |
| Testnet ZNS Doctor Probe (`status`, fresh Nym exit) | 5/5 | 2063 ms | **2625 ms** | 4367 ms | height=4761939 |
| Zcash.me Profile + Avatar OVER NYM (`zechariah`) | 4/5 | 2185 ms | **3672 ms** | 4174 ms | verdict=verified-match · avatar=PNG/JPEG/WebP over Nym |
| RAM Cache Hit (`zechariah`, repeat lookup) | 5/5 | 0 ms | **0 ms** | 0 ms | `route=cache` · 0 network calls |

## 3. Empirical Zero-Clearnet Audit (SES `forbiddenFetch` + Electron Main)

| Check | Tool | Expected | Verified Result |
|---|---|---|---|
| Live Nym 4.0 E2E (6 operations + live avatar over Nym) under SES lockdown | `node scripts/sybyr-e2e.js --live` | `0` clearnet calls | **PASS (`0` clearnet calls)** |
| N=5 Nym 4.0 benchmark suite with throwing `clearnetFetch` spy | `node scripts/sybyr-bench.js --nym` | `0` clearnet calls | **PASS (`0` clearnet calls)** |
| Main-only Nym methods absent from `public/preload.js` | `yarn sybyr:verify` | `0` exposed raw proxy methods | **PASS** |
| Zero LavaMoat policy drift | `LAVAMOAT_GENERATE_POLICY=1 yarn script:build` | `0` lines changed | **PASS (0-diff)** |
