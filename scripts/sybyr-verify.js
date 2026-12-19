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
  const { createZnsIdentity, sniffImageMime } = require(path.join(ROOT, "public", "znsIdentity.js"));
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

(async () => {
  try {
    await checkVectors();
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
        "tokens|sybyrVectors|zns|NameResult|ZnsProfile|SendConfirm|Addressbook|recheckZns|refreshZns|getSendManyJSON|DashboardExtras|znsReverse|History|TransferDrawer|Messages|Receive|VerifyAddress|MixnetDoctor|ClaimZns",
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
})();
