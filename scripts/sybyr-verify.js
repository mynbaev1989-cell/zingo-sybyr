#!/usr/bin/env node
"use strict";

/**
 * Единый проверочный шлюз Zingo Sybyr (`yarn sybyr:verify`).
 * Проверяет целостность векторов, границы безопасности preload/LavaMoat,
 * тесты Electron main, Jest-тесты (включая tokens.test.ts) и опционально SES E2E.
 */

const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

function runStep(label, cmd, args, extraEnv = {}) {
  console.log(`\n==> [sybyr:verify] ${label}`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: false,
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    const detail = res.error ? ` (${res.error.message})` : ` (exit ${res.status})`;
    console.error(`FAIL: ${label}${detail}`);
    process.exit(res.status || 1);
  }
}

async function checkVectors() {
  console.log("\n==> [sybyr:verify] Deterministic vectors, SHA256SUMS & production conformance");
  const vecPath = path.join(ROOT, "vectors", "sybyr-vectors.json");
  const sumPath = path.join(ROOT, "vectors", "SHA256SUMS");
  const buf = fs.readFileSync(vecPath);
  const parsed = JSON.parse(buf.toString("utf8"));
  if (!parsed.zns_claim_pricing || !parsed.ssrf_url_guard || !parsed.spoof_shield) {
    throw new Error("vectors/sybyr-vectors.json missing required sections");
  }
  const actual = crypto.createHash("sha256").update(buf).digest("hex");
  const expected = fs.readFileSync(sumPath, "utf8").trim().split(/\s+/)[0];
  if (actual !== expected) {
    throw new Error(`SHA256SUMS mismatch: ${actual} !== ${expected}`);
  }

  // Вызываем реальный производственный public/znsIdentity.js с нулевым допуском (0 zats) и негативными кейсами
  const {
    createZnsIdentity,
    sniffImageMime,
    claimUsd,
    claimZats,
    validateResolverUrl,
    isAvatarHost,
  } = require(path.join(ROOT, "public", "znsIdentity.js"));
  const pricing = parsed.zns_claim_pricing;
  assert.equal(pricing.annual_usd_by_length.length, 10);
  pricing.annual_usd_by_length.forEach((annual, i) => {
    const name = "a".repeat(i + 1);
    assert.equal(claimUsd(name, "1y"), annual);
    assert.equal(claimUsd(name, "forever"), annual * pricing.forever_multiplier);
    assert.equal(claimZats(annual, 100), annual * (10000 + pricing.volatility_buffer_bps) * 100);
  });
  for (const key of ["zns_claim_pricing", "spoof_shield", "avatar_magic_bytes", "reply_to_memo"]) {
    assert.ok(parsed[key].cases.length > 0, key);
  }
  const testTreasury = "utest1" + "t".repeat(70);
  const testUa = "utest1" + "q".repeat(70);
  const zns = createZnsIdentity({
    getNative: () => ({
      mixnet_post: async (_url, body) => {
        const req = JSON.parse(body);
        const result = req.method === "status" ? { treasury_address: testTreasury } : null;
        return JSON.stringify({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result }), rtt_ms: 1 });
      },
    }),
  });

  for (const c of parsed.zns_claim_pricing.cases) {
    const addr = c.address_length ? "utest1" + "q".repeat(Math.max(10, c.address_length - 6)) : testUa;
    const out = await zns.claimInfo(c.name, c.term, addr, "test", { zecUsdPrice: c.zec_usd || 600 });
    if (c.expected_valid) {
      if (!out.ok) throw new Error(`Vector ${c.id}: expected ok, got ${out.reason}`);
      assert.equal(out.memo, `ZNS:claim:${c.term}:${c.name}:${addr}`, c.id);
      assert.equal(out.treasuryAddress, testTreasury, c.id);
      if (out.usdPrice !== c.expected_usd) throw new Error(`Vector ${c.id}: USD ${out.usdPrice} !== ${c.expected_usd}`);
      if (out.estimatedZats !== c.expected_min_zats_with_buffer) {
        throw new Error(`Vector ${c.id}: exact zats ${out.estimatedZats} !== ${c.expected_min_zats_with_buffer}`);
      }
    } else {
      if (out.ok) throw new Error(`Vector ${c.id}: expected rejection (${c.expected_reason}), got ok`);
      if (c.expected_reason && out.reason !== c.expected_reason) {
        throw new Error(`Vector ${c.id}: reason ${out.reason} !== ${c.expected_reason}`);
      }
    }
  }

  // Проверяем ssrf_url_guard векторы против production validateResolverUrl / isAvatarHost
  for (const okUrl of parsed.ssrf_url_guard.mixnet_post_allowed) {
    if (!validateResolverUrl(okUrl)) throw new Error(`SSRF vector allowed POST rejected: ${okUrl}`);
  }
  for (const okAvatar of parsed.ssrf_url_guard.mixnet_fetch_bytes_allowed) {
    if (!isAvatarHost(new URL(okAvatar).hostname)) throw new Error(`SSRF vector allowed avatar rejected: ${okAvatar}`);
  }
  for (const badAvatar of parsed.ssrf_url_guard.mixnet_fetch_bytes_rejected) {
    const u = validateResolverUrl(badAvatar.url);
    if (u && isAvatarHost(u.hostname)) throw new Error(`SSRF vector bad avatar accepted: ${badAvatar.url}`);
  }

  // Проверяем profile/verdict векторы spoof_shield против production zns.profile()
  for (const c of parsed.spoof_shield.cases) {
    if (!c.profile_username) continue;
    const bare = c.input.replace(/\.(?:zcash|zec)$/i, "");
    const payload = {
      username: c.profile_username,
      address: c.profile_address || "u1" + "a".repeat(32),
      address_verified: Boolean(c.profile_address_verified),
      zns_active: true,
    };
    const profZns = createZnsIdentity({
      getNative: () => ({
        mixnet_fetch_bytes: async () =>
          JSON.stringify({
            status: 200,
            content_type: "application/json",
            body_base64: Buffer.from(JSON.stringify(payload), "utf8").toString("base64"),
            rtt_ms: 1,
          }),
      }),
    });
    const profOut = await profZns.profile(bare, "main", { znsAddress: c.zns_address });
    if (!profOut.ok) throw new Error(`Spoof vector ${c.id}: expected ok profile, got ${profOut.reason}`);
    if (typeof c.expected_suffixed_clone === "boolean" && profOut.profile.isSuffixedClone !== c.expected_suffixed_clone) {
      throw new Error(`Spoof vector ${c.id}: isSuffixedClone ${profOut.profile.isSuffixedClone} !== ${c.expected_suffixed_clone}`);
    }
    if (typeof c.expected_mismatch === "boolean" && profOut.addressMismatch !== c.expected_mismatch) {
      throw new Error(`Spoof vector ${c.id}: addressMismatch ${profOut.addressMismatch} !== ${c.expected_mismatch}`);
    }
    if (c.expected_verdict && profOut.verdict !== c.expected_verdict) {
      throw new Error(`Spoof vector ${c.id}: verdict ${profOut.verdict} !== ${c.expected_verdict}`);
    }
  }

  // Проверяем реальную проверку magic bytes в public/znsIdentity.js
  for (const c of parsed.avatar_magic_bytes.cases) {
    const detected = sniffImageMime(Buffer.from(c.hex_prefix, "hex"));
    if (c.accepted && detected !== c.expected_mime) {
      throw new Error(`Avatar vector ${c.id}: detected ${detected} !== ${c.expected_mime}`);
    }
    if (!c.accepted && detected !== null) {
      throw new Error(`Avatar vector ${c.id}: expected null, got ${detected}`);
    }
  }

  console.log(`PASS: vectors/sybyr-vectors.json verified against production znsIdentity.js (${actual.slice(0, 16)}...)`);
}

