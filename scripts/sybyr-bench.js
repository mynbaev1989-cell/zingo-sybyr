#!/usr/bin/env node
"use strict";

// --baseline makes direct HTTPS requests. --nym uses the native client.
// Keep new runs separate from the reviewed evidence in docs/.

const fs = require("fs");
const path = require("path");
const https = require("https");
const { performance } = require("perf_hooks");

const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist-verify");
const OUT_MD = path.join(OUT_DIR, "baseline.md");
const RUNS = 5;

function httpsRequest(urlStr, method, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = body ? Buffer.from(body, "utf8") : null;
    const t0 = performance.now();
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        timeout: 12000,
        headers: payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": payload.length,
              "User-Agent": "zingo-sybyr-bench/1.0",
            }
          : { "User-Agent": "zingo-sybyr-bench/1.0" },
      },
      (res) => {
        const chunks = [];
        res.on("error", reject);
        res.on("error", reject);
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rttMs = Math.round(performance.now() - t0);
          resolve({
            status: res.statusCode,
            rttMs,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  return {
    min: sorted[0],
    median,
    p95,
    max: sorted[sorted.length - 1],
    runs: values,
  };
}

async function benchEndpoint(label, url, method, body) {
  const rtts = [];
  let lastStatus = 0;
  let sample = null;
  let failures = 0;

  for (let i = 0; i < RUNS; i += 1) {
    try {
      const res = await httpsRequest(url, method, body);
      lastStatus = res.status;
      if (res.status !== 200) throw new Error("HTTP failure");
      const data = JSON.parse(res.body);
      const valid = method === "GET"
        ? data?.username === "zechariah" && Boolean(data.address || data.zcash_address)
        : !data?.error && (JSON.parse(body).method === "status"
          ? Number.isInteger(data?.result?.synced_height)
          : Boolean(data?.result?.address));
      if (!valid) throw new Error("Unexpected endpoint response");
      rtts.push(res.rttMs);
      sample ??= data;
    } catch {
      failures += 1;
    }
  }

  return {
    label,
    url,
    method,
    okRuns: rtts.length,
    failures,
    lastStatus,
    metrics: rtts.length ? stats(rtts) : null,
    sample,
  };
}

function fmtRow(r, notes) {
  if (!r.metrics) {
    return `| ${r.label} | \`${r.method}\` | 0/${RUNS} | — | — | — | ${notes} |`;
  }
  return `| ${r.label} | \`${r.method}\` | ${r.okRuns}/${RUNS} | ${r.metrics.min} ms | **${r.metrics.median} ms** | ${r.metrics.max} ms | ${notes} |`;
}

async function runBaseline() {
  console.log(`[sybyr-bench] Running N=${RUNS} live endpoint baseline measurements...`);
  const rpcStatus = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "status", params: {} });
  const rpcResolveMain = JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "resolve",
    params: { query: "zechariah", with_proof: true },
  });
  const rpcResolveTest = JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "resolve",
    params: { query: "almatymeetup", with_proof: true },
  });

  const results = [];
  results.push(await benchEndpoint("Mainnet ZNS (`main.zcashnames.com` · `status`)", "https://main.zcashnames.com/", "POST", rpcStatus));
  results.push(await benchEndpoint("Mainnet ZNS Failover (`light.zcash.me/zns-mainnet` · `status`)", "https://light.zcash.me/zns-mainnet", "POST", rpcStatus));
  results.push(await benchEndpoint("Mainnet ZNS Resolve (`zechariah`, `with_proof: true`)", "https://main.zcashnames.com/", "POST", rpcResolveMain));
  results.push(await benchEndpoint("Testnet ZNS (`light.zcash.me/zns-testnet` · `status`)", "https://light.zcash.me/zns-testnet", "POST", rpcStatus));
  results.push(await benchEndpoint("Testnet ZNS Resolve (`almatymeetup`, `with_proof: true`)", "https://light.zcash.me/zns-testnet", "POST", rpcResolveTest));
  results.push(await benchEndpoint("Zcash.me Profile API (`zechariah`, Mainnet)", "https://zcash.me/api/lookup/zechariah", "GET", null));

  const nowIso = new Date().toISOString();
  const mainStatus = results[0].sample?.result || {};
  const testStatus = results[3].sample?.result || {};
  const testResolve = results[4].sample?.result || {};
  const zcashMe = results[5].sample || {};

  const rows = [
    fmtRow(results[0], `synced=${mainStatus.synced ?? "?"} · height=${mainStatus.synced_height ?? "?"}`),
    fmtRow(results[1], `failover height=${results[1].sample?.result?.synced_height ?? "?"}`),
    fmtRow(results[2], `proof present=${Boolean(results[2].sample?.result?.proof)}`),
    fmtRow(results[3], `height=${testStatus.synced_height ?? "?"} · treasury=${testStatus.treasury_address ? "present" : "missing"}`),
    fmtRow(results[4], `resolved=${Boolean(testResolve?.address || (Array.isArray(testResolve) && testResolve.length > 0))}`),
    fmtRow(results[5], `verified=${Boolean(zcashMe.address_verified)} · avatarHost=${zcashMe.profile_image_url ? new URL(zcashMe.profile_image_url, "https://zcash.me").hostname : "none"}`),
  ];

  const md = `# Direct HTTPS reference
Generated ${nowIso}. Notes describe the first valid response per endpoint.
No wallet or Nym checks run in this mode.

| Endpoint | Method | Success | Min | Median | Max | Sample |
|---|---|---|---|---|---|---|
${rows.join("\n")}
`;
  fs.writeFileSync(OUT_MD, md, "utf8");
  console.log(OUT_MD);
  if (results.some((r) => !r.okRuns)) throw new Error("Endpoint without valid samples");
}

