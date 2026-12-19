#!/usr/bin/env node
"use strict";

/**
 * Единый проверочный шлюз Zingo Sybyr (`yarn sybyr:verify`).
 * Проверяет целостность векторов, границы безопасности preload/LavaMoat,
 * тесты Electron main, Jest-тесты (включая tokens.test.ts) и опционально SES E2E.
 */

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
    console.error(`FAIL: ${label} (exit ${res.status})`);
    process.exit(res.status || 1);
  }
}

function checkVectors() {
  console.log("\n==> [sybyr:verify] Deterministic vectors, SHA256SUMS & math conformance");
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

  // Проверяем математическую согласованность ценовой таблицы zns-mint (+2% буфер)
  const table = parsed.zns_claim_pricing.annual_usd_by_length;
  const mult = parsed.zns_claim_pricing.forever_multiplier;
  const bps = parsed.zns_claim_pricing.volatility_buffer_bps;
  for (const c of parsed.zns_claim_pricing.cases) {
    if (!c.expected_valid) continue;
    const annual = table[Math.min(c.name.length, table.length) - 1];
    const usd = c.term === "forever" ? annual * mult : annual * parseInt(c.term, 10);
    if (usd !== c.expected_usd) {
      throw new Error(`Vector ${c.id}: USD ${usd} !== ${c.expected_usd}`);
    }
    const zats = Math.ceil((usd / c.zec_usd) * 1e8 * (1 + bps / 10000));
    if (Math.abs(zats - c.expected_min_zats_with_buffer) > 2) {
      throw new Error(`Vector ${c.id}: zats ${zats} !== ${c.expected_min_zats_with_buffer}`);
    }
  }

  // Проверяем консистентность фильтра внешних sent UA
  const ownSet = new Set(parsed.reverse_lookup_filter.own_addresses);
  const eligible = [...new Set(
    parsed.reverse_lookup_filter.transfers
      .filter((t) => t.kind === "sent" && /^(u1|utest1)/.test(t.address) && !ownSet.has(t.address))
      .map((t) => t.address),
  )];
  if (JSON.stringify(eligible) !== JSON.stringify(parsed.reverse_lookup_filter.expected_eligible_uas)) {
    throw new Error("Reverse lookup vector mismatch");
  }

  console.log(`PASS: vectors/sybyr-vectors.json verified & mathematically consistent (${actual.slice(0, 16)}...)`);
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

function checkNoRendererExternalFetch() {
  console.log("\n==> [sybyr:verify] Zero renderer external fetch() in ZNS modules");
  const candidateFiles = [
    "src/utils/zns.ts",
    "src/utils/znsReverse.ts",
    "src/components/send/components/ZnsProfileCard.tsx",
    "src/components/walletBar/ClaimZnsModal.tsx",
  ];
  for (const rel of candidateFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, "utf8");
    if (/\bfetch\s*\(/.test(src)) {
      throw new Error(`SECURITY VIOLATION: direct fetch() call found in renderer file ${rel}`);
    }
  }
  console.log("PASS: No direct fetch() calls in Sybyr renderer modules");
}

try {
  checkVectors();
  checkPreloadSecurityBoundary();
  checkNoRendererExternalFetch();

  runStep("Verify zero LavaMoat policy drift", "git", [
    "diff",
    "--exit-code",
    "--",
    "lavamoat/webpack/policy.json",
  ]);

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
  if (fs.existsSync(mainTestPath)) {
    runStep("Electron main ZNS identity security tests (A1, A2, A4, A5)", "node", [
      "public/znsIdentity.test.js",
    ]);
  } else {
    console.log("\n==> [sybyr:verify] Skipping public/znsIdentity.test.js (Track 1 pending Gate 1)");
  }

  runStep(
    "Jest unit & design-token tests",
    "node",
    [
      "scripts/test.js",
      "tokens|zns|NameResult|ZnsProfile|SendConfirm|Addressbook|recheckZns|refreshZns|getSendManyJSON|DashboardExtras|znsReverse|History|TransferDrawer|Messages|Receive|VerifyAddress|MixnetDoctor|ClaimZns",
      "--watchAll=false",
    ],
    { CI: "true" },
  );

  const e2ePath = path.join(ROOT, "scripts", "sybyr-e2e.js");
  if (fs.existsSync(e2ePath) && process.argv.includes("--e2e")) {
    runStep("SES lockdown forbiddenFetch live E2E proof", "node", ["scripts/sybyr-e2e.js"]);
  }

  console.log("\nALL SYBYR VERIFICATION GATES PASSED.");
} catch (err) {
  console.error(`\nSYBYR VERIFY FAILED: ${err.message}`);
  process.exit(1);
}