function checkRecordedSamples() {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/measurements-raw.json"), "utf8"));
  assert.equal(raw.runs, 5);
  assert.equal(raw.clearnetCallsObserved, 0);
  const { ramCacheHit: cache } = raw.operations;
  assert.equal(cache.route, "cache");
  assert.equal(cache.okRuns, raw.runs);
  for (const key of ["mainnetResolve", "testnetResolve", "testnetDoctorProbe", "mainnetProfileAndAvatar", "ramCacheHit"]) {
    const op = raw.operations[key];
    const samples = key === "ramCacheHit" ? op.samplesMs : op.metrics.runs;
    assert.equal(samples.length, op.okRuns, key);
    assert.ok(samples.length > 0 && samples.length <= raw.runs, key);
    assert.ok(samples.every((n) => Number.isFinite(n) && n >= 0), key);
    if (op.metrics) {
      assert.equal(op.metrics.min, Math.min(...samples), key);
      assert.equal(op.metrics.max, Math.max(...samples), key);
      const sorted = [...samples].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
      assert.equal(op.metrics.median, median, key);
      assert.equal(op.metrics.p95, sorted[Math.ceil(sorted.length * 0.95) - 1], key);
    }
  }
  console.log("PASS: Recorded sample counts and ranges (offline consistency only)");
}