async function runNymBench() {
  const os = require("os");
  const nativePath = path.join(ROOT, "src", "native.node");
  if (!fs.existsSync(nativePath)) {
    throw new Error("Compiled src/native.node not found — run yarn neon first.");
  }
  const native = require(nativePath);
  const { createZnsIdentity } = require(path.join(ROOT, "public", "znsIdentity.js"));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zingo-sybyr-bench-"));
  const nymDir = path.join(tmpDir, "nym");
  fs.mkdirSync(nymDir, { recursive: true });

  let clearnetCalls = 0;
  console.log(`[sybyr-bench --nym] Booting isolated ephemeral Nym 4.0 client for N=${RUNS} uncached measurements...`);
  try {
    native.set_wallet_base_dir(tmpDir);
    native.set_nym_cache_dir(nymDir);
    await native.set_mixnet(true);
    native.init_new("https://testnet.zec.rocks:443", "test", "Medium", 3, "sybyr-bench.dat");

    const tBoot = performance.now();
    let ready = false;
    while (performance.now() - tBoot < 90000) {
      const st = JSON.parse(await native.network_status());
      if (st?.nym?.state === "ready") {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!ready) throw new Error("Nym 4.0 did not reach ready state within 90 s");
    const bootMs = Math.round(performance.now() - tBoot);
    console.log(`[sybyr-bench --nym] Nym 4.0 ready in ${bootMs} ms`);

    async function measureFresh(label, fn) {
      const rtts = [];
      let extra = "";
      for (let i = 0; i < RUNS; i += 1) {
        try {
          const out = await fn(i);
          if (out && typeof out.rttMs === "number") {
            rtts.push(out.rttMs);
            if (!extra && out.note) extra = out.note;
          }
        } catch (err) {
          console.warn(`[sybyr-bench --nym] ${label} run ${i + 1} failed: ${err.message}`);
        }
      }
      return {
        label,
        okRuns: rtts.length,
        metrics: rtts.length ? stats(rtts) : null,
        extra,
      };
    }

    const mkZns = () =>
      createZnsIdentity({
        getNative: () => native,
        clearnetFetch: () => {
          clearnetCalls += 1;
          throw new Error("FORBIDDEN_CLEARNET_FETCH");
        },
      });

    const mMainResolve = await measureFresh("Mainnet ZNS Resolve (`zechariah`, uncached)", async () => {
      const r = await mkZns().resolve("zechariah", "main");
      if (!r.ok || r.route !== "nym") throw new Error(r.reason || "unexpected route");
      return { rttMs: r.rttMs, note: `endpoint=${r.endpoint}` };
    });

    const mTestResolve = await measureFresh("Testnet ZNS Resolve (`almatymeetup`, uncached)", async () => {
      const r = await mkZns().resolve("almatymeetup", "test");
      if (!r.ok || r.route !== "nym") throw new Error(r.reason || "unexpected route");
      return { rttMs: r.rttMs, note: `route=${r.route}` };
    });

    const mDoctor = await measureFresh("Testnet ZNS Doctor Probe (`status`, uncached)", async () => {
      const r = await mkZns().doctorProbe("test");
      if (!r.ok) throw new Error(r.error || "probe-failed");
      return { rttMs: r.rttMs, note: `height=${r.syncedHeight}` };
    });

    const znsShared = mkZns();
    const firstMain = await znsShared.resolve("zechariah", "main");
    if (!firstMain.ok || firstMain.route !== "nym") throw new Error("Cache warmup failed");
    const mProfile = await measureFresh("Zcash.me Profile + Avatar OVER NYM (`zechariah`)", async () => {
      const start = performance.now();
      const r = await mkZns().profile("zechariah", "main", { znsAddress: firstMain.address });
      if (!r.ok || r.route !== "nym") throw new Error(r.reason || "unexpected route");
      if (!r.profile.avatarDataUri || r.verdict !== "verified-match") throw new Error("Missing avatar or match");
      return {
        rttMs: Math.round(performance.now() - start),
        note: `verdict=${r.verdict} · avatar=${r.profile.avatarDataUri ? "PNG/JPEG/WebP over Nym" : "none"}`,
      };
    });

    const cacheSamples = [];
    let cacheOk = 0;
    let lastCacheRoute = "";
    for (let i = 0; i < RUNS; i += 1) {
      const t0 = performance.now();
      const hit = await znsShared.resolve("zechariah", "main");
      const elapsed = Number((performance.now() - t0).toFixed(3));
      if (hit.ok && hit.route === "cache" && hit.address === firstMain.address) {
        cacheOk += 1;
        lastCacheRoute = hit.route;
        cacheSamples.push(elapsed);
      }
    }
    const rawOutPath = path.join(OUT_DIR, "measurements-raw.json");
    const rawReport = {
      generatedAt: new Date().toISOString(),
      runs: RUNS,
      nymBootMs: bootMs,
      clearnetCallsObserved: clearnetCalls,
      operations: {
        mainnetResolve: mMainResolve,
        testnetResolve: mTestResolve,
        testnetDoctorProbe: mDoctor,
        mainnetProfileAndAvatar: mProfile,
        ramCacheHit: {
          okRuns: cacheOk,
          samplesMs: cacheSamples,
          route: lastCacheRoute,
        },
      },
    };
    fs.writeFileSync(rawOutPath, JSON.stringify(rawReport, null, 2) + "\n", "utf8");
    console.log(`${rawOutPath} (injected clearnetFetch calls: ${clearnetCalls}, cache hits: ${cacheOk}/${RUNS})`);
    if (clearnetCalls || cacheOk !== RUNS || Object.values(rawReport.operations).some((op) => !op.okRuns)) {
      throw new Error("Unexpected fetch attempt, missing cache hit or no valid samples");
    }
  } finally {
    try {
      native.deinitialize();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--baseline", "--nym"].includes(mode)) {
    throw new Error("Choose --nym or --baseline (direct HTTPS)");
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (mode === "--nym") {
    await runNymBench();
    process.exit(0);
  }
  await runBaseline();
}

main().catch((err) => {
  console.error("[sybyr-bench] FAIL:", err);
  process.exit(1);
});
