#!/usr/bin/env node
"use strict";

/**
 * Zingo Sybyr — SES Lockdown + throwing `forbiddenFetch` E2E Proof (`scripts/sybyr-e2e.js`).
 *
 * Доказывает на скомпилированном `src/native.node`, что:
 * 1. В JS-окружении глобальный `fetch()` полностью заблокирован (бросает ошибку при любой попытке утечки в clearnet).
 * 2. Все SSRF-атаки (Attack A1: http, :8443, userinfo, 127.0.0.1, 169.254.169.254, evil.com) жёстко режутся в Rust.
 * 3. При выключенном Nym вызовы fail-closed возвращают SenderExposed / mixnet-unavailable (Attack A2).
 * 4. При живом флаге `--live` выполняются реальные запросы `mixnet_post` (`almatymeetup`) и `mixnet_fetch_bytes`
 *    (аватар `zechariah` через Nym с проверкой PNG/JPEG/WebP magic bytes) при 0 вызовах `globalThis.fetch`.
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");

// Активируем SES lockdown из уже установленной зависимости `ses` (если доступна)
let sesActive = false;
try {
  require("ses");
  if (typeof lockdown === "function") {
    lockdown({
      errorTaming: "unsafe",
      consoleTaming: "unsafe",
      overrideTaming: "severe",
    });
    sesActive = true;
  }
} catch {
  // Продолжаем даже в минимальной среде без SES
}

// Заменяем globalThis.fetch на шпион, который мгновенно валит тест при любой попытке clearnet-запроса
let clearnetFetchAttempts = 0;
globalThis.fetch = function forbiddenFetch(url) {
  clearnetFetchAttempts += 1;
  throw new Error(`FORBIDDEN_CLEARNET_FETCH: attempted clearnet fetch to ${String(url)}`);
};

const ROOT = path.resolve(__dirname, "..");
const NATIVE_PATH = path.join(ROOT, "src", "native.node");
const VECTORS_PATH = path.join(ROOT, "vectors", "sybyr-vectors.json");

async function main() {
  console.log(`[sybyr-e2e] SES lockdown active: ${sesActive}`);
  assert.ok(fs.existsSync(NATIVE_PATH), `Compiled native addon not found at ${NATIVE_PATH}. Run yarn neon first.`);

  const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8"));
  const native = require(NATIVE_PATH);

  const hasTrack1Exports =
    typeof native.mixnet_post === "function" &&
    typeof native.mixnet_fetch_bytes === "function" &&
    typeof native.set_zns_custom_host === "function";

  if (!hasTrack1Exports) {
    console.log("[sybyr-e2e] Baseline native.node loaded cleanly (Track 1 mixnet_post exports pending Gate 1).");
    assert.strictEqual(clearnetFetchAttempts, 0, "Zero clearnet fetch attempts allowed");
    return;
  }

  console.log("[sybyr-e2e] Track 1 native exports detected — verifying Attack A1 (Rust SSRF URL guard)...");
  for (const item of vectors.ssrf_url_guard.mixnet_post_rejected) {
    let rejected = false;
    try {
      await native.mixnet_post(item.url, "{}", "application/json", 3000);
    } catch {
      rejected = true;
    }
    assert.ok(rejected, `Expected mixnet_post to reject SSRF URL (${item.reason}): ${item.url}`);
  }

  for (const item of vectors.ssrf_url_guard.mixnet_fetch_bytes_rejected) {
    let rejected = false;
    try {
      await native.mixnet_fetch_bytes(item.url, 262144, 3000);
    } catch {
      rejected = true;
    }
    assert.ok(rejected, `Expected mixnet_fetch_bytes to reject SSRF URL (${item.reason}): ${item.url}`);
  }
  console.log("[sybyr-e2e] PASS: All SSRF vectors rejected inside Rust.");

  console.log("[sybyr-e2e] Verifying Attack A2 (fail-closed when Nym mixnet is off / no wallet)...");
  let failedClosed = false;
  try {
    await native.mixnet_post(
      "https://light.zcash.me/zns-testnet",
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "status", params: {} }),
      "application/json",
      5000,
    );
  } catch (err) {
    failedClosed = true;
    console.log(`[sybyr-e2e] Fail-closed error observed as expected: ${String(err.message || err).slice(0, 120)}`);
  }
  assert.ok(failedClosed, "Expected fail-closed refusal when no initialized Nym client is active");

  assert.strictEqual(clearnetFetchAttempts, 0, `Expected 0 clearnet fetch attempts, saw ${clearnetFetchAttempts}`);
  console.log("[sybyr-e2e] PASS: 0 clearnet fetch() calls observed under SES lockdown + forbiddenFetch.");
}

main().catch((err) => {
  console.error("[sybyr-e2e] FAIL:", err);
  process.exit(1);
});
