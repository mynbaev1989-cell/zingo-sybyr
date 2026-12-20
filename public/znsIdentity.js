"use strict";

// ZNS identity layer for the main process (docs/SYBYR_CONTRACTS.md §3).
//
// Every ZNS and zcash.me request goes through the native Nym bridge
// (`mixnet_post` / `mixnet_fetch_bytes`), which takes a fresh exit per call and
// refuses with SenderExposed when the mixnet is off. Clearnet is used only when
// the caller passes `allowClearnet: true` explicitly, and the result then says
// `route: "clearnet"` so the UI can show it. The renderer never reaches these
// native methods: it gets only the seven `zns:*` channels below.
//
// Everything that touches the outside world is injected, so the file runs under
// plain `node` in public/znsIdentity.test.js without Electron or native.node.

const crypto = require("crypto");

const CHANNELS = [
  "zns:resolve",
  "zns:reverse",
  "zns:profile",
  "zns:claimInfo",
  "zns:doctorProbe",
  "zns:getResolverConfig",
  "zns:setResolverUrl",
];

const ENDPOINTS = {
  // Mainnet failover: same JSON-RPC schema on both.
  main: ["https://main.zcashnames.com", "https://light.zcash.me/zns-mainnet"],
  test: ["https://light.zcash.me/zns-testnet"],
};

// Contract: ^[a-z0-9]{1,63}$ (zns-mint). zcashname-sdk 0.12 and the old
// electron.js handler used {1,62}; the contract wins.
const NAME_RE = /^[a-z0-9]{1,63}$/;
const UA_RE = { main: /^u1[02-9ac-hj-np-z]{10,1024}$/, test: /^utest1[02-9ac-hj-np-z]{10,1024}$/ };
const TERM_RE = /^(?:[1-5]y|forever)$/;

const REQUEST_TIMEOUT_MS = 15000;
const HEDGED_RETRY_MS = 4000;
const RESOLVE_TTL_MS = 5 * 60 * 1000;
const REVERSE_TTL_MS = 10 * 60 * 1000;
const RESOLVE_CACHE_MAX = 500;
const REVERSE_CACHE_MAX = 500;
const REVERSE_MAX = 20;
const JITTER_MIN_MS = 150;
const JITTER_MAX_MS = 450;
const PROFILE_MAX_BYTES = 64 * 1024;
const AVATAR_MAX_BYTES = 256 * 1024;
const CLEARNET_MAX_BYTES = 1024 * 1024;
const MEMO_MAX_BYTES = 512;
const QUERY_LOG_MAX = 50;

// zns-mint pricing.rs: annual USD by name length 1..9, then 10+.
const ANNUAL_USD = [12480, 2720, 920, 472, 188, 112, 48, 32, 24, 18];
const FOREVER_MULTIPLIER = 4;
const BUFFER_PERCENT = 102;

const STORE_KEY = "zns.customResolver";

class ZnsError extends Error {
  constructor(reason, detail, route = null) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.reason = reason;
    this.route = route;
  }
}

// Rust SenderExposed (mixnet off), Offline (wallet not online) and "no wallet
// open" all mean: no Nym route. Narrow match ensures allowlist errors mentioning
// "mixnet_post" are never misclassified as mixnet-unavailable.
function isMixnetUnavailable(error) {
  return /SenderExposed|Offline: no network access|LightclientNotInitialized|not initiali[sz]ed|mixnet(?: is)? (?:off|unavailable|not ready|stopped|died)|nym client (?:stopped|not up)|no network requester behind a gateway|no mixnet/i.test(
    String(error && error.message),
  );
}

function isUnavailableError(error) {
  return (error instanceof ZnsError && error.reason === "mixnet-unavailable") || isMixnetUnavailable(error);
}

function chainOf(chain) {
  return chain === "main" || chain === "test" ? chain : null;
}

function wantsClearnet(opts) {
  return Boolean(opts) && opts.allowClearnet === true;
}

// Host checks shared by the custom resolver URL and avatar URLs. Rust repeats
// them (it is the real boundary); this copy mirrors Rust's LDH + TLD checks so
// bad URLs (trailing dots, .local/.internal/.arpa, hex TLDs) never leave JS.
function isPublicDnsHost(hostname) {
  if (!hostname || hostname.length > 253 || hostname.endsWith(".") || hostname.startsWith(".") || hostname.startsWith("[")) {
    return false;
  }
  if (/^[0-9.]+$/.test(hostname)) return false;
  const labels = hostname.toLowerCase().split(".");
  if (labels.length < 2) return false;
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l))) return false;
  const tld = labels[labels.length - 1];
  if (tld === "localhost" || tld === "local" || tld === "internal" || tld === "arpa") return false;
  return tld.length >= 2 && (/^[a-z]+$/.test(tld) || tld.startsWith("xn--"));
}

function parseStrictHttps(raw) {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // URL drops ":443" for https, so any remaining port is not 443.
  if (url.href.length > 2048) return null;
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!isPublicDnsHost(url.hostname)) return null;
  return url;
}

function validateResolverUrl(raw) {
  const url = parseStrictHttps(raw);
  if (!url || url.search || url.hash) return null;
  return url;
}

function isAvatarHost(hostname) {
  if (!isPublicDnsHost(hostname)) return false;
  const lower = hostname.toLowerCase();
  return lower === "zcash.me" || lower.endsWith(".zcash.me") || lower.endsWith(".supabase.co");
}

