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

> **Status:** Track 1 (`NetworkAccess::post_with_timeout` + lock-free Neon `mixnet_post` / `mixnet_fetch_bytes`) merges at **Gate 1 (Sat 20:00 UTC+5)**. This section will be populated with real Nym 4.0 fresh-exit RTTs, RAM cache (`0 ms`), and the `0`-clearnet-packet audit via `node scripts/sybyr-bench.js --nym` + `node scripts/sybyr-e2e.js --live` prior to Hard Feature Freeze (Sun 15:00 UTC+5).

## 3. Empirical Zero-Clearnet Audit (SES `forbiddenFetch` + Electron Main)

| Check | Tool | Expected | Status |
|---|---|---|---|
| Renderer external `fetch()` blocked under SES lockdown | `node scripts/sybyr-e2e.js` | `0` clearnet calls | Passing (baseline `native.node`) |
| Main-only Nym methods absent from `public/preload.js` | `yarn sybyr:verify` | `0` exposed raw proxy methods | Passing |
| Zero LavaMoat policy drift | `git diff --exit-code -- lavamoat/webpack/policy.json` | `0` lines changed | Passing |