function checkPreloadSecurityBoundary() {
  console.log("\n==> [sybyr:verify] Preload least-privilege boundary (Attack A1)");
  const preloadSrc = fs.readFileSync(path.join(ROOT, "public", "preload.js"), "utf8");
  const forbiddenInPreload = ["mixnet_post", "mixnet_fetch_bytes", "set_zns_custom_host"];
  for (const sym of forbiddenInPreload) {
    if (preloadSrc.includes(sym)) {
      throw new Error(`SECURITY VIOLATION: ${sym} must NEVER be exposed in public/preload.js`);
    }
  }
  console.log("PASS: Main-only Nym native methods are absent from public/preload.js");
}

const UPSTREAM_LAVAMOAT_SHA256 = "22375b217d3d4e729dfb37e1d76747217af65c79fd4a643ac09d1d978083c631";

function checkNoRendererExternalFetch() {
  console.log("\n==> [sybyr:verify] Zero renderer external fetch() in all Sybyr modules");
  const candidateFiles = [
    "src/utils/zns.ts",
    "src/utils/znsReverse.ts",
    "src/utils/spoofShield.ts",
    "src/components/common/ContactPicker.tsx",
    "src/components/dashboard/components/QuickPanels.tsx",
    "src/components/dashboard/components/RecentTransfers.tsx",
    "src/components/send/useSendFlow.ts",
    "src/components/send/recipientVerdict.ts",
    "src/components/send/components/NameResult.tsx",
    "src/components/send/components/ZnsProfileCard.tsx",
    "src/components/send/components/SendConfirmModal.tsx",
    "src/components/send/components/ToAddrBox.tsx",
    "src/components/send/components/getSendManyJSON.ts",
    "src/components/send/recheckZnsContacts.ts",
    "src/components/addressBook/Addressbook.tsx",
    "src/components/addressBook/AddressbookImpl.ts",
    "src/components/addressBook/components/ContactRow.tsx",
    "src/components/addressBook/refreshZnsContacts.ts",
    "src/components/history/History.tsx",
    "src/components/history/components/TransferDrawer.tsx",
    "src/components/messages/Messages.tsx",
    "src/components/messages/components/MessageCard.tsx",
    "src/components/receive/Receive.tsx",
    "src/components/receive/components/VerifyAddressModal.tsx",
    "src/components/sideBar/components/MixnetDoctor.tsx",
    "src/components/sideBar/components/MixnetModal.tsx",
    "src/components/walletBar/ClaimZnsModal.tsx",
    "src/components/walletBar/WalletSwitcher.tsx",
  ];
  for (const rel of candidateFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`VERIFY CONFIG ERROR: expected renderer module missing: ${rel}`);
    }
    const src = fs.readFileSync(full, "utf8");
    if (/\bfetch\s*\(/.test(src)) {
      throw new Error(`SECURITY VIOLATION: direct fetch() call found in renderer file ${rel}`);
    }
  }
  console.log(`PASS: No direct fetch() calls in ${candidateFiles.length} Sybyr renderer modules`);
}

