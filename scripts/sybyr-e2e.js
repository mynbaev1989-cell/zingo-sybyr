#!/usr/bin/env node
"use strict";

/**
 * Zingo Sybyr — SES Lockdown + throwing `forbiddenFetch` E2E Proof (`scripts/sybyr-e2e.js`).
 *
 * Режимы:
 *   node scripts/sybyr-e2e.js          — быстрый оффлайн-пруф Attack A1 (SSRF в Rust) + Attack A2 (fail-closed)
 *   node scripts/sybyr-e2e.js --live   — живой E2E через реальный Nym 4.0 mixnet:
 *     doctorProbe + resolve(almatymeetup/test) + reverse + resolve(zechariah/main) +
 *     profile(zechariah/main) С ЖИВЫМ АВАТАРОМ ЧЕРЕЗ NYM + claimInfo(zingosybyr/test),
 *     всё при 0 вызовах globalThis.fetch и clearnetFetch под SES lockdown!
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

// Активируем SES lockdown из уже установленной зависимости `ses`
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
const { createZnsIdentity } = require(path.join(ROOT, "public", "znsIdentity.js"));

async function waitForNymReady(native, timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const raw = await native.network_status();
    const parsed = JSON.parse(raw);
    const state = parsed?.nym?.state || "none";
    if (state === "ready") {
      return Math.round(Date.now() - start);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Nym mixnet did not reach ready state within ${timeoutMs} ms`);
}

async function runLiveNymProof(native) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zingo-sybyr-e2e-"));
  const nymDir = path.join(tmpDir, "nym");
  fs.mkdirSync(nymDir, { recursive: true });

  console.log("[sybyr-e2e --live] Booting isolated ephemeral Nym 4.0 client (never touches user wallet)...");
  try {
    native.set_wallet_base_dir(tmpDir);
    native.set_nym_cache_dir(nymDir);
    await native.set_mixnet(true);
    native.init_new("https://testnet.zec.rocks:443", "test", "Medium", 3, "sybyr-e2e.dat");

    const bootMs = await waitForNymReady(native);
    console.log(`[sybyr-e2e --live] Nym 4.0 Ready in ${bootMs} ms!`);

    const zns = createZnsIdentity({
      getNative: () => native,
      clearnetFetch: (url) => {
        clearnetFetchAttempts += 1;
        throw new Error(`FORBIDDEN_CLEARNET_IPC_FETCH: ${String(url)}`);
      },
      // Ускоряем проверку reverse (jitter проверен в unit-тестах A5)
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 200))),
    });

    async function withNymRetry(fn, isGood) {
      let out = await fn();
      if (isGood(out)) return out;
      await waitForNymReady(native, 30000);
      return fn();
    }

    // 1. Live Testnet doctorProbe OVER NYM
    const probe = await withNymRetry(() => zns.doctorProbe("test"), (r) => r && r.ok);
    assert.strictEqual(probe.ok, true, `doctorProbe failed: ${JSON.stringify(probe)}`);
    assert.ok(probe.syncedHeight > 4700000, `unexpected syncedHeight: ${probe.syncedHeight}`);
    console.log(`[sybyr-e2e --live] 1/6 doctorProbe(test) OVER NYM: height=${probe.syncedHeight}, rtt=${probe.rttMs}ms`);

    // 2. Live Testnet resolve("almatymeetup") OVER NYM + cache hit
    const resTest = await withNymRetry(() => zns.resolve("almatymeetup", "test"), (r) => r && r.ok);
    assert.strictEqual(resTest.ok, true, `resolve(almatymeetup) failed: ${JSON.stringify(resTest)}`);
    assert.strictEqual(resTest.route, "nym", `expected nym route, got ${resTest.route}`);
    assert.ok(resTest.address.startsWith("utest1"), "expected utest1 UA");
    console.log(`[sybyr-e2e --live] 2/6 resolve(almatymeetup, test) OVER NYM: ${resTest.address.slice(0, 18)}... (${resTest.rttMs}ms)`);

    const resTestCache = await zns.resolve("almatymeetup", "test");
    assert.strictEqual(resTestCache.ok, true);
    assert.strictEqual(resTestCache.route, "cache");
    assert.strictEqual(resTestCache.rttMs, 0);
    console.log("[sybyr-e2e --live]     RAM cache hit verified: route=cache, rtt=0ms");

    // 3. Live Testnet reverse([almatymeetupAddr]) OVER NYM
    const revTest = await withNymRetry(() => zns.reverse([resTest.address], "test"), (r) => r && r.ok);
    assert.strictEqual(revTest.ok, true, `reverse failed: ${JSON.stringify(revTest)}`);
    const entry = revTest.results[resTest.address];
    assert.ok(entry && entry.names.some((n) => n.name === "almatymeetup"), `expected almatymeetup in ${JSON.stringify(entry)}`);
    assert.strictEqual(entry.route, "nym");
    console.log(`[sybyr-e2e --live] 3/6 reverse(test) OVER NYM: found [${entry.names.map((n) => n.name).join(", ")}] (${entry.rttMs}ms)`);

    // 4. Live Mainnet resolve("zechariah") OVER NYM
    const resMain = await withNymRetry(() => zns.resolve("zechariah", "main"), (r) => r && r.ok);
    assert.strictEqual(resMain.ok, true, `resolve(zechariah) failed: ${JSON.stringify(resMain)}`);
    assert.strictEqual(resMain.route, "nym");
    assert.ok(resMain.address.startsWith("u1"), "expected u1 Mainnet UA");
    console.log(`[sybyr-e2e --live] 4/6 resolve(zechariah, main) OVER NYM: ${resMain.address.slice(0, 18)}... via ${resMain.endpoint} (${resMain.rttMs}ms)`);

    // 5. Live Mainnet profile("zechariah") + AVATAR BYTES FETCHED OVER NYM!
    const prof = await withNymRetry(
      () => zns.profile("zechariah", "main", { znsAddress: resMain.address }),
      (r) => r && r.ok && Boolean(r.profile && r.profile.avatarDataUri),
    );
    assert.strictEqual(prof.ok, true, `profile(zechariah) failed: ${JSON.stringify(prof)}`);
    assert.strictEqual(prof.route, "nym");
    assert.strictEqual(prof.addressMismatch, false);
    assert.strictEqual(prof.verdict, "verified-match");
    assert.ok(
      typeof prof.profile.avatarDataUri === "string" &&
        /^data:image\/(png|jpeg|webp);base64,/.test(prof.profile.avatarDataUri),
      `expected live avatar data URI fetched over Nym, got: ${String(prof.profile.avatarDataUri).slice(0, 60)}`,
    );
    console.log(
      `[sybyr-e2e --live] 5/6 profile(zechariah, main) + AVATAR OVER NYM: verdict=${prof.verdict}, avatar=${prof.profile.avatarDataUri.slice(0, 32)}... (${prof.profile.avatarDataUri.length} chars, ${prof.rttMs}ms)`,
    );

    // 6. Live Testnet claimInfo("zingosybyr", "1y") OVER NYM
    const quote = await withNymRetry(
      () => zns.claimInfo("zingosybyr", "1y", resTest.address, "test", { zecUsdPrice: 643.62 }),
      (r) => r && r.ok,
    );
    assert.strictEqual(quote.ok, true, `claimInfo failed: ${JSON.stringify(quote)}`);
    assert.strictEqual(quote.route, "nym");
    assert.ok(quote.treasuryAddress.startsWith("utest1"), "expected live treasuryAddress");
    assert.ok(quote.memo.startsWith("ZNS:claim:1y:zingosybyr:"), "expected valid ZNS:claim memo");
    console.log(
      `[sybyr-e2e --live] 6/6 claimInfo(zingosybyr, 1y, test) OVER NYM: available=${quote.available}, usd=$${quote.usdPrice}, zats=${quote.estimatedZats}`,
    );

    assert.strictEqual(clearnetFetchAttempts, 0, `Expected 0 clearnet fetch attempts, saw ${clearnetFetchAttempts}`);
    console.log("[sybyr-e2e --live] PASS: ALL 6 LIVE NYM 4.0 PROOFS SUCCEEDED WITH 0 CLEARNET CALLS!");
  } finally {
    try {
      native.deinitialize();
    } catch {
      // ignore cleanup error
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp file lock
    }
  }
}

async function main() {
  const isLive = process.argv.includes("--live");
  console.log(`[sybyr-e2e] SES lockdown active: ${sesActive}`);
  if (isLive) {
    assert.strictEqual(sesActive, true, "--live requires active SES lockdown");
  }
  assert.ok(fs.existsSync(NATIVE_PATH), `Compiled native addon not found at ${NATIVE_PATH}. Run yarn neon first.`);

  const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8"));
  const native = require(NATIVE_PATH);

  const hasTrack1Exports =
    typeof native.mixnet_post === "function" &&
    typeof native.mixnet_fetch_bytes === "function" &&
    typeof native.set_zns_custom_host === "function";

  if (!hasTrack1Exports) {
    assert.strictEqual(
      isLive,
      false,
      "--live requires Track 1 native exports (mixnet_post, mixnet_fetch_bytes, set_zns_custom_host)",
    );
    console.log("[sybyr-e2e] Baseline native.node loaded cleanly (Track 1 mixnet_post exports not present).");
    assert.strictEqual(clearnetFetchAttempts, 0, "Zero clearnet fetch attempts allowed");
    return;
  }

  console.log("[sybyr-e2e] Track 1 native exports detected — verifying Attack A1 (Rust SSRF URL guard)...");
  for (const item of vectors.ssrf_url_guard.mixnet_post_rejected) {
    let rejected = false;
    try {
      await native.mixnet_post(item.url, "{}", "application/json", 3000);
    } catch (err) {
      const msg = String((err && err.message) || err);
      assert.ok(/UrlRejected/.test(msg), `Expected UrlRejected for ${item.url}, got: ${msg}`);
      rejected = true;
    }
    assert.ok(rejected, `Expected mixnet_post to reject SSRF URL (${item.reason}): ${item.url}`);
  }

  for (const item of vectors.ssrf_url_guard.mixnet_fetch_bytes_rejected) {
    let rejected = false;
    try {
      await native.mixnet_fetch_bytes(item.url, 262144, 3000);
    } catch (err) {
      const msg = String((err && err.message) || err);
      assert.ok(/UrlRejected/.test(msg), `Expected UrlRejected for ${item.url}, got: ${msg}`);
      rejected = true;
    }
    assert.ok(rejected, `Expected mixnet_fetch_bytes to reject SSRF URL (${item.reason}): ${item.url}`);
  }
  for (const hexHost of ["0x7f.0x1", "0xa9.0xfe.0xa9.0xfe", "127.0.0.0x1", "a.b"]) {
    let rejected = false;
    try {
      native.set_zns_custom_host(hexHost);
    } catch (err) {
      const msg = String((err && err.message) || err);
      assert.ok(/UrlRejected/.test(msg), `Expected UrlRejected for set_zns_custom_host(${hexHost}), got: ${msg}`);
      rejected = true;
    }
    assert.ok(rejected, `Expected set_zns_custom_host to reject ${hexHost}`);
  }
  console.log("[sybyr-e2e] PASS: All SSRF vectors rejected with UrlRejected inside Rust.");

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
    const msg = String((err && err.message) || err);
    assert.ok(
      /Lightclient is not initialized|SenderExposed|Offline/.test(msg),
      `Expected fail-closed refusal message, got: ${msg}`,
    );
    failedClosed = true;
    console.log(`[sybyr-e2e] Fail-closed error observed as expected: ${msg.slice(0, 120)}`);
  }
  assert.ok(failedClosed, "Expected fail-closed refusal when no initialized Nym client is active");

  if (process.argv.includes("--live")) {
    await runLiveNymProof(native);
  }

  assert.strictEqual(clearnetFetchAttempts, 0, `Expected 0 clearnet fetch attempts, saw ${clearnetFetchAttempts}`);
  console.log("[sybyr-e2e] PASS: 0 clearnet fetch() calls observed under SES lockdown + forbiddenFetch.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[sybyr-e2e] FAIL:", err);
  process.exit(1);
});