// PNG / JPEG / WebP only, by content rather than by the server's Content-Type:
// SVG and HTML can carry script, GIF is not in the contract.
function sniffImageMime(bytes) {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function claimUsd(name, term) {
  const annual = ANNUAL_USD[Math.min(name.length, ANNUAL_USD.length) - 1];
  return term === "forever" ? annual * FOREVER_MULTIPLIER : annual * Number(term.slice(0, -1));
}

// Integer BigInt math in cents so the +2% buffer never overflows or returns Infinity.
function claimZats(usd, zecUsd) {
  if (!(typeof zecUsd === "number" && Number.isFinite(zecUsd) && zecUsd > 0)) return null;
  const cents = Math.round(zecUsd * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  const num = BigInt(usd) * 100000000n * BigInt(BUFFER_PERCENT);
  const den = BigInt(cents);
  const zats = (num + den - 1n) / den;
  return zats <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(zats) : null;
}

function safeRttMs(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function hostOf(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function summarizeTarget(target) {
  if (typeof target !== "string") return "";
  if (target.length <= 24) return target;
  return `${target.slice(0, 10)}…${target.slice(-8)}`;
}

function fisherYates(items, randomInt) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function str(value) {
  return typeof value === "string" ? value : null;
}

// Contract: unix seconds string or "none". Negative, float, Infinity (JSON 1e999)
// or megabyte strings from a hostile resolver are dropped, not passed to the UI.
function expiresAtOf(reg) {
  const v = reg.expires_at;
  if (v === null || v === "none") return "none";
  const s = typeof v === "number" ? String(v) : v;
  return typeof s === "string" && /^\d{1,12}$/.test(s) ? s : undefined;
}

const HEX64_RE = /^[0-9a-f]{64}$/i;
const VK_RE = {
  main: /^u(?:view|ivk)1[a-z0-9]{1,1024}$/,
  test: /^u(?:view|ivk)test1[a-z0-9]{1,1024}$/,
};

// Optional registration metadata: copied only when well-formed.
function copyRegMeta(target, reg) {
  if (typeof reg.txid === "string" && HEX64_RE.test(reg.txid)) target.txid = reg.txid;
  if (Number.isSafeInteger(reg.height) && reg.height >= 0) target.height = reg.height;
  const expiresAt = expiresAtOf(reg);
  if (expiresAt) target.expiresAt = expiresAt;
  return target;
}

// Offline Merkle check from zcashname-sdk; no network. Absent proof is normal
// (light.zcash.me omits it today), so it is never an error.
function defaultVerifyProof(chain, reg, expectedName) {
  if (!reg || typeof reg !== "object" || !reg.proof || typeof reg.proof !== "object") return false;
  if (typeof reg.name !== "string" || (expectedName && reg.name !== expectedName)) return false;
  if (typeof reg.address !== "string" || typeof reg.last_action !== "string") return false;
  if (!Number.isSafeInteger(reg.nonce) || reg.nonce < 0) return false;
  const { index, path, root } = reg.proof;
  if (!Number.isSafeInteger(index) || index < 0) return false;
  if (typeof root !== "string" || !HEX64_RE.test(root)) return false;
  if (!Array.isArray(path) || path.length > 64 || !path.every((h) => typeof h === "string" && HEX64_RE.test(h))) {
    return false;
  }
  // Guard against zcashname-sdk@0.12.0 ignoring high bits when index >= 2^path.length.
  if (BigInt(index) >> BigInt(path.length) !== 0n) return false;
  const { ZNS } = require("zcashname-sdk");
  return new ZNS({ network: chain === "main" ? "mainnet" : "testnet" }).verifyProof({
    name: reg.name,
    address: reg.address,
    nonce: reg.nonce,
    lastAction: reg.last_action,
    proof: { index, path, root },
  });
}

function createZnsIdentity(deps) {
  const {
    getNative,
    clearnetFetch = null,
    store = null,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    randomInt = (max) => crypto.randomInt(max),
    now = () => Date.now(),
    verifyProof = defaultVerifyProof,
    hedgedRetryMs = HEDGED_RETRY_MS,
  } = deps;

  const resolveCache = new Map();
  const reverseCache = new Map();
  const viewingKeys = { main: null, test: null };
  const queryLog = [];
  let resolverEpoch = 0;
  let resolverQueue = Promise.resolve();

  // Bounded RAM-only egress audit log (never persisted to disk, never exported in reports).
  function recordQuery(chain, op, target, url, route, rttMs, outcome) {
    if (!chain) return;
    queryLog.push({
      at: now(),
      chain,
      op,
      target: summarizeTarget(target),
      host: hostOf(url),
      route: route === "clearnet" ? "clearnet" : "nym",
      rttMs: safeRttMs(rttMs),
      outcome,
    });
    if (queryLog.length > QUERY_LOG_MAX) {
      queryLog.splice(0, queryLog.length - QUERY_LOG_MAX);
    }
  }

  function cacheGet(map, key) {
    const hit = map.get(key);
    if (!hit) return null;
    if (hit.expires <= now()) {
      map.delete(key);
      return null;
    }
    return hit;
  }

  function cacheSet(map, key, entry, maxSize) {
    map.delete(key);
    if (map.size >= maxSize) {
      const ts = now();
      for (const [k, v] of map) {
        if (v.expires <= ts) map.delete(k);
      }
      while (map.size >= maxSize) {
        map.delete(map.keys().next().value);
      }
    }
    map.set(key, entry);
  }

  // Read lazily and re-validate persisted config: store tampering or disk locks must not crash or bypass URL checks.
  let custom;
  function customResolver() {
    if (custom === undefined) {
      let saved = null;
      try {
        saved = store && store.get(STORE_KEY);
      } catch {
        return null;
      }
      const savedChain = saved && chainOf(saved.chain);
      const savedUrl = saved && typeof saved.url === "string" ? validateResolverUrl(saved.url) : null;
      custom = savedChain && savedUrl ? { url: savedUrl.href.replace(/\/$/, ""), chain: savedChain } : null;
    }
    return custom;
  }

  function endpointsFor(chain) {
    const base = ENDPOINTS[chain];
    const custom = customResolver();
    return custom && custom.chain === chain ? [custom.url, ...base] : base;
  }

  async function nativeCall(method, ...args) {
    const native = getNative();
    if (!native || typeof native[method] !== "function") {
      // An addon without the Nym bridge has no private route: fail closed.
      throw new ZnsError("mixnet-unavailable", `native.${method} missing`);
    }
    return native[method](...args);
  }

  async function clearnetRequest(url, init, maxBytes) {
    if (typeof clearnetFetch !== "function") throw new ZnsError("mixnet-unavailable", "no clearnet transport");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const started = now();
    try {
      const res = await clearnetFetch(url, {
        ...init,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
      });
      let body;
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            reader.cancel().catch(() => {});
            controller.abort();
            throw new ZnsError("network", "response too large", "clearnet");
          }
          chunks.push(Buffer.from(value));
        }
        body = Buffer.concat(chunks, total);
      } else {
        body = Buffer.from(await res.arrayBuffer());
        if (body.length > maxBytes) throw new ZnsError("network", "response too large", "clearnet");
      }
      return { status: res.status, body, rttMs: safeRttMs(now() - started), route: "clearnet" };
    } catch (e) {
      if (e instanceof ZnsError) {
        if (!e.route) e.route = "clearnet";
        throw e;
      }
      throw new ZnsError("network", e && e.message, "clearnet");
    } finally {
      clearTimeout(timer);
    }
  }

  // If the mixnet is still bootstrapping, stalled, or reconnecting when a call hits a
  // deadline, classify it as mixnet-unavailable so failover does not hang 15s per endpoint.
  async function isNymNotReady(err) {
    const msg = String((err && err.message) || err || "");
    if (!/\bDeadline\b|no answer within/i.test(msg)) return false;
    const native = getNative();
    if (!native || typeof native.network_status !== "function") return false;
    try {
      const parsed = JSON.parse(await native.network_status());
      const state = parsed && parsed.nym ? parsed.nym.state : null;
      return !state || state !== "ready";
    } catch {
      return false;
    }
  }

  // Hedge a stalled Nym exit after `hedgedRetryMs` via a second fresh exit (Nym-only,
  // never clearnet). Fast errors (SenderExposed, allowlist) clear the timer immediately,
  // and attempt #2 uses the remaining request budget so dead endpoints never stretch past 15s.
  function callWithNymHedge(fn, totalTimeoutMs = REQUEST_TIMEOUT_MS) {
    if (!(typeof hedgedRetryMs === "number" && Number.isFinite(hedgedRetryMs) && hedgedRetryMs > 0)) {
      return Promise.resolve().then(() => fn(totalTimeoutMs)).then((value) => ({ value, hedged: false }));
    }
    const remainingTimeoutMs = Math.max(1000, totalTimeoutMs - hedgedRetryMs);
    return new Promise((resolve, reject) => {
      let settled = false;
      let hedgeStarted = false;
      let firstRejected = false;
      let secondRejected = false;
      let firstError = null;
      let timer = null;

      const clearTimer = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };

      const succeed = (value) => {
        clearTimer();
        if (!settled) {
          settled = true;
          resolve({ value, hedged: hedgeStarted });
        }
      };

      const fail = (err) => {
        clearTimer();
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      timer = setTimeout(() => {
        timer = null;
        if (settled) return;
        hedgeStarted = true;
        Promise.resolve()
          .then(() => fn(remainingTimeoutMs))
          .then(succeed, (secondErr) => {
            secondRejected = true;
            if (firstRejected || isUnavailableError(secondErr)) {
              fail(isUnavailableError(secondErr) ? secondErr : (firstError ?? secondErr));
            }
          });
      }, hedgedRetryMs);

      Promise.resolve()
        .then(() => fn(totalTimeoutMs))
        .then(succeed, (err) => {
          firstRejected = true;
          firstError = err;
          if (!hedgeStarted || secondRejected) {
            fail(err);
          }
        });
    });
  }

  // One JSON-RPC POST. Nym first; clearnet only on explicit opt-in.
  async function postJson(url, payload, opts) {
    const body = JSON.stringify(payload);
    let res;
    try {
      const active = customResolver();
      if (active && url === active.url) {
        await nativeCall("set_zns_custom_host", new URL(url).hostname);
        if (customResolver() !== active) throw new ZnsError("network", "resolver changed");
      }
      const started = now();
      const { value: rawStr, hedged } = await callWithNymHedge((timeoutMs) => {
        if (active && url === active.url && customResolver() !== active) {
          throw new ZnsError("network", "resolver changed");
        }
        return nativeCall("mixnet_post", url, body, "application/json", timeoutMs);
      });
      const raw = JSON.parse(rawStr);
      const rttMs = hedged ? Math.max(safeRttMs(raw.rtt_ms), safeRttMs(now() - started)) : safeRttMs(raw.rtt_ms);
      res = { status: raw.status, body: Buffer.from(String(raw.body ?? ""), "utf8"), rttMs, route: "nym" };
    } catch (e) {
      const unavailable =
        (e instanceof ZnsError && e.reason === "mixnet-unavailable") ||
        isMixnetUnavailable(e) ||
        (await isNymNotReady(e));
      if (!unavailable) throw e instanceof ZnsError ? e : new ZnsError("network", e && e.message);
      if (!wantsClearnet(opts)) throw new ZnsError("mixnet-unavailable");
      res = await clearnetRequest(
        url,
        { method: "POST", headers: { "Content-Type": "application/json" }, body },
        CLEARNET_MAX_BYTES,
      );
    }
    if (!(res.status >= 200 && res.status <= 299)) throw new ZnsError("network", `HTTP ${res.status}`, res.route);
    let json;
    try {
      json = JSON.parse(res.body.toString("utf8"));
    } catch {
      throw new ZnsError("network", "invalid JSON", res.route);
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new ZnsError("network", "invalid JSON-RPC", res.route);
    }
    if (json.jsonrpc !== "2.0" || json.id !== payload.id) throw new ZnsError("network", "invalid JSON-RPC", res.route);
    if (json.error !== undefined && json.error !== null) throw new ZnsError("network", "rpc error", res.route);
    if (!Object.prototype.hasOwnProperty.call(json, "result")) throw new ZnsError("network", "missing result", res.route);
    return { result: json.result, route: res.route, rttMs: safeRttMs(res.rttMs) };
  }

  // Mainnet failover: try each endpoint in order on a network error. A missing
  // mixnet is the same for every endpoint, so it stops the loop at once.
  async function rpc(chain, method, params, opts, builtInOnly = false) {
    let lastError = new ZnsError("network");
    let sawClearnet = false;
    const list = builtInOnly ? ENDPOINTS[chain] : endpointsFor(chain);
    for (const endpoint of list) {
      try {
        const out = await postJson(endpoint, { jsonrpc: "2.0", id: 1, method, params }, opts);
        if (sawClearnet && out.route !== "clearnet") return { ...out, route: "clearnet", endpoint };
        return { ...out, endpoint };
      } catch (e) {
        if (e && e.route === "clearnet") sawClearnet = true;
        if (e.reason === "mixnet-unavailable") {
          if (sawClearnet && !e.route) e.route = "clearnet";
          throw e;
        }
        lastError = e;
      }
    }
    if (sawClearnet && lastError && !lastError.route) lastError.route = "clearnet";
    throw lastError;
  }

  async function getBytes(url, maxBytes, opts) {
    try {
      const started = now();
      const { value: rawStr, hedged } = await callWithNymHedge((timeoutMs) =>
        nativeCall("mixnet_fetch_bytes", url, maxBytes, timeoutMs),
      );
      const raw = JSON.parse(rawStr);
      const body = Buffer.from(String(raw.body_base64 ?? ""), "base64");
      if (body.length > maxBytes) throw new ZnsError("network", "response too large");
      const rttMs = hedged ? Math.max(safeRttMs(raw.rtt_ms), safeRttMs(now() - started)) : safeRttMs(raw.rtt_ms);
      return { status: raw.status, body, rttMs, route: "nym" };
    } catch (e) {
      if (e instanceof ZnsError && e.reason !== "mixnet-unavailable") throw e;
      const unavailable = e instanceof ZnsError || isMixnetUnavailable(e) || (await isNymNotReady(e));
      if (!unavailable) throw new ZnsError("network", e && e.message);
      if (!wantsClearnet(opts)) throw new ZnsError("mixnet-unavailable");
      return clearnetRequest(url, { method: "GET" }, maxBytes);
    }
  }

  async function resolve(name, chain, opts) {
    if (typeof name !== "string" || !NAME_RE.test(name)) return { ok: false, reason: "invalid-name", route: "nym" };
    const c = chainOf(chain);
    if (!c) return { ok: false, reason: "unsupported-chain", route: "nym" };
    const builtInOnly = Boolean(opts && opts.builtInOnly === true);
    const key = `${c}:${name}`;
    const hit = opts && (opts.fresh === true || builtInOnly) ? null : cacheGet(resolveCache, key);
    if (hit) return { ...hit.value, route: "cache", rttMs: 0 };
    const epoch = resolverEpoch;
    try {
      const { result, route, rttMs, endpoint } = await rpc(
        c,
        "resolve",
        { query: name, with_proof: true },
        opts,
        builtInOnly,
      );
      if (result === null) {
        recordQuery(c, "resolve", `${name}.zcash`, endpoint, route, rttMs, "not-found");
        return { ok: false, reason: "not-found", route };
      }
      if (!result || typeof result.address !== "string" || !UA_RE[c].test(result.address)) {
        recordQuery(c, "resolve", `${name}.zcash`, endpoint, route, rttMs, "error");
        return { ok: false, reason: "network", route };
      }
      if (result.name !== undefined && result.name !== name) {
        recordQuery(c, "resolve", `${name}.zcash`, endpoint, route, rttMs, "error");
        return { ok: false, reason: "network", route };
      }
      const value = copyRegMeta({ ok: true, address: result.address, route, rttMs, endpoint }, result);
      if (result.proof) {
        try {
          const validShape =
            typeof result.proof === "object" &&
            (!result.proof.path || (Array.isArray(result.proof.path) && result.proof.path.length <= 64));
          value.proofVerified = validShape && verifyProof(c, result, name) === true;
        } catch {
          value.proofVerified = false;
        }
      }
      let effectiveRoute = route;
      if (builtInOnly && value.proofVerified !== false) {
        // Cross-check any reachable secondary built-in indexer (Mainnet) so a single
        // compromised endpoint cannot spoof claim verification with a conflicting address.
        const secondaryBuiltIns = ENDPOINTS[c].filter((ep) => ep !== endpoint);
        for (const peer of secondaryBuiltIns) {
          try {
            const peerRes = await postJson(
              peer,
              { jsonrpc: "2.0", id: 1, method: "resolve", params: { query: name } },
              opts,
            );
            if (peerRes.route === "clearnet") effectiveRoute = "clearnet";
            const peerAddr = peerRes.result && peerRes.result.address;
            if (typeof peerAddr === "string" && UA_RE[c].test(peerAddr) && peerAddr !== value.address) {
              recordQuery(c, "resolve", `${name}.zcash`, peer, effectiveRoute, peerRes.rttMs, "mismatch");
              return { ok: false, reason: "network", route: effectiveRoute };
            }
          } catch (pe) {
            if (pe && pe.route === "clearnet") effectiveRoute = "clearnet";
            // Preserve availability if the secondary built-in indexer is down or lagging.
          }
        }
      }
      value.route = effectiveRoute;
      // Never cache clearnet answers, failed proofs, built-in-only claim checks, or responses across a resolver change.
      if (!builtInOnly && effectiveRoute === "nym" && value.proofVerified !== false && epoch === resolverEpoch) {
        cacheSet(resolveCache, key, { value, expires: now() + RESOLVE_TTL_MS }, RESOLVE_CACHE_MAX);
      }
      recordQuery(
        c,
        "resolve",
        `${name}.zcash`,
        endpoint,
        effectiveRoute,
        rttMs,
        value.proofVerified === false ? "proof-failed" : "ok",
      );
      return value;
    } catch (e) {
      const reason = e.reason === "mixnet-unavailable" ? "mixnet-unavailable" : "network";
      const errRoute = e && e.route === "clearnet" ? "clearnet" : "nym";
      const firstEndpoint = (builtInOnly ? ENDPOINTS[c] : endpointsFor(c))[0];
      recordQuery(
        c,
        "resolve",
        `${name}.zcash`,
        firstEndpoint,
        errRoute,
        0,
        reason === "mixnet-unavailable" ? "nym-off" : "error",
      );
      return { ok: false, reason, route: errRoute };
    }
  }

  async function reverse(addresses, chain, opts) {
    const c = chainOf(chain);
    if (!c) return { ok: false, reason: "unsupported-chain" };
    // Only external UAs of this chain: t-addresses and junk are dropped, not looked up.
    // Bounded scan prevents a huge renderer array from stalling the main event loop.
    const uniqueSet = new Set();
    if (Array.isArray(addresses)) {
      const scanLimit = Math.min(addresses.length, 1000);
      for (let i = 0; i < scanLimit && uniqueSet.size < REVERSE_MAX; i += 1) {
        const a = addresses[i];
        if (typeof a === "string" && UA_RE[c].test(a)) uniqueSet.add(a);
      }
    }
    const unique = [...uniqueSet];
    const results = {};
    const pending = [];
    for (const address of unique) {
      const hit = cacheGet(reverseCache, `${c}:${address}`);
      if (hit) results[address] = { ...hit.value, route: "cache", rttMs: 0 };
      else pending.push(address);
    }
    // Shuffle + jitter before every request so the indexer cannot read the
    // History order or the click time from the sequence of lookups.
    for (const address of fisherYates(pending, randomInt)) {
      await sleep(JITTER_MIN_MS + randomInt(JITTER_MAX_MS - JITTER_MIN_MS + 1));
      const epoch = resolverEpoch;
      try {
        const { result, route, rttMs, endpoint } = await rpc(c, "resolve", { query: address }, opts);
        if (!Array.isArray(result)) throw new ZnsError("network", "invalid reverse result", route);
        const names = result
          .filter((r) => r && typeof r.name === "string" && NAME_RE.test(r.name) && r.address === address)
          .slice(0, 50)
          .map((r) => copyRegMeta({ name: r.name }, r));
        const value = { names, route, rttMs };
        if (route === "nym" && epoch === resolverEpoch) {
          cacheSet(reverseCache, `${c}:${address}`, { value, expires: now() + REVERSE_TTL_MS }, REVERSE_CACHE_MAX);
        }
        recordQuery(c, "reverse", address, endpoint, route, rttMs, names.length > 0 ? "ok" : "not-found");
        results[address] = value;
      } catch (e) {
        const reason = e.reason === "mixnet-unavailable" ? "mixnet-unavailable" : "network";
        const errRoute = e && e.route === "clearnet" ? "clearnet" : "nym";
        recordQuery(
          c,
          "reverse",
          address,
          endpointsFor(c)[0],
          errRoute,
          0,
          reason === "mixnet-unavailable" ? "nym-off" : "error",
        );
        return { ok: false, reason };
      }
    }
    return { ok: true, results };
  }

  async function fetchAvatar(rawUrl, chain, name) {
    const url = parseStrictHttps(rawUrl);
    if (!url || !isAvatarHost(url.hostname)) return { dataUri: null, rttMs: 0 };
    try {
      // No clearnet fallback for avatars: an image fetch in the clear is a tracking pixel.
      url.hash = "";
      const res = await getBytes(url.href, AVATAR_MAX_BYTES, null);
      if (res.status !== 200 || res.body.length > AVATAR_MAX_BYTES) {
        recordQuery(chain, "avatar", `${name}.zcash`, url.href, res.route, res.rttMs, "rejected");
        return { dataUri: null, rttMs: res.rttMs };
      }
      const mime = sniffImageMime(res.body);
      recordQuery(chain, "avatar", `${name}.zcash`, url.href, res.route, res.rttMs, mime ? "ok" : "rejected");
      return { dataUri: mime ? `data:${mime};base64,${res.body.toString("base64")}` : null, rttMs: res.rttMs };
    } catch {
      recordQuery(chain, "avatar", `${name}.zcash`, url.href, "nym", 0, "error");
      return { dataUri: null, rttMs: 0 };
    }
  }

  async function profile(name, chain, opts) {
    if (typeof name !== "string" || !NAME_RE.test(name)) return { ok: false, reason: "invalid-name", route: "nym" };
    if (chain !== "main") return { ok: false, reason: "mainnet-only", route: "nym" };
    const profileUrl = `https://zcash.me/api/lookup/${name}`;
    let res;
    try {
      res = await getBytes(profileUrl, PROFILE_MAX_BYTES, opts);
    } catch (e) {
      const reason = e.reason === "mixnet-unavailable" ? "mixnet-unavailable" : "network";
      const errRoute = e && e.route === "clearnet" ? "clearnet" : "nym";
      recordQuery(
        "main",
        "profile",
        `${name}.zcash`,
        profileUrl,
        errRoute,
        0,
        reason === "mixnet-unavailable" ? "nym-off" : "error",
      );
      return { ok: false, reason, route: errRoute };
    }
    if (res.status === 404) {
      recordQuery("main", "profile", `${name}.zcash`, profileUrl, res.route, res.rttMs, "not-found");
      return { ok: false, reason: "not-found", route: res.route };
    }
    let raw;
    try {
      if (res.status !== 200) throw new Error();
      raw = JSON.parse(res.body.toString("utf8"));
    } catch {
      recordQuery("main", "profile", `${name}.zcash`, profileUrl, res.route, res.rttMs, "error");
      return { ok: false, reason: "network", route: res.route };
    }
    const address = str(raw && (raw.address ?? raw.zcash_address));
    const username = str(raw && raw.username);
    if (!address || !username) {
      recordQuery("main", "profile", `${name}.zcash`, profileUrl, res.route, res.rttMs, "not-found");
      return { ok: false, reason: "not-found", route: res.route };
    }

    const links = (Array.isArray(raw.links) ? raw.links : [])
      .map((l) => {
        const parsed = l && typeof l.url === "string" ? parseStrictHttps(l.url) : null;
        return parsed ? { platform: str(l.platform) ?? "", label: str(l.label) ?? "", url: parsed.href } : null;
      })
      .filter(Boolean)
      .slice(0, 32);
    const skipAvatar = !!(opts && opts.skipAvatar === true);
    const avatar =
      !skipAvatar && res.route === "nym" && raw.profile_image_url
        ? await fetchAvatar(raw.profile_image_url, "main", name)
        : { dataUri: null, rttMs: 0 };
    const p = {
      username,
      displayName: str(raw.display_name),
      address,
      addressVerified: raw.address_verified === true,
      znsActive: raw.zns_active === true,
      isSuffixedClone: username !== name && /-\d+$/.test(username),
      lastVerifiedAt: str(raw.last_verified_at),
      bio: str(raw.bio),
      location: str(raw.location),
      avatarDataUri: avatar.dataUri,
      links,
    };
    const znsAddress = opts && typeof opts.znsAddress === "string" ? opts.znsAddress.trim() : null;
    const canonicalUa = (a) => (/^(?:utest1|uregtest1|u1)/i.test(a) ? a.toLowerCase() : a);
    // ZNS is the source of truth; zcash.me only decorates it.
    const addressMismatch = znsAddress !== null && canonicalUa(znsAddress) !== canonicalUa(address);
    let verdict = "zns-only";
    if (addressMismatch) verdict = "address-mismatch";
    else if (res.route === "clearnet") verdict = "clearnet-warning";
    else if (znsAddress !== null && p.addressVerified && !p.isSuffixedClone && p.username.toLowerCase() === name) {
      verdict = "verified-match";
    }
    recordQuery("main", "profile", `${name}.zcash`, profileUrl, res.route, res.rttMs, addressMismatch ? "mismatch" : "ok");
    return { ok: true, profile: p, addressMismatch, verdict, route: res.route, rttMs: safeRttMs(res.rttMs + avatar.rttMs) };
  }

  async function claimInfo(name, term, address, chain, opts) {
    if (typeof name !== "string" || !NAME_RE.test(name) || typeof term !== "string" || !TERM_RE.test(term)) {
      return { ok: false, reason: "invalid-name" };
    }
    const c = chainOf(chain);
    if (!c) return { ok: false, reason: "unsupported-chain" };
    if (typeof address !== "string" || !UA_RE[c].test(address)) return { ok: false, reason: "invalid-address" };
    const memo = `ZNS:claim:${term}:${name}:${address}`;
    if (Buffer.byteLength(memo, "utf8") > MEMO_MAX_BYTES) return { ok: false, reason: "memo-too-long" };
    try {
      // Always fetch both treasury_address and availability strictly from built-in endpoints
      // so a custom resolver can neither redirect claim funds nor spoof availability for a taken name.
      const epoch = resolverEpoch;
      const status = await rpc(c, "status", {}, opts, true);
      if (status.result && status.result.synced === false) {
        recordQuery(c, "claim", `${name}.zcash`, status.endpoint, status.route, status.rttMs, "error");
        return { ok: false, reason: "network" };
      }
      const treasury = status.result && status.result.treasury_address;
      // Always the live treasury, never the SDK's hard-coded registryAddress.
      if (typeof treasury !== "string" || !UA_RE[c].test(treasury)) {
        recordQuery(c, "claim", `${name}.zcash`, status.endpoint, status.route, status.rttMs, "error");
        return { ok: false, reason: "network" };
      }
      let usedClearnet = status.route === "clearnet";
      // When multiple independent built-in indexers exist (Mainnet), cross-check any reachable
      // secondary built-in endpoint so a single compromised indexer cannot redirect claim funds.
      const secondaryBuiltIns = ENDPOINTS[c].filter((ep) => ep !== status.endpoint);
      for (const peer of secondaryBuiltIns) {
        try {
          const peerStatus = await postJson(peer, { jsonrpc: "2.0", id: 1, method: "status", params: {} }, opts);
          if (peerStatus.route === "clearnet") usedClearnet = true;
          const peerTreasury = peerStatus.result && peerStatus.result.treasury_address;
          if (typeof peerTreasury === "string" && UA_RE[c].test(peerTreasury) && peerTreasury !== treasury) {
            recordQuery(
              c,
              "claim",
              `${name}.zcash`,
              peer,
              usedClearnet ? "clearnet" : "nym",
              peerStatus.rttMs,
              "mismatch",
            );
            return { ok: false, reason: "network" };
          }
        } catch (pe) {
          if (pe && pe.route === "clearnet") usedClearnet = true;
          // Preserve failover when the secondary built-in indexer is unreachable.
        }
      }
      if (status.route === "nym" && epoch === resolverEpoch) rememberViewingKey(c, status.result);
      const found = await rpc(c, "resolve", { query: name }, opts, true);
      if (found.route === "clearnet") usedClearnet = true;
      if (
        found.result !== null &&
        (!found.result ||
          typeof found.result !== "object" ||
          Array.isArray(found.result) ||
          typeof found.result.address !== "string" ||
          !UA_RE[c].test(found.result.address))
      ) {
        recordQuery(c, "claim", `${name}.zcash`, found.endpoint, usedClearnet ? "clearnet" : "nym", found.rttMs, "error");
        return { ok: false, reason: "network" };
      }
      let available = found.result === null;
      if (available) {
        // Cross-check reachable secondary built-in Mainnet indexers so a lagging primary
        // cannot report an already-registered name as available.
        const resolvePeers = ENDPOINTS[c].filter((ep) => ep !== found.endpoint);
        for (const peer of resolvePeers) {
          try {
            const peerRes = await postJson(
              peer,
              { jsonrpc: "2.0", id: 1, method: "resolve", params: { query: name } },
              opts,
            );
            if (peerRes.route === "clearnet") usedClearnet = true;
            const peerAddr = peerRes.result && peerRes.result.address;
            if (typeof peerAddr === "string" && UA_RE[c].test(peerAddr)) {
              available = false;
              break;
            }
          } catch (pe) {
            if (pe && pe.route === "clearnet") usedClearnet = true;
            // Preserve failover if the secondary built-in indexer is unreachable.
          }
        }
      }
      const usdPrice = claimUsd(name, term);
      const zecUsd = opts && opts.zecUsdPrice;
      const claimRoute = usedClearnet ? "clearnet" : "nym";
      recordQuery(
        c,
        "claim",
        `${name}.zcash`,
        found.endpoint,
        claimRoute,
        safeRttMs(status.rttMs + found.rttMs),
        available ? "available" : "taken",
      );
      return {
        ok: true,
        name,
        available,
        treasuryAddress: treasury,
        memo,
        term,
        usdPrice,
        estimatedZats: claimZats(usdPrice, zecUsd),
        route: claimRoute,
      };
    } catch (e) {
      const reason = e.reason === "mixnet-unavailable" ? "mixnet-unavailable" : "network";
      const errRoute = e && e.route === "clearnet" ? "clearnet" : "nym";
      recordQuery(
        c,
        "claim",
        `${name}.zcash`,
        ENDPOINTS[c][0],
        errRoute,
        0,
        reason === "mixnet-unavailable" ? "nym-off" : "error",
      );
      return { ok: false, reason };
    }
  }

  function rememberViewingKey(chain, status) {
    const vk = status && (status.viewing_key ?? status.uivk);
    if (typeof vk === "string" && VK_RE[chain].test(vk)) viewingKeys[chain] = vk;
  }

  // Nym only: the doctor exists to test the private route.
  async function doctorProbe(chain) {
    const c = chainOf(chain);
    const started = now();
    if (!c) return { ok: false, endpoint: "", rttMs: 0, error: "unsupported-chain" };
    const epoch = resolverEpoch;
    try {
      const { result, rttMs, endpoint } = await rpc(c, "status", {}, null);
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new ZnsError("network", "invalid status");
      }
      // Registry viewing key only from built-in endpoints (like the treasury in
      // claimInfo): a custom resolver must not plant a key the user then trusts.
      if (epoch === resolverEpoch && ENDPOINTS[c].includes(endpoint)) rememberViewingKey(c, result);
      recordQuery(c, "doctor-probe", "status", endpoint, "nym", rttMs, "ok");
      const out = { ok: true, endpoint, status: 200, rttMs };
      if (Number.isSafeInteger(result.synced_height) && result.synced_height >= 0) {
        out.syncedHeight = result.synced_height;
      }
      if (viewingKeys[c]) out.viewingKey = viewingKeys[c];
      return out;
    } catch (e) {
      const elapsed = safeRttMs(now() - started);
      const error = e.reason || "network";
      recordQuery(
        c,
        "doctor-probe",
        "status",
        endpointsFor(c)[0],
        "nym",
        elapsed,
        error === "mixnet-unavailable" ? "nym-off" : "error",
      );
      return { ok: false, endpoint: endpointsFor(c)[0], rttMs: elapsed, error };
    }
  }

  // Reads local state only: opening the doctor must fire zero requests.
  function getResolverConfig(chain, opts) {
    const c = chainOf(chain) || "main";
    if (opts && typeof opts === "object" && opts.clearLog === true) {
      for (let i = queryLog.length - 1; i >= 0; i -= 1) {
        if (queryLog[i].chain === c) queryLog.splice(i, 1);
      }
    }
    const active = customResolver();
    return {
      chain: c,
      endpoints: endpointsFor(c).slice(),
      customUrl: active && active.chain === c ? active.url : null,
      viewingKey: viewingKeys[c],
      recentQueries: queryLog
        .filter((entry) => entry.chain === c)
        .slice()
        .reverse()
        .map((entry) => ({ ...entry })),
    };
  }

  async function setResolverUrlImpl(rawUrl, chain) {
    const c = chainOf(chain);
    if (!c) return { ok: false, reason: "unsupported-chain" };
    if (custom === undefined && store) {
      let saved;
      try {
        saved = store.get(STORE_KEY);
      } catch {
        return { ok: false, reason: "storage-error" };
      }
      const savedChain = saved && chainOf(saved.chain);
      const savedUrl = saved && typeof saved.url === "string" ? validateResolverUrl(saved.url) : null;
      custom = savedChain && savedUrl ? { url: savedUrl.href.replace(/\/$/, ""), chain: savedChain } : null;
    }
    const current = customResolver();
    const prevHost = current ? new URL(current.url).hostname : null;
    if (rawUrl === null || rawUrl === "") {
      const ownsCustom = Boolean(current && current.chain === c);
      if (ownsCustom) {
        try {
          if (store) store.set(STORE_KEY, null);
        } catch {
          return { ok: false, reason: "storage-error" };
        }
        custom = null;
      }
      resolverEpoch += 1;
      resolveCache.clear();
      reverseCache.clear();
      viewingKeys[c] = null;
      if (ownsCustom) {
        try {
          await nativeCall("set_zns_custom_host", null);
        } catch {
          // Clearing JS state is enough to stop using the host.
        }
      }
      return { ok: true, customUrl: null };
    }
    const url = validateResolverUrl(rawUrl);
    if (!url) return { ok: false, reason: "invalid-url" };
    const clean = url.href.replace(/\/$/, "");
    const next = { url: clean, chain: c };
    try {
      await nativeCall("set_zns_custom_host", url.hostname);
    } catch {
      return { ok: false, reason: "native-rejected" };
    }
    try {
      if (store) store.set(STORE_KEY, next);
    } catch {
      try {
        await nativeCall("set_zns_custom_host", prevHost);
      } catch {
        // Best-effort rollback of Rust allowlist host.
      }
      return { ok: false, reason: "storage-error" };
    }
    if (current && current.chain !== c) viewingKeys[current.chain] = null;
    custom = next;
    resolverEpoch += 1;
    resolveCache.clear();
    reverseCache.clear();
    viewingKeys[c] = null;
    return { ok: true, customUrl: clean };
  }

  function setResolverUrl(rawUrl, chain) {
    const run = resolverQueue.then(() => setResolverUrlImpl(rawUrl, chain));
    resolverQueue = run.catch(() => {});
    return run;
  }

  return { resolve, reverse, profile, claimInfo, doctorProbe, getResolverConfig, setResolverUrl };
}

function registerZnsIpc(ipcMain, zns) {
  ipcMain.handle("zns:resolve", (_e, name, chain, opts) => zns.resolve(name, chain, opts));
  ipcMain.handle("zns:reverse", (_e, addresses, chain, opts) => zns.reverse(addresses, chain, opts));
  ipcMain.handle("zns:profile", (_e, name, chain, opts) => zns.profile(name, chain, opts));
  ipcMain.handle("zns:claimInfo", (_e, name, term, address, chain, opts) =>
    zns.claimInfo(name, term, address, chain, opts),
  );
  ipcMain.handle("zns:doctorProbe", (_e, chain) => zns.doctorProbe(chain));
  ipcMain.handle("zns:getResolverConfig", (_e, chain, opts) => zns.getResolverConfig(chain, opts));
  ipcMain.handle("zns:setResolverUrl", (_e, url, chain) => zns.setResolverUrl(url, chain));
}

module.exports = {
  CHANNELS,
  ENDPOINTS,
  createZnsIdentity,
  registerZnsIpc,
  sniffImageMime,
  validateResolverUrl,
  isAvatarHost,
  claimUsd,
  claimZats,
};