function checkLavaMoatPolicyHash() {
  console.log("\n==> [sybyr:verify] Verify exact upstream LavaMoat policy SHA-256 (0-diff vs 70630d68)");
  const policyPath = path.join(ROOT, "lavamoat", "webpack", "policy.json");
  const normalized = fs.readFileSync(policyPath, "utf8").replace(/\r\n/g, "\n");
  const actual = crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
  if (actual !== UPSTREAM_LAVAMOAT_SHA256) {
    throw new Error(`LavaMoat policy drift detected: ${actual} !== ${UPSTREAM_LAVAMOAT_SHA256}`);
  }
  console.log(`PASS: lavamoat/webpack/policy.json matches upstream 70630d68 (${actual.slice(0, 16)}...)`);
}

(async () => {
  try {
    await checkVectors();
    checkRecordedSamples();
    fs.accessSync(path.join(ROOT, "src/utils/sybyrVectors.test.ts"));
    checkPreloadSecurityBoundary();
    checkNoRendererExternalFetch();
    checkLavaMoatPolicyHash();

    if (fs.existsSync(path.join(ROOT, ".git"))) {
      runStep("Verify zero uncommitted LavaMoat policy drift", "git", [
        "diff",
        "--exit-code",
        "HEAD",
        "--",
        "lavamoat/webpack/policy.json",
      ]);
    }

    const publicJsFiles = fs
      .readdirSync(path.join(ROOT, "public"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => path.join("public", f));
    runStep("Lint Electron main process scripts", process.execPath, [
      path.join(ROOT, "node_modules", "eslint", "bin", "eslint.js"),
      "--no-eslintrc",
      "--no-ignore",
      "-c",
      "config/eslint-main.json",
      ...publicJsFiles,
    ]);

    const mainTestPath = path.join(ROOT, "public", "znsIdentity.test.js");
    if (!fs.existsSync(mainTestPath)) {
      throw new Error("Required main-process security suite missing: public/znsIdentity.test.js");
    }
    runStep("Electron main ZNS identity security tests (A1, A2, A4, A5)", process.execPath, [
      "public/znsIdentity.test.js",
    ]);

    const swapSecrets = path.join(ROOT, "src", "swap", "swapKitSecrets.ts");
    const swapSecretsTemplate = path.join(ROOT, "src", "swap", "swapKitSecrets.copy.ts");
    if (!fs.existsSync(swapSecrets) && fs.existsSync(swapSecretsTemplate)) {
      fs.copyFileSync(swapSecretsTemplate, swapSecrets);
      console.log("\n==> [sybyr:verify] Initialized gitignored src/swap/swapKitSecrets.ts from swapKitSecrets.copy.ts");
    }

    runStep(
      "Jest unit & design-token tests",
      process.execPath,
      [
        "scripts/test.js",
        "tokens|I18nProvider|sybyrVectors|spoofShield|zns|NameResult|ZnsProfile|SendConfirm|ToAddrBox|Addressbook|recheckZns|refreshZns|getSendManyJSON|DashboardExtras|znsReverse|History|TransferDrawer|Messages|Receive|VerifyAddress|MixnetDoctor|ClaimZns",
        "--watchAll=false",
        "--testTimeout=15000",
        "--maxWorkers=2",
        "--silent",
      ],
      { CI: "true" },
    );

    const live = process.argv.includes("--live");
    if (live || process.argv.includes("--e2e")) {
      runStep(live ? "Live Nym and SES checks" : "Offline native checks", process.execPath, [
        "scripts/sybyr-e2e.js",
        ...(live ? ["--live"] : []),
      ]);
    } else {
      console.log("Native and live E2E excluded. Use --e2e for native checks or --live for both.");
    }
    console.log("\nALL SYBYR VERIFICATION GATES PASSED.");
  } catch (err) {
    console.error(`\nSYBYR VERIFY FAILED: ${err.message}`);
    process.exit(1);
  }
})();
