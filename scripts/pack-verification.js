#!/usr/bin/env node
"use strict";

/**
 * Zingo Sybyr — Release Verification Bundle Packager (`scripts/pack-verification.js`).
 *
 * Запускает `scripts/sybyr-verify.js`, сохраняет полный лог проверки, собирает
 * `FINDINGS.md`, `docs/THREAT_MODEL.md`, `docs/MEASUREMENTS.md`, `docs/SYBYR_CONTRACTS.md`,
 * `vectors/sybyr-vectors.json`, `vectors/SHA256SUMS` и метаданные коммита,
 * затем упаковывает всё в `dist-verify/sybyr-verification-build-weekend-2026.zip`
 * и выводит его SHA-256 для прикрепления к GitHub Release `build-weekend-2026`.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist-verify");
const ZIP_PATH = path.join(OUT_DIR, "sybyr-verification-build-weekend-2026.zip");

function runCapture(cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    shell: false,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, CI: "true" },
  });
  if (res.error) throw res.error;
  return res;
}

function cleanHead() {
  const status = runCapture("git", ["status", "--porcelain", "--untracked-files=no"]);
  const head = runCapture("git", ["rev-parse", "HEAD"]);
  if (status.status !== 0 || status.stdout.trim() || head.status !== 0) {
    throw new Error("Packaging requires a clean tracked tree and a readable HEAD");
  }
  return head.stdout.trim();
}

const commit = cleanHead();
fs.mkdirSync(OUT_DIR, { recursive: true });
const STAGE_DIR = fs.mkdtempSync(path.join(OUT_DIR, "bundle-"));
fs.rmSync(ZIP_PATH, { force: true });
fs.rmSync(`${ZIP_PATH}.sha256`, { force: true });

console.log("[pack-verification] Running scripts/sybyr-verify.js...");
const verifyRes = runCapture(process.execPath, [path.join(ROOT, "scripts", "sybyr-verify.js")]);
// Scrub local machine workspace path (case-insensitively on Windows) so release logs leak no host username/paths.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rootRe = new RegExp(`${escRe(ROOT)}|${escRe(ROOT.replace(/\\/g, "/"))}`, "gi");
const scrubRoot = (text) => text.replace(rootRe, "<repo>");
const verifyLog = scrubRoot((verifyRes.stdout || "") + "\n" + (verifyRes.stderr || ""));
fs.writeFileSync(path.join(STAGE_DIR, "sybyr-verify.log"), verifyLog, "utf8");
if (verifyRes.status !== 0) {
  console.error(`[pack-verification] Verification failed. See ${STAGE_DIR}/sybyr-verify.log`);
  process.exit(verifyRes.status || 1);
}


const branchRes = runCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
if (branchRes.status !== 0) throw new Error(branchRes.stderr);
const commitMeta = [
  `commit: ${commit}`,
  `branch: ${(branchRes.stdout || "").trim()}`,
  `generated_utc: ${new Date().toISOString()}`,
  `node_version: ${process.version}`,
  `platform: ${process.platform}-${process.arch}`,
].join("\n") + "\n";
fs.writeFileSync(path.join(STAGE_DIR, "COMMIT.txt"), commitMeta, "utf8");

const filesToInclude = [
  "LICENSE",
  "README.md",
  "FINDINGS.md",
  "docs/THREAT_MODEL.md",
  "docs/MEASUREMENTS.md",
  "docs/measurements-raw.json",
  "docs/SYBYR_CONTRACTS.md",
  "docs/UPSTREAM_PR_PLAN.md",
  "docs/ZCASHNAME_SDK_ADVISORY.md",
  "docs/assets/sybyr-hero.svg",
  "docs/assets/sybyr-architecture.svg",
  "docs/assets/sybyr-mainnet-profile-nym.png",
  "docs/assets/sybyr-testnet-replyto-confirm.png",
  "docs/assets/sybyr-spoof-shield.png",
  "vectors/sybyr-vectors.json",
  "vectors/SHA256SUMS",
  "public/znsIdentity.test.js",
  "src/utils/sybyrVectors.test.ts",
  ".github/workflows/sybyr-ci.yml",
];

for (const rel of filesToInclude) {
  const src = path.join(ROOT, rel);
  const dest = path.join(STAGE_DIR, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

console.log("[pack-verification] Creating zip archive...");
if (cleanHead() !== commit) throw new Error("HEAD changed while packaging");
let zipRes;
if (process.platform === "win32") {
  // Use forward-slash ZIP entry names (PKWARE APPNOTE §4.4.17.1) so Linux/macOS extractors unpack cleanly.
  const psZipScript = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "Add-Type -AssemblyName System.IO.Compression",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "$root = (Resolve-Path $env:SYBYR_STAGE_DIR).Path.TrimEnd('\\','/')",
    "$zip = [System.IO.Compression.ZipFile]::Open($env:SYBYR_ZIP_PATH, [System.IO.Compression.ZipArchiveMode]::Create)",
    "try {",
    "  Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {",
    "    $rel = $_.FullName.Substring($root.Length + 1).Replace('\\', '/')",
    "    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel)",
    "  }",
    "} finally { if ($zip) { $zip.Dispose() } }",
  ].join("\n");
  zipRes = spawnSync("powershell", ["-NoProfile", "-Command", psZipScript], {
    cwd: ROOT,
    stdio: "inherit",
    shell: false,
    env: { ...process.env, SYBYR_STAGE_DIR: STAGE_DIR, SYBYR_ZIP_PATH: ZIP_PATH },
  });
} else {
  zipRes = spawnSync("zip", ["-r", ZIP_PATH, "."], { cwd: STAGE_DIR, stdio: "inherit", shell: false });
}

if (zipRes.status !== 0 || !fs.existsSync(ZIP_PATH)) {
  console.error("[pack-verification] Failed to create zip archive.");
  process.exit(1);
}

fs.rmSync(STAGE_DIR, { recursive: true, force: true });
const zipHash = crypto.createHash("sha256").update(fs.readFileSync(ZIP_PATH)).digest("hex");
fs.writeFileSync(`${ZIP_PATH}.sha256`, `${zipHash}  ${path.basename(ZIP_PATH)}\n`, "utf8");
console.log(`[pack-verification] Created ${ZIP_PATH}`);
console.log(`[pack-verification] SHA-256: ${zipHash}`);
