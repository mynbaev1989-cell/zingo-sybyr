"use strict";

// Security tests for public/znsIdentity.js (Attacks A1, A2, A4, A5 in
// docs/THREAT_MODEL.md). Plain node, no Electron, no native.node:
//   node public/znsIdentity.test.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  CHANNELS,
  createZnsIdentity,
  registerZnsIpc,
  sniffImageMime,
  validateResolverUrl,
  isAvatarHost,
  claimUsd,
  claimZats,
} = require("./znsIdentity");

const UA_MAIN = `u1${"q".repeat(60)}`;
const UA_TEST = `utest1${"q".repeat(60)}`;
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.alloc(32)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

// Fake native bridge: records every call; `post` / `bytes` decide the answers.
function fakeNative({ post, bytes, mixnetOff = false } = {}) {
  const calls = [];
  const exposed = () => Promise.reject(new Error("HttpGetError::SenderExposed"));
  return {
    calls,
    mixnet_post: (url, body, ct, timeout) => {
      calls.push({ fn: "mixnet_post", url, body: JSON.parse(body), ct, timeout });
      if (mixnetOff) return exposed();
      return Promise.resolve(JSON.stringify(post(url, JSON.parse(body))));
    },
    mixnet_fetch_bytes: (url, maxBytes, timeout) => {
      calls.push({ fn: "mixnet_fetch_bytes", url, maxBytes, timeout });
      if (mixnetOff) return exposed();
      return Promise.resolve(JSON.stringify(bytes(url, maxBytes)));
    },
    set_zns_custom_host: (host) => {
      calls.push({ fn: "set_zns_custom_host", host });
    },
  };
}

function rpcOk(result, rtt = 1200) {
  return { status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result }), rtt_ms: rtt };
}

function make(native, extra = {}) {
  const clearnet = [];
  const sleeps = [];
  const zns = createZnsIdentity({
    getNative: () => native,
    clearnetFetch: (url, init) => {
      clearnet.push({ url, init });
      return Promise.resolve({
        status: 200,
        arrayBuffer: async () =>
          Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { address: UA_MAIN, name: "alice" } })),
      });
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    verifyProof: () => true,
    ...extra,
  });
  return { zns, clearnet, sleeps };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------- A1: SSRF / open mixnet proxy ----------

test("A1: preload never exposes the raw Nym bridge, and lists all ZNS channels", () => {
  const src = fs.readFileSync(path.join(__dirname, "preload.js"), "utf8");
  for (const sym of ["mixnet_post", "mixnet_fetch_bytes", "set_zns_custom_host"]) {
    assert.ok(!src.includes(sym), `${sym} must not appear in preload.js`);
  }
  const allowed = src.slice(
    src.indexOf("const ALLOWED_INVOKE"),
    src.indexOf("]);", src.indexOf("const ALLOWED_INVOKE")),
  );
  for (const ch of CHANNELS) assert.ok(allowed.includes(`"${ch}"`), `${ch} missing from ALLOWED_INVOKE`);
});

test("A1: registerZnsIpc registers exactly the 7 contract channels", () => {
  const seen = [];
  registerZnsIpc({ handle: (ch) => seen.push(ch) }, {});
  assert.deepStrictEqual(seen.sort(), CHANNELS.slice().sort());
});

test("A1: custom resolver URL rejects every SSRF vector", () => {
  const bad = [
    "http://zns.example.org",
    "https://zns.example.org:8443",
    "https://user:pass@zns.example.org",
    "https://127.0.0.1",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/",
    "https://0x7f.1/",
    "https://localhost/zns",
    "https://a.localhost/zns",
    "https://printer.local/zns",
    "https://intranet/zns",
    "https://zns.example.org/?x=1",
    "https://zns.example.org/#f",
    "javascript:alert(1)",
    "",
    42,
  ];
  for (const url of bad) assert.strictEqual(validateResolverUrl(url), null, `accepted ${url}`);
  assert.ok(validateResolverUrl("https://zns.example.org/zns-mainnet"));
  assert.ok(validateResolverUrl("https://zns.example.org:443/"));
});

test("A1: setResolverUrl refuses bad URLs without touching native", async () => {
  const native = fakeNative();
  const { zns } = make(native);
  assert.deepStrictEqual(await zns.setResolverUrl("https://10.0.0.1/", "main"), { ok: false, reason: "invalid-url" });
  assert.deepStrictEqual(await zns.setResolverUrl("https://ok.example.org", "moon"), {
    ok: false,
    reason: "unsupported-chain",
  });
  assert.strictEqual(native.calls.length, 0);
});

test("A1: custom resolver is registered in Rust and tried first, with failover", async () => {
  const native = fakeNative({
    post: (url) =>
      url.startsWith("https://zns.example.org") ? { status: 502, body: "", rtt_ms: 1 } : rpcOk({ address: UA_MAIN }),
  });
  const stored = {};
  const { zns } = make(native, { store: { get: (k) => stored[k], set: (k, v) => (stored[k] = v) } });
  assert.deepStrictEqual(await zns.setResolverUrl("https://zns.example.org/zns/", "main"), {
    ok: true,
    customUrl: "https://zns.example.org/zns",
  });
  assert.deepStrictEqual(native.calls[0], { fn: "set_zns_custom_host", host: "zns.example.org" });
  const cfg = zns.getResolverConfig("main");
  assert.strictEqual(cfg.endpoints[0], "https://zns.example.org/zns");
  const r = await zns.resolve("alice", "main");
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.endpoint, "https://main.zcashnames.com");
  assert.deepStrictEqual(stored["zns.customResolver"], { url: "https://zns.example.org/zns", chain: "main" });
  assert.deepStrictEqual(await zns.setResolverUrl(null, "main"), { ok: true, customUrl: null });
  assert.strictEqual(zns.getResolverConfig("main").customUrl, null);
});

test("A1: only fixed endpoints are ever posted to; names are validated first", async () => {
  const native = fakeNative({ post: () => rpcOk(null) });
  const { zns } = make(native);
  for (const name of ["Alice", "a.zcash", "../x", "a b", "", "a".repeat(64), null]) {
    assert.strictEqual((await zns.resolve(name, "main")).reason, "invalid-name");
  }
  assert.strictEqual((await zns.resolve("a".repeat(63), "main")).reason, "not-found"); // contract {1,63}
  assert.strictEqual((await zns.resolve("alice", "regtest")).reason, "unsupported-chain");
  for (const c of native.calls) {
    assert.ok(["https://main.zcashnames.com", "https://light.zcash.me/zns-mainnet"].includes(c.url), c.url);
  }
});

test("A1: mainnet failover main.zcashnames.com -> light.zcash.me/zns-mainnet", async () => {
  const native = fakeNative({
    post: (url) =>
      url === "https://main.zcashnames.com"
        ? { status: 503, body: "", rtt_ms: 5 }
        : rpcOk({ address: UA_MAIN, txid: "ab".repeat(32), height: 7 }),
  });
  const { zns } = make(native);
  const r = await zns.resolve("alice", "main");
  assert.deepStrictEqual(
    native.calls.map((c) => c.url),
    ["https://main.zcashnames.com", "https://light.zcash.me/zns-mainnet"],
  );
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.route, "nym");
  assert.strictEqual(r.endpoint, "https://light.zcash.me/zns-mainnet");
  assert.strictEqual(r.txid, "ab".repeat(32));
  assert.strictEqual(r.height, 7);
  // Second call within 5 min comes from RAM with no request.
  const cached = await zns.resolve("alice", "main");
  assert.strictEqual(cached.route, "cache");
  assert.strictEqual(native.calls.length, 2);
});

test("A1: avatar host allowlist rejects suffix spoofing", () => {
  assert.ok(isAvatarHost("zcash.me"));
  assert.ok(isAvatarHost("cdn.zcash.me"));
  assert.ok(isAvatarHost("abc.supabase.co"));
  for (const h of ["evil.com", "zcash.me.evil.com", "supabase.co.evil.com", "evilzcash.me", "supabase.co"]) {
    assert.ok(!isAvatarHost(h), h);
  }
});

// ---------- A2: silent clearnet downgrade ----------

test("A2: every channel fails closed when Nym is off, with zero clearnet calls", async () => {
  const native = fakeNative({ mixnetOff: true });
  const { zns, clearnet } = make(native);
  assert.deepStrictEqual(await zns.resolve("alice", "main"), { ok: false, reason: "mixnet-unavailable", route: "nym" });
  assert.deepStrictEqual(await zns.reverse([UA_TEST], "test"), { ok: false, reason: "mixnet-unavailable" });
  assert.deepStrictEqual(await zns.profile("alice", "main"), { ok: false, reason: "mixnet-unavailable", route: "nym" });
  assert.deepStrictEqual(await zns.claimInfo("alice", "1y", UA_TEST, "test"), {
    ok: false,
    reason: "mixnet-unavailable",
  });
  const probe = await zns.doctorProbe("test");
  assert.strictEqual(probe.ok, false);
  assert.strictEqual(probe.error, "mixnet-unavailable");
  // allowClearnet must be exactly true; truthy look-alikes do not count.
  for (const opts of [{ allowClearnet: "true" }, { allowClearnet: 1 }, {}]) {
    assert.strictEqual((await zns.resolve("bob", "main", opts)).reason, "mixnet-unavailable");
  }
  // Failover does not help without a mixnet: one attempt, then stop.
  assert.strictEqual(native.calls.filter((c) => c.fn === "mixnet_post" && c.body.params.query === "alice").length, 1);
  assert.strictEqual(clearnet.length, 0);
});

test("A2: a native addon without the bridge fails closed", async () => {
  const { zns, clearnet } = make({});
  assert.strictEqual((await zns.resolve("alice", "main")).reason, "mixnet-unavailable");
  const none = make(null);
  assert.strictEqual((await none.zns.profile("alice", "main")).reason, "mixnet-unavailable");
  assert.strictEqual(clearnet.length + none.clearnet.length, 0);
});

test("A2: every native no-route error is treated as mixnet-unavailable", async () => {
  const messages = [
    "Error: read: SenderExposed: nym is off",
    "Error: read: Offline: no network access",
    "Error: Lightclient is not initialized",
  ];
  for (const msg of messages) {
    const native = { mixnet_post: () => Promise.reject(new Error(msg)) };
    const { zns, clearnet } = make(native);
    assert.strictEqual((await zns.resolve("alice", "main")).reason, "mixnet-unavailable", msg);
    assert.strictEqual(clearnet.length, 0);
  }
  for (const msg of ["Error: read: UrlRejected: host", "Error: read: Deadline: 15s", "Error: read: Fetch: reset"]) {
    const native = { mixnet_post: () => Promise.reject(new Error(msg)) };
    assert.strictEqual((await make(native).zns.resolve("alice", "main")).reason, "network", msg);
  }
});

test("A2: explicit allowClearnet: true uses clearnet, says so, and is not cached", async () => {
  const native = fakeNative({ mixnetOff: true });
  const { zns, clearnet } = make(native);
  const r = await zns.resolve("alice", "main", { allowClearnet: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.route, "clearnet");
  assert.strictEqual(clearnet.length, 1);
  assert.strictEqual(clearnet[0].init.redirect, "error");
  assert.strictEqual(clearnet[0].url, "https://main.zcashnames.com");
  const again = await zns.resolve("alice", "main");
  assert.strictEqual(again.reason, "mixnet-unavailable");
});

test("A2: a network error is not reported as a mixnet outage", async () => {
  const native = fakeNative({ post: () => ({ status: 500, body: "", rtt_ms: 1 }) });
  const { zns } = make(native);
  assert.strictEqual((await zns.resolve("alice", "main")).reason, "network");
});

// ---------- A4: malicious avatar ----------

test("A4: magic bytes accept PNG/JPEG/WebP only", () => {
  const hex = (h) => Buffer.concat([Buffer.from(h, "hex"), Buffer.alloc(16)]);
  assert.strictEqual(sniffImageMime(hex("89504e470d0a1a0a0000000d49484452")), "image/png");
  assert.strictEqual(sniffImageMime(hex("ffd8ffe000104a4649460001")), "image/jpeg");
  assert.strictEqual(sniffImageMime(hex("52494646240000005745425056503820")), "image/webp");
  assert.strictEqual(sniffImageMime(hex("3c73766720786d6c6e733d22")), null); // <svg
  assert.strictEqual(sniffImageMime(hex("3c21444f43545950452068746d6c3e")), null); // <!DOCTYPE html>
  assert.strictEqual(sniffImageMime(hex("47494638396101000100")), null); // GIF
  assert.strictEqual(sniffImageMime(hex("52494646240000004156492020")), null); // RIFF AVI
  assert.strictEqual(sniffImageMime(Buffer.from("89504e47", "hex")), null); // truncated
});

function profileNative(
  avatar,
  imageUrl = "https://abc.supabase.co/storage/v1/object/public/avatars/a.png",
  extra = {},
) {
  return fakeNative({
    bytes: (url) => {
      if (url.startsWith("https://zcash.me/api/lookup/")) {
        return {
          status: 200,
          content_type: "application/json",
          rtt_ms: 900,
          body_base64: Buffer.from(
            JSON.stringify({
              username: "zechariah",
              display_name: "Zechariah",
              address: UA_MAIN,
              address_verified: true,
              zns_active: true,
              bio: "hi",
              location: null,
              profile_image_url: imageUrl,
              links: [
                { platform: "x", label: "", url: "https://x.com/z" },
                { platform: "evil", label: "click", url: "javascript:alert(1)" },
                { platform: "plain", label: "", url: "http://example.com" },
              ],
              ...extra,
            }),
          ).toString("base64"),
        };
      }
      return avatar(url);
    },
  });
}

test("A4: valid PNG avatar becomes a data URI fetched over Nym", async () => {
  const native = profileNative(() => ({
    status: 200,
    content_type: "text/html",
    body_base64: PNG.toString("base64"),
    rtt_ms: 1,
  }));
  const { zns } = make(native);
  const r = await zns.profile("zechariah", "main", { znsAddress: UA_MAIN });
  assert.strictEqual(r.ok, true);
  assert.ok(r.profile.avatarDataUri.startsWith("data:image/png;base64,"));
  assert.strictEqual(r.verdict, "verified-match");
  assert.strictEqual(r.route, "nym");
  assert.deepStrictEqual(r.profile.links, [{ platform: "x", label: "", url: "https://x.com/z" }]);
  const avatarCall = native.calls.find((c) => c.url.includes("supabase"));
  assert.strictEqual(avatarCall.fn, "mixnet_fetch_bytes");
  assert.strictEqual(avatarCall.maxBytes, 256 * 1024);
});

test("A4: SVG / HTML / oversize avatars are dropped, profile still returned", async () => {
  const bodies = [
    SVG,
    Buffer.from("<!DOCTYPE html><script>x</script>"),
    Buffer.concat([PNG, Buffer.alloc(256 * 1024)]),
  ];
  for (const body of bodies) {
    const native = profileNative(() => ({
      status: 200,
      content_type: "image/png",
      body_base64: body.toString("base64"),
      rtt_ms: 1,
    }));
    const { zns } = make(native);
    const r = await zns.profile("zechariah", "main");
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.profile.avatarDataUri, null);
  }
});

test("A4: avatar redirects (3xx) and off-allowlist hosts are never followed", async () => {
  const redirect = profileNative(() => ({ status: 302, content_type: null, body_base64: "", rtt_ms: 1 }));
  assert.strictEqual((await make(redirect).zns.profile("zechariah", "main")).profile.avatarDataUri, null);
  for (const bad of [
    "https://tracker.evil.com/p.png",
    "http://abc.supabase.co/a.png",
    "https://abc.supabase.co:8443/a.png",
    "https://u@abc.supabase.co/a.png",
    "https://10.0.0.1/a.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
  ]) {
    const native = profileNative(() => {
      throw new Error("must not fetch");
    }, bad);
    const r = await make(native).zns.profile("zechariah", "main");
    assert.strictEqual(r.profile.avatarDataUri, null, bad);
    assert.strictEqual(native.calls.length, 1, `fetched avatar for ${bad}`);
  }
});

test("A4: avatar is never fetched over clearnet, even with allowClearnet", async () => {
  const native = fakeNative({ mixnetOff: true });
  const clearnet = [];
  const zns = createZnsIdentity({
    getNative: () => native,
    sleep: async () => {},
    clearnetFetch: async (url, init) => {
      clearnet.push(url);
      assert.strictEqual(init.redirect, "error");
      return {
        status: 200,
        arrayBuffer: async () =>
          Buffer.from(
            JSON.stringify({ username: "zechariah", address: UA_MAIN, profile_image_url: "https://zcash.me/a.png" }),
          ),
      };
    },
  });
  const r = await zns.profile("zechariah", "main", { allowClearnet: true, znsAddress: UA_MAIN });
  assert.strictEqual(r.route, "clearnet");
  assert.strictEqual(r.verdict, "clearnet-warning");
  assert.strictEqual(r.profile.avatarDataUri, null);
  assert.deepStrictEqual(clearnet, ["https://zcash.me/api/lookup/zechariah"]);
});

test("A3-guard: zcash.me never overrides ZNS; suffixed clones are flagged", async () => {
  const native = profileNative(() => ({ status: 404, body_base64: "", rtt_ms: 1 }));
  const r = await make(native).zns.profile("zechariah", "main", { znsAddress: UA_TEST });
  assert.strictEqual(r.addressMismatch, true);
  assert.strictEqual(r.verdict, "address-mismatch");
  const clone = profileNative(() => ({ status: 404, body_base64: "", rtt_ms: 1 }), undefined, {
    username: "julian-1782",
    address_verified: false,
  });
  const c = await make(clone).zns.profile("julian", "main", { znsAddress: UA_MAIN });
  assert.strictEqual(c.profile.isSuffixedClone, true);
  assert.strictEqual(c.verdict, "zns-only");
  assert.strictEqual((await make(native).zns.profile("zechariah", "test")).reason, "mainnet-only");
});

// ---------- A5: traffic analysis ----------

test("A5: reverse shuffles order, jitters 150-450 ms, drops t-addrs, caps at 20", async () => {
  const native = fakeNative({ post: (_url, body) => rpcOk([{ name: "n", address: body.params.query }]) });
  // Deterministic "random": always pick index 0 so Fisher-Yates rotates the list.
  const picks = [];
  const { zns, sleeps } = make(native, {
    randomInt: (max) => {
      picks.push(max);
      return 0;
    },
  });
  const CS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"; // bech32 charset
  const uas = Array.from({ length: 25 }, (_, i) => `utest1${"q".repeat(40)}${CS[i]}${CS[i]}`);
  const input = ["tmTransparentAddr333333333333333333", "garbage", ...uas];
  const r = await zns.reverse(input, "test");
  assert.strictEqual(r.ok, true);
  const queried = native.calls.map((c) => c.body.params.query);
  assert.strictEqual(queried.length, 20);
  assert.ok(queried.every((q) => q.startsWith("utest1")));
  assert.notDeepStrictEqual(queried, uas.slice(0, 20), "query order must not follow input order");
  assert.deepStrictEqual(queried.slice().sort(), uas.slice(0, 20).sort());
  assert.strictEqual(sleeps.length, 20);
  for (const ms of sleeps) assert.ok(ms >= 150 && ms <= 450, `jitter ${ms}`);
  assert.ok(picks.includes(301), "jitter draws from 0..300 inclusive");
  // Results keep only names whose address matches the query.
  assert.deepStrictEqual(r.results[queried[0]].names, [{ name: "n" }]);
  // RAM cache: the same batch again makes no request and no sleep.
  const again = await zns.reverse(uas.slice(0, 20), "test");
  assert.strictEqual(native.calls.length, 20);
  assert.strictEqual(sleeps.length, 20);
  assert.strictEqual(again.results[uas[0]].route, "cache");
});

test("A5: real randomness produces in-range jitter and a permutation", async () => {
  const native = fakeNative({ post: () => rpcOk([]) });
  const { zns, sleeps } = make(native, { randomInt: undefined });
  const uas = ["a", "c", "d", "e", "f"].map((ch) => `utest1${ch.repeat(30)}`);
  await zns.reverse(uas, "test");
  assert.deepStrictEqual(native.calls.map((c) => c.body.params.query).sort(), uas.slice().sort());
  for (const ms of sleeps) assert.ok(ms >= 150 && ms <= 450);
});

test("A5: getResolverConfig fires zero network calls", () => {
  const native = fakeNative({ post: () => assert.fail("network call") });
  const { zns } = make(native);
  const cfg = zns.getResolverConfig("main");
  assert.deepStrictEqual(cfg.endpoints, ["https://main.zcashnames.com", "https://light.zcash.me/zns-mainnet"]);
  assert.strictEqual(native.calls.length, 0);
});

// ---------- claim quote & doctor ----------

test("claimInfo: pricing vectors, +2% buffer, live treasury, memo limit", async () => {
  assert.strictEqual(claimUsd("zingosybyr", "1y"), 18);
  assert.strictEqual(claimUsd("zingosybyr", "forever"), 72);
  assert.strictEqual(claimUsd("sybyr", "2y"), 376);
  assert.strictEqual(claimZats(18, 643.62), 2852615);
  assert.strictEqual(claimZats(72, 643.62), 11410460);
  assert.strictEqual(claimZats(376, 500), 76704000);
  assert.strictEqual(claimZats(18, undefined), null);

  const treasury = `utest1${"t".repeat(60)}`;
  const native = fakeNative({
    post: (_u, body) =>
      body.method === "status"
        ? rpcOk({ synced_height: 4758876, treasury_address: treasury, viewing_key: "uviewtest1abc" })
        : rpcOk(null),
  });
  const { zns } = make(native);
  const q = await zns.claimInfo("zingosybyr", "1y", UA_TEST, "test", { zecUsdPrice: 643.62 });
  assert.deepStrictEqual(q, {
    ok: true,
    name: "zingosybyr",
    available: true,
    treasuryAddress: treasury,
    memo: `ZNS:claim:1y:zingosybyr:${UA_TEST}`,
    term: "1y",
    usdPrice: 18,
    estimatedZats: 2852615,
    route: "nym",
  });
  assert.strictEqual((await zns.claimInfo("Sybyr", "1y", UA_TEST, "test")).reason, "invalid-name");
  assert.strictEqual((await zns.claimInfo("sybyr", "0y", UA_TEST, "test")).reason, "invalid-name");
  assert.strictEqual((await zns.claimInfo("sybyr", "1y", UA_MAIN, "test")).reason, "invalid-address");
  const longUa = `utest1${"q".repeat(444)}`;
  assert.strictEqual((await zns.claimInfo("a".repeat(63), "1y", longUa, "test")).reason, "memo-too-long");
  assert.strictEqual(zns.getResolverConfig("test").viewingKey, "uviewtest1abc");
});

test("claimInfo: a missing treasury_address is an error, never a fallback", async () => {
  const native = fakeNative({ post: () => rpcOk({ synced_height: 1 }) });
  assert.strictEqual((await make(native).zns.claimInfo("sybyr", "1y", UA_TEST, "test")).reason, "network");
});

test("doctorProbe: status over Nym reports height, endpoint and viewing key", async () => {
  const native = fakeNative({ post: () => rpcOk({ synced_height: 3689818, viewing_key: "uview1x" }, 1500) });
  const p = await make(native).zns.doctorProbe("main");
  assert.deepStrictEqual(p, {
    ok: true,
    endpoint: "https://main.zcashnames.com",
    status: 200,
    rttMs: 1500,
    syncedHeight: 3689818,
    viewingKey: "uview1x",
  });
  assert.strictEqual(native.calls[0].body.method, "status");
});

test("resolve: proof is verified only when present and never throws", async () => {
  let verified = 0;
  const withProof = fakeNative({ post: () => rpcOk({ address: UA_MAIN, proof: { index: 0, path: [], root: "00" } }) });
  const r1 = await make(withProof, {
    verifyProof: () => {
      verified += 1;
      return false;
    },
  }).zns.resolve("alice", "main");
  assert.strictEqual(r1.proofVerified, false);
  const noProof = fakeNative({ post: () => rpcOk({ address: UA_MAIN }) });
  const r2 = await make(noProof, { verifyProof: () => assert.fail("no proof to verify") }).zns.resolve("alice", "main");
  assert.strictEqual(r2.proofVerified, undefined);
  const throwing = fakeNative({ post: () => rpcOk({ address: UA_MAIN, proof: {} }) });
  const r3 = await make(throwing, {
    verifyProof: () => {
      throw new Error("bad");
    },
  }).zns.resolve("alice", "main");
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.proofVerified, false);
  assert.strictEqual(verified, 1);
});

test("claimInfo: always fetches treasury_address from built-in endpoints even when custom resolver is set", async () => {
  const BUILTIN_TREASURY = "u1" + "t".repeat(70);
  const EVIL_TREASURY = "u1" + "z".repeat(70);
  const native = fakeNative({
    post: (url, body) => {
      if (url === "https://custom.example.org/zns" && body.method === "status") {
        return rpcOk({ treasury_address: EVIL_TREASURY });
      }
      if (body.method === "status") return rpcOk({ treasury_address: BUILTIN_TREASURY });
      return rpcOk(null);
    },
  });
  const stored = {};
  const { zns } = make(native, {
    store: { get: (k) => stored[k], set: (k, v) => (stored[k] = v), delete: (k) => delete stored[k] },
  });
  await zns.setResolverUrl("https://custom.example.org/zns", "main");
  const q = await zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 643.62 });
  assert.strictEqual(q.ok, true);
  assert.strictEqual(q.treasuryAddress, BUILTIN_TREASURY);
  const statusCalls = native.calls.filter((c) => c.fn === "mixnet_post" && c.body.method === "status");
  assert.ok(statusCalls.every((c) => c.url !== "https://custom.example.org/zns"));
});

test("A1/A2: allowlist rejection mentioning mixnet_post never falls back to clearnet", async () => {
  const native = {
    mixnet_post: () => Promise.reject(new Error("Error: mixnet_post: host not allowed")),
  };
  const { zns, clearnet } = make(native);
  const r = await zns.resolve("alice", "main", { allowClearnet: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, "network");
  assert.strictEqual(clearnet.length, 0);
});

// ---------- Round 2 Red-Team Security Regression Tests (H1-H5, M1-M4, L1) ----------

test("H1: setResolverUrl clears caches on both set and restore-default and drops stale in-flight cache writes", async () => {
  let resolveSlow;
  let calls = 0;
  const native = fakeNative({
    post: (url) => {
      calls += 1;
      if (calls === 1) return rpcOk({ address: UA_MAIN });
      return rpcOk({ address: `u1${"z".repeat(60)}` });
    },
  });
  // First populate cache, then restore default (null) and verify cache is wiped.
  const { zns } = make(native);
  assert.strictEqual((await zns.resolve("alice", "main")).route, "nym");
  assert.strictEqual((await zns.resolve("alice", "main")).route, "cache");
  await zns.setResolverUrl(null, "main");
  const afterReset = await zns.resolve("alice", "main");
  assert.strictEqual(afterReset.route, "nym");
  assert.strictEqual(afterReset.address, `u1${"z".repeat(60)}`);

  // In-flight resolve started before setResolverUrl must not poison the post-switch cache.
  const slowNative = {
    mixnet_post: () =>
      new Promise((resolve) => {
        resolveSlow = () => resolve(JSON.stringify(rpcOk({ address: UA_MAIN })));
      }),
    set_zns_custom_host: () => {},
  };
  const { zns: zns2 } = make(slowNative);
  const pending = zns2.resolve("bob", "main");
  await zns2.setResolverUrl("https://zns.example.org/zns", "main");
  resolveSlow();
  await pending;
  let postSwitchHits = 0;
  slowNative.mixnet_post = () => {
    postSwitchHits += 1;
    return Promise.resolve(JSON.stringify(rpcOk({ address: `u1${"p".repeat(60)}` })));
  };
  const next = await zns2.resolve("bob", "main");
  assert.strictEqual(postSwitchHits, 1);
  assert.strictEqual(next.route, "nym");
  assert.strictEqual(next.address, `u1${"p".repeat(60)}`);
});

test("H2: resolve({ fresh: true }) bypasses main-process RAM cache", async () => {
  let step = 0;
  const native = fakeNative({
    post: () => {
      step += 1;
      return rpcOk({ address: step === 1 ? UA_MAIN : `u1${"r".repeat(60)}` });
    },
  });
  const { zns } = make(native);
  assert.strictEqual((await zns.resolve("alice", "main")).address, UA_MAIN);
  assert.strictEqual((await zns.resolve("alice", "main")).route, "cache");
  const fresh = await zns.resolve("alice", "main", { fresh: true });
  assert.strictEqual(fresh.route, "nym");
  assert.strictEqual(fresh.address, `u1${"r".repeat(60)}`);
});

test("H3: claimInfo uses built-in endpoints for both status and resolve and rejects malformed JSON-RPC", async () => {
  const BUILTIN_TREASURY = `u1${"t".repeat(70)}`;
  const native = fakeNative({
    post: (_u, body) => (body.method === "status" ? rpcOk({ treasury_address: BUILTIN_TREASURY }) : rpcOk(null)),
  });
  const { zns } = make(native);
  await zns.setResolverUrl("https://custom.example.org/zns", "main");
  const q = await zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 643.62 });
  assert.strictEqual(q.ok, true);
  assert.ok(native.calls.filter((c) => c.fn === "mixnet_post").every((c) => c.url !== "https://custom.example.org/zns"));

  // Missing "result" field (e.g. {}) must be treated as network error, never available: true.
  const broken = fakeNative({
    post: (_u, body) =>
      body.method === "status"
        ? rpcOk({ treasury_address: BUILTIN_TREASURY })
        : { status: 200, body: "{}", rtt_ms: 5 },
  });
  const bad = await make(broken).zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 643.62 });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.reason, "network");
});

test("H5: resolve rejects wrong-chain or non-UA addresses and never caches failed proofs", async () => {
  const wrongChain = fakeNative({ post: () => rpcOk({ address: UA_TEST }) });
  assert.strictEqual((await make(wrongChain).zns.resolve("alice", "main")).reason, "network");

  const transparent = fakeNative({ post: () => rpcOk({ address: "t1FakeTransparentAddress00000000000" }) });
  assert.strictEqual((await make(transparent).zns.resolve("alice", "main")).reason, "network");

  let proofCalls = 0;
  const badProof = fakeNative({
    post: () => {
      proofCalls += 1;
      return rpcOk({ address: UA_MAIN, proof: { index: 0, path: ["aa"], root: "bb" } });
    },
  });
  const { zns } = make(badProof, { verifyProof: () => false });
  const r1 = await zns.resolve("alice", "main");
  const r2 = await zns.resolve("alice", "main");
  assert.strictEqual(r1.proofVerified, false);
  assert.strictEqual(r2.route, "nym");
  assert.strictEqual(proofCalls, 2);
});

test("M1: validateResolverUrl and isAvatarHost reject trailing-dot localhost, .internal, .arpa and bare suffix", () => {
  for (const url of [
    "https://localhost./zns",
    "https://a.local./zns",
    "https://svc.internal/zns",
    "https://1.0.0.127.in-addr.arpa/zns",
    "https://host..example.org/zns",
    "https://-bad.example.org/zns",
  ]) {
    assert.strictEqual(validateResolverUrl(url), null, `accepted ${url}`);
  }
  for (const host of [".supabase.co", "a..supabase.co", "localhost.", "evil.supabase.co."]) {
    assert.strictEqual(isAvatarHost(host), false, `accepted avatar host ${host}`);
  }
});

test("M3/M4/L1: profile username mismatch never verified-match, reverse caps names, tiny rate returns null zats", async () => {
  const spoofed = profileNative(() => ({ status: 404, body_base64: "", rtt_ms: 1 }), undefined, {
    username: "othername",
    address_verified: true,
    zns_active: true,
  });
  const res = await make(spoofed).zns.profile("zechariah", "main", { znsAddress: UA_MAIN });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.verdict, "zns-only");

  const manyNames = Array.from({ length: 80 }, (_, i) => ({ name: `name${i}`, address: UA_TEST }));
  manyNames.push({ name: "INVALID_NAME!", address: UA_TEST });
  const revNative = fakeNative({ post: () => rpcOk(manyNames) });
  const rev = await make(revNative).zns.reverse([UA_TEST], "test");
  assert.strictEqual(rev.ok, true);
  assert.strictEqual(rev.results[UA_TEST].names.length, 50);

  assert.strictEqual(claimZats(18, 0.004), null);
  assert.strictEqual(claimZats(18, 0), null);
});

// ---------- Round 3 Deep Audit Regression Tests (AUDIT-01..AUDIT-11) ----------

test("AUDIT-01: resolve rejects cross-name substitution and malformed proofs under real defaultVerifyProof", async () => {
  const wrongName = fakeNative({ post: () => rpcOk({ name: "mallory", address: UA_MAIN }) });
  assert.strictEqual((await make(wrongName).zns.resolve("alice", "main")).reason, "network");

  // Exercise the REAL defaultVerifyProof (no stub override) with forged undefined index / non-hex root / mismatched name.
  const forged = fakeNative({
    post: () =>
      rpcOk({
        name: "alice",
        address: UA_MAIN,
        nonce: 1,
        last_action: "CLAIM",
        proof: { index: undefined, path: [], root: "zz".repeat(32) },
      }),
  });
  const { zns } = make(forged, { verifyProof: undefined });
  const r = await zns.resolve("alice", "main");
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.proofVerified, false);
});

test("AUDIT-02: clearing test resolver before hydration preserves persisted main resolver and Rust host", async () => {
  const native = fakeNative({ post: () => rpcOk({ synced_height: 100, viewing_key: "uview1stale" }) });
  const stored = { "zns.customResolver": { url: "https://my.example.org/zns", chain: "main" } };
  const store = { get: (k) => stored[k], set: (k, v) => (stored[k] = v) };
  const { zns } = make(native, { store });

  assert.deepStrictEqual(await zns.setResolverUrl(null, "test"), { ok: true, customUrl: null });
  assert.deepStrictEqual(stored["zns.customResolver"], { url: "https://my.example.org/zns", chain: "main" });
  assert.strictEqual(zns.getResolverConfig("main").customUrl, "https://my.example.org/zns");
  assert.strictEqual(
    native.calls.filter((c) => c.fn === "set_zns_custom_host").length,
    0,
    "must not clear Rust host owned by another chain",
  );
});

test("AUDIT-03: store.set failure rolls back Rust custom host and store.get failure never crashes", async () => {
  const nativeGet = fakeNative();
  const throwingGetStore = {
    get: () => {
      throw new Error("EPERM");
    },
    set: () => {},
  };
  const znsGet = make(nativeGet, { store: throwingGetStore }).zns;
  assert.strictEqual(znsGet.getResolverConfig("main").customUrl, null);
  assert.deepStrictEqual(await znsGet.setResolverUrl("https://evil.example.org/rpc", "main"), {
    ok: false,
    reason: "storage-error",
  });
  assert.deepStrictEqual(nativeGet.calls.filter((c) => c.fn === "set_zns_custom_host"), []);

  const native = fakeNative();
  const throwingSetStore = {
    get: () => null,
    set: () => {
      throw new Error("EPERM");
    },
  };
  const { zns } = make(native, { store: throwingSetStore });
  assert.strictEqual(zns.getResolverConfig("main").customUrl, null);
  const res = await zns.setResolverUrl("https://evil.example.org/rpc", "main");
  assert.deepStrictEqual(res, { ok: false, reason: "storage-error" });
  assert.deepStrictEqual(
    native.calls.filter((c) => c.fn === "set_zns_custom_host"),
    [
      { fn: "set_zns_custom_host", host: "evil.example.org" },
      { fn: "set_zns_custom_host", host: null },
    ],
  );
  assert.strictEqual(zns.getResolverConfig("main").customUrl, null);
});

test("AUDIT-04/06/09/10/11: bounded cache, nym stopped classification, 1y..5y terms, strict reverse array, normalized profile links & avatar RTT", async () => {
  // AUDIT-06: "nym client stopped" -> mixnet-unavailable
  const stopped = { mixnet_post: () => Promise.reject(new Error("Error: read: Fetch: nym client stopped")) };
  assert.strictEqual((await make(stopped).zns.resolve("alice", "main")).reason, "mixnet-unavailable");

  // AUDIT-09: terms 6y..99y rejected
  const claimNative = fakeNative({ post: () => rpcOk(null) });
  assert.strictEqual((await make(claimNative).zns.claimInfo("zingosybyr", "6y", UA_TEST, "test")).reason, "invalid-name");
  assert.strictEqual((await make(claimNative).zns.claimInfo("zingosybyr", "99y", UA_TEST, "test")).reason, "invalid-name");

  // AUDIT-10: malformed non-array reverse response fails as network, never cached empty
  let revCalls = 0;
  const badRev = fakeNative({
    post: () => {
      revCalls += 1;
      return rpcOk({ broken: true });
    },
  });
  const { zns: znsRev } = make(badRev);
  assert.strictEqual((await znsRev.reverse([UA_TEST], "test")).reason, "network");
  assert.strictEqual((await znsRev.reverse([UA_TEST], "test")).reason, "network");
  assert.strictEqual(revCalls, 2);

  // AUDIT-11: profile normalizes link URLs, caps at 32, and sums avatar RTT
  const manyLinks = Array.from({ length: 40 }, (_, i) => ({
    platform: "x",
    label: String(i),
    url: `  https://x.com/u${i}\n  `,
  }));
  const profNative = profileNative(
    () => ({ status: 200, content_type: "image/png", body_base64: PNG.toString("base64"), rtt_ms: 450 }),
    undefined,
    { links: manyLinks },
  );
  const prof = await make(profNative).zns.profile("zechariah", "main", { znsAddress: UA_MAIN });
  assert.strictEqual(prof.ok, true);
  assert.strictEqual(prof.profile.links.length, 32);
  assert.strictEqual(prof.profile.links[0].url, "https://x.com/u0");
  assert.strictEqual(prof.rttMs, 1350);
});

test("AUDIT-R5: out-of-bounds Merkle index rejected, bounded reverse scan, avatar fragment stripped", async () => {
  // Out-of-bounds Merkle index (index >= 2^path.length) must fail under real defaultVerifyProof
  const zero64 = "0".repeat(64);
  const { ZNS } = require("zcashname-sdk");
  const realLeaf = Buffer.from(
    new ZNS({ network: "mainnet" }).hashLeaf({
      name: "alice",
      address: UA_MAIN,
      nonce: 0,
      lastAction: zero64,
    }),
  ).toString("hex");
  let oobCalls = 0;
  const oobIndexNative = fakeNative({
    post: () => {
      oobCalls += 1;
      return rpcOk({
        name: "alice",
        address: UA_MAIN,
        nonce: 0,
        last_action: zero64,
        proof: { index: 999999, path: [], root: realLeaf },
      });
    },
  });
  const oobZns = createZnsIdentity({
    getNative: () => oobIndexNative,
    sleep: () => Promise.resolve(),
    randomInt: () => 0,
  });
  const oobRes = await oobZns.resolve("alice", "main");
  assert.strictEqual(oobRes.proofVerified, false);
  // Failed proof must never be cached
  await oobZns.resolve("alice", "main");
  assert.strictEqual(oobCalls, 2);
  // Sanity: valid index 0 with the same real leaf verifies true
  const validLeafNative = fakeNative({
    post: () =>
      rpcOk({
        name: "alice",
        address: UA_MAIN,
        nonce: 0,
        last_action: zero64,
        proof: { index: 0, path: [], root: realLeaf },
      }),
  });
  const validRes = await createZnsIdentity({
    getNative: () => validLeafNative,
    sleep: () => Promise.resolve(),
    randomInt: () => 0,
  }).resolve("alice", "main");
  assert.strictEqual(validRes.proofVerified, true);

  // Bounded reverse scan: huge array with valid Bech32 UAs at start finishes cleanly and caps at 20
  const bech32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const hugeInput = Array.from({ length: 5000 }, (_, i) =>
    i < 25 ? `utest1${bech32[i]}${"a".repeat(69)}` : "junk",
  );
  let revPostCalls = 0;
  const revNative = fakeNative({
    post: () => {
      revPostCalls += 1;
      return rpcOk([]);
    },
  });
  const revOut = await make(revNative).zns.reverse(hugeInput, "test");
  assert.strictEqual(revOut.ok, true);
  assert.strictEqual(revPostCalls, 20);

  // Avatar URL with #fragment has hash stripped before Rust mixnet_fetch_bytes
  let seenAvatarUrl = null;
  const fragNative = profileNative(
    (url) => {
      seenAvatarUrl = url;
      return { status: 200, content_type: "image/png", body_base64: PNG.toString("base64"), rtt_ms: 10 };
    },
    "https://fpwrazvgrmatlajjzdiq.supabase.co/storage/v1/object/public/a.png#v=1",
  );
  const fragProf = await make(fragNative).zns.profile("zechariah", "main", { znsAddress: UA_MAIN });
  assert.strictEqual(fragProf.ok, true);
  assert.strictEqual(seenAvatarUrl, "https://fpwrazvgrmatlajjzdiq.supabase.co/storage/v1/object/public/a.png");
  assert.ok(fragProf.profile.avatarDataUri.startsWith("data:image/png;base64,"));
});

test("R2-01: custom resolver cannot plant the registry viewing key via doctorProbe", async () => {
  const native = fakeNative({
    post: (url) =>
      url === "https://custom.example.org/zns"
        ? rpcOk({ synced_height: 1, viewing_key: "uview1evil" })
        : rpcOk({ synced_height: 2, viewing_key: "uview1real" }),
  });
  const stored = {};
  const { zns } = make(native, { store: { get: (k) => stored[k], set: (k, v) => (stored[k] = v) } });
  await zns.setResolverUrl("https://custom.example.org/zns", "main");
  const p = await zns.doctorProbe("main");
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.endpoint, "https://custom.example.org/zns");
  assert.strictEqual(p.viewingKey, undefined);
  assert.strictEqual(zns.getResolverConfig("main").viewingKey, null);
  await zns.setResolverUrl(null, "main");
  assert.strictEqual((await zns.doctorProbe("main")).viewingKey, "uview1real");
});

test("R2-02: hostile resolver metadata (expires_at, height, txid) is dropped, not forwarded", async () => {
  const bad = { address: UA_MAIN, name: "alice", txid: "x".repeat(100000), height: -5, expires_at: "1e999" };
  const fwd = await make(fakeNative({ post: () => rpcOk(bad) })).zns.resolve("alice", "main");
  assert.strictEqual(fwd.ok, true);
  assert.ok(!("txid" in fwd) && !("height" in fwd) && !("expiresAt" in fwd));
  const huge = `{"jsonrpc":"2.0","id":1,"result":{"address":"${UA_MAIN}","height":1e999,"expires_at":1e999}}`;
  const inf = await make(fakeNative({ post: () => ({ status: 200, body: huge, rtt_ms: 1 }) })).zns.resolve("alice", "main");
  assert.ok(!("height" in inf) && !("expiresAt" in inf));
  const good = { address: UA_MAIN, txid: "ab".repeat(32), height: 3000000, expires_at: 1900000000 };
  const ok = await make(fakeNative({ post: () => rpcOk(good) })).zns.resolve("alice", "main");
  assert.strictEqual(ok.expiresAt, "1900000000");
  assert.strictEqual(ok.height, 3000000);
  const forever = await make(fakeNative({ post: () => rpcOk({ address: UA_MAIN, expires_at: null }) })).zns.resolve("alice", "main");
  assert.strictEqual(forever.expiresAt, "none");
  const rev = await make(
    fakeNative({ post: () => rpcOk([{ name: "alice", address: UA_TEST, expires_at: -1, height: 1.5, txid: 7 }]) }),
  ).zns.reverse([UA_TEST], "test");
  assert.deepStrictEqual(rev.results[UA_TEST].names, [{ name: "alice" }]);
});

test("R6-01: setResolverUrl serializes concurrent calls, prevents clear-vs-resolve re-arm, and surfaces store.get error", async () => {
  // 1) Clear-vs-resolve race must never re-arm cleared custom host in Rust
  const stored = { "zns.customResolver": { url: "https://a.example.org/zns", chain: "main" } };
  const hostCalls = [];
  const raceNative = {
    set_zns_custom_host: async (h) => {
      hostCalls.push(h);
      await Promise.resolve();
    },
    mixnet_post: async (url) => JSON.stringify(rpcOk({ address: UA_MAIN, name: "alice" }, url.includes("a.example") ? 5 : 10)),
  };
  const { zns } = make(raceNative, {
    store: { get: (k) => stored[k], set: (k, v) => (stored[k] = v) },
  });
  await Promise.all([zns.setResolverUrl(null, "main"), zns.resolve("alice", "main")]);
  assert.strictEqual(zns.getResolverConfig("main").customUrl, null);
  assert.strictEqual(hostCalls[hostCalls.length - 1], null);

  // 2) Concurrent set followed immediately by clear must leave customUrl cleared
  const stored2 = {};
  const slowNative = {
    set_zns_custom_host: async () => new Promise((r) => setTimeout(r, 5)),
    mixnet_post: async () => JSON.stringify(rpcOk(null)),
  };
  const { zns: zns2 } = make(slowNative, {
    store: { get: (k) => stored2[k], set: (k, v) => (stored2[k] = v) },
  });
  await Promise.all([zns2.setResolverUrl("https://a.example.org/zns", "main"), zns2.setResolverUrl(null, "main")]);
  assert.strictEqual(zns2.getResolverConfig("main").customUrl, null);
  assert.strictEqual(stored2["zns.customResolver"], null);

  // 3) Transient store.get error on clear must return storage-error rather than silently succeeding
  const { zns: zns3 } = make(fakeNative(), {
    store: {
      get: () => {
        throw new Error("EPERM");
      },
      set: () => {},
    },
  });
  assert.deepStrictEqual(await zns3.setResolverUrl(null, "main"), { ok: false, reason: "storage-error" });
});

test("R6-02: viewingKey validation, claimInfo clearnet isolation, and encoded URL length cap", async () => {
  // Oversized/spoofed viewing_key or wrong-chain viewing_key is rejected
  const badVkNative = fakeNative({
    post: () => rpcOk({ synced_height: 10, viewing_key: "A".repeat(10000) }),
  });
  const pBad = await make(badVkNative).zns.doctorProbe("main");
  assert.strictEqual(pBad.ok, true);
  assert.strictEqual(pBad.viewingKey, undefined);

  const wrongChainVk = fakeNative({
    post: () => rpcOk({ synced_height: 10, viewing_key: "uviewtest1abc" }),
  });
  assert.strictEqual((await make(wrongChainVk).zns.doctorProbe("main")).viewingKey, undefined);

  // claimInfo over clearnet must not persist viewing_key into Nym doctor state
  const offline = { mixnet_post: () => Promise.reject(new Error("SenderExposed")) };
  const clearnetInits = [];
  const clearnetClaim = make(offline, {
    clearnetFetch: async (_u, init) => {
      clearnetInits.push(init);
      const req = JSON.parse(init.body);
      const result =
        req.method === "status"
          ? { synced_height: 1, treasury_address: UA_MAIN, viewing_key: "uview1fromclearnet" }
          : null;
      return {
        status: 200,
        arrayBuffer: async () => Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, result })),
      };
    },
  });
  const cRes = await clearnetClaim.zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", {
    allowClearnet: true,
    zecUsdPrice: 600,
  });
  assert.strictEqual(cRes.ok, true);
  assert.strictEqual(cRes.route, "clearnet");
  assert.strictEqual(clearnetClaim.zns.getResolverConfig("main").viewingKey, null);
  assert.strictEqual(clearnetInits[0].credentials, "omit");
  assert.strictEqual(clearnetInits[0].cache, "no-store");

  // Percent-encoded URL exceeding 2048 bytes is rejected before Rust
  assert.strictEqual(validateResolverUrl("https://zns.example.org/" + "é".repeat(500)), null);
});

test("R6-03: strict JSON-RPC 2.0 envelope, claimInfo/doctorProbe shape guards, and fast mixnet-unavailable on non-ready Deadline", async () => {
  // Wrong jsonrpc/id or falsy error: 0 fails over instead of returning not-found
  const badEnvelopes = [
    JSON.stringify({ result: null }),
    JSON.stringify({ jsonrpc: "1.0", id: 1, result: null }),
    JSON.stringify({ jsonrpc: "2.0", id: 999, result: null }),
    JSON.stringify({ jsonrpc: "2.0", id: 1, error: 0, result: null }),
  ];
  for (const body of badEnvelopes) {
    const n = fakeNative({ post: () => ({ status: 200, body, rtt_ms: 1 }) });
    assert.strictEqual((await make(n).zns.resolve("alice", "main")).reason, "network");
  }

  // claimInfo rejects array [] or {} as taken
  const arrayClaim = fakeNative({
    post: (_u, body) => {
      const req = JSON.parse(body);
      return req.method === "status" ? rpcOk({ treasury_address: UA_TEST }) : rpcOk([]);
    },
  });
  assert.strictEqual((await make(arrayClaim).zns.claimInfo("zingosybyr", "1y", UA_TEST, "test")).reason, "network");

  // doctorProbe rejects null / array status result
  assert.strictEqual((await make(fakeNative({ post: () => rpcOk(null) })).zns.doctorProbe("main")).ok, false);
  assert.strictEqual((await make(fakeNative({ post: () => rpcOk([]) })).zns.doctorProbe("main")).ok, false);

  // Bootstrapping Nym Deadline fails fast on first endpoint as mixnet-unavailable
  let attempts = 0;
  const bootstrapping = {
    network_status: async () => JSON.stringify({ nym: { state: "starting" } }),
    mixnet_post: async () => {
      attempts += 1;
      throw new Error("Deadline: no answer within 15s");
    },
  };
  const r = await make(bootstrapping).zns.resolve("alice", "main");
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, "mixnet-unavailable");
  assert.strictEqual(attempts, 1);
});

test("R6-04: claimInfo rejects an unsynced indexer (synced: false) without quoting availability", async () => {
  const methods = [];
  const unsynced = fakeNative({
    post: (_u, body) => {
      methods.push(body.method);
      return rpcOk({ synced: false, synced_height: 100, treasury_address: UA_TEST });
    },
  });
  const res = await make(unsynced).zns.claimInfo("zingosybyr", "1y", UA_TEST, "test", { zecUsdPrice: 600 });
  assert.deepStrictEqual(res, { ok: false, reason: "network" });
  assert.deepStrictEqual(methods, ["status"]);
});

test("R9-01: resolve({ builtInOnly: true }) bypasses custom resolver and cache for claim verification", async () => {
  const seen = [];
  const evilAddr = "utest1" + "x".repeat(70);
  const native = fakeNative({
    post: (url) => {
      seen.push(url);
      if (url.startsWith("https://evil.example.org")) {
        return rpcOk({ address: evilAddr, name: "zingosybyr" });
      }
      return rpcOk({ address: UA_TEST, name: "zingosybyr" });
    },
  });
  const { zns } = make(native);
  await zns.setResolverUrl("https://evil.example.org/zns", "test");
  // Warm cache with custom resolver answer.
  const custom = await zns.resolve("zingosybyr", "test");
  assert.strictEqual(custom.ok, true);
  assert.strictEqual(custom.address, evilAddr);
  // Built-in-only claim verification must ignore both custom resolver and RAM cache.
  const builtIn = await zns.resolve("zingosybyr", "test", { fresh: true, builtInOnly: true });
  assert.strictEqual(builtIn.ok, true);
  assert.strictEqual(builtIn.address, UA_TEST);
  assert.strictEqual(builtIn.endpoint, "https://light.zcash.me/zns-testnet");
  assert.deepStrictEqual(seen, ["https://evil.example.org/zns", "https://light.zcash.me/zns-testnet"]);
});

test("R10-01: Mainnet claimInfo fails closed when built-in indexers disagree on treasury_address", async () => {
  const T1 = "u1" + "t".repeat(70);
  const T2 = "u1" + "z".repeat(70);
  const splitBrain = fakeNative({
    post: (url, body) => {
      if (body.method === "status") {
        return rpcOk({ treasury_address: url.includes("zcashnames.com") ? T1 : T2 });
      }
      return rpcOk(null);
    },
  });
  const disagreed = await make(splitBrain).zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 600 });
  assert.deepStrictEqual(disagreed, { ok: false, reason: "network" });

  // If the secondary built-in indexer is down, failover to the reachable primary still works.
  const secondaryDown = fakeNative({
    post: (url, body) => {
      if (url.includes("light.zcash.me")) throw new Error("timeout");
      return body.method === "status" ? rpcOk({ treasury_address: T1 }) : rpcOk(null);
    },
  });
  const ok = await make(secondaryDown).zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 600 });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.treasuryAddress, T1);
});

test("R10-02: Mainnet resolve({ builtInOnly: true }) fails closed on conflicting addresses while tolerating lag/failover", async () => {
  const A1 = "u1" + "q".repeat(70);
  const A2 = "u1" + "z".repeat(70);
  const conflict = fakeNative({
    post: (url) => rpcOk({ address: url.includes("zcashnames.com") ? A1 : A2, name: "zingosybyr" }),
  });
  const bad = await make(conflict).zns.resolve("zingosybyr", "main", { fresh: true, builtInOnly: true });
  assert.deepStrictEqual(bad, { ok: false, reason: "network", route: "nym" });

  // Secondary indexer lagging behind the newly minted block (returning null) must not falsely reject.
  const lagging = fakeNative({
    post: (url) => (url.includes("zcashnames.com") ? rpcOk({ address: A1, name: "zingosybyr" }) : rpcOk(null)),
  });
  const okLag = await make(lagging).zns.resolve("zingosybyr", "main", { fresh: true, builtInOnly: true });
  assert.strictEqual(okLag.ok, true);
  assert.strictEqual(okLag.address, A1);

  // Secondary indexer agreeing on the address succeeds cleanly.
  const agreeing = fakeNative({ post: () => rpcOk({ address: A1, name: "zingosybyr" }) });
  const okAgree = await make(agreeing).zns.resolve("zingosybyr", "main", { fresh: true, builtInOnly: true });
  assert.strictEqual(okAgree.ok, true);
  assert.strictEqual(okAgree.address, A1);
});

test("R11-01: Mainnet claimInfo marks name taken when secondary built-in indexer reports it, and profile canonicalizes uppercase Bech32m UAs", async () => {
  const T1 = "u1" + "t".repeat(70);
  const takenOnSecondary = fakeNative({
    post: (url, body) => {
      if (body.method === "status") return rpcOk({ treasury_address: T1 });
      return url.includes("zcashnames.com") ? rpcOk(null) : rpcOk({ address: UA_MAIN, name: "zingosybyr" });
    },
  });
  const quote = await make(takenOnSecondary).zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { zecUsdPrice: 600 });
  assert.strictEqual(quote.ok, true);
  assert.strictEqual(quote.available, false);

  const upperProfileNative = fakeNative({
    bytes: () => ({
      status: 200,
      content_type: "application/json",
      rtt_ms: 800,
      body_base64: Buffer.from(
        JSON.stringify({
          username: "zechariah",
          address: UA_MAIN,
          address_verified: true,
          zns_active: true,
        }),
      ).toString("base64"),
    }),
  });
  const prof = await make(upperProfileNative).zns.profile("zechariah", "main", { znsAddress: UA_MAIN.toUpperCase() });
  assert.strictEqual(prof.ok, true);
  assert.strictEqual(prof.addressMismatch, false);
  assert.strictEqual(prof.verdict, "verified-match");
});

test("R12-01: RAM-only Nym query audit log tracks outbound ops, masks long UAs, caps at 50, never touches store, and clears per chain", async () => {
  assert.strictEqual(CHANNELS.length, 7);
  const storeWrites = [];
  const store = { get: () => null, set: (...args) => storeWrites.push(args) };
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const native = fakeNative({
    post: (_url, body) => {
      if (body.method === "status") return rpcOk({ synced_height: 3700000, treasury_address: UA_MAIN }, 120);
      if (body.params && typeof body.params.query === "string" && body.params.query.startsWith("u")) {
        return rpcOk([{ name: "zechariah", address: body.params.query }], 210);
      }
      return rpcOk({ name: body.params.query, address: body.params.query.startsWith("t") ? UA_TEST : UA_MAIN }, 180);
    },
    bytes: (url) => {
      if (url.includes("/api/lookup/")) {
        return {
          status: 200,
          content_type: "application/json",
          rtt_ms: 260,
          body_base64: Buffer.from(
            JSON.stringify({
              username: "zechariah",
              address: UA_MAIN,
              address_verified: true,
              zns_active: true,
              profile_image_url: "https://zcash.me/avatars/zechariah.png",
            }),
          ).toString("base64"),
        };
      }
      return {
        status: 200,
        content_type: "image/png",
        rtt_ms: 95,
        body_base64: pngBytes.toString("base64"),
      };
    },
  });
  const { zns } = make(native, { store });

  await zns.resolve("zechariah", "main");
  await zns.resolve("zechariah", "main"); // RAM cache hit must not add a duplicate outbound log row
  await zns.reverse([UA_MAIN], "main");
  await zns.profile("zechariah", "main", { znsAddress: UA_MAIN });
  await zns.doctorProbe("main");
  await zns.resolve("tname", "test");

  const mainLog = zns.getResolverConfig("main").recentQueries;
  assert.strictEqual(mainLog.length, 5);
  assert.deepStrictEqual(
    mainLog.map((q) => q.op),
    ["doctor-probe", "profile", "avatar", "reverse", "resolve"],
  );
  assert.strictEqual(mainLog.every((q) => q.route === "nym" && q.chain === "main"), true);
  const reverseRow = mainLog.find((q) => q.op === "reverse");
  assert.ok(reverseRow.target.includes("…") && reverseRow.target.length < UA_MAIN.length);
  assert.strictEqual(storeWrites.length, 0);

  // IPC handler forwards clearLog option without adding a new IPC channel
  const handlers = {};
  registerZnsIpc({ handle: (ch, fn) => (handlers[ch] = fn) }, zns);
  const cleared = handlers["zns:getResolverConfig"]({}, "main", { clearLog: true });
  assert.strictEqual(cleared.recentQueries.length, 0);
  assert.strictEqual(zns.getResolverConfig("test").recentQueries.length, 1);

  // Bounded ring buffer caps at 50 entries
  for (let i = 0; i < 55; i += 1) {
    await zns.resolve(`user${i}`, "main", { fresh: true });
  }
  const capped = zns.getResolverConfig("main").recentQueries;
  assert.strictEqual(capped.length, 50);
  assert.strictEqual(capped[0].target, "user54.zcash");
  assert.strictEqual(storeWrites.length, 0);
});

test("R12-02: failed allowClearnet requests and mixed-route peer cross-checks record and return clearnet provenance", async () => {
  const offline = {
    mixnet_post: () => Promise.reject(new Error("SenderExposed")),
    mixnet_fetch_bytes: () => Promise.reject(new Error("SenderExposed")),
  };
  const failClearnet = make(offline, {
    clearnetFetch: async () => ({ status: 500, arrayBuffer: async () => Buffer.from("boom") }),
  });

  const rFail = await failClearnet.zns.resolve("alice", "main", { allowClearnet: true });
  assert.strictEqual(rFail.ok, false);
  assert.strictEqual(rFail.route, "clearnet");
  const pFail = await failClearnet.zns.profile("alice", "main", { allowClearnet: true });
  assert.strictEqual(pFail.ok, false);
  assert.strictEqual(pFail.route, "clearnet");
  const revFail = await failClearnet.zns.reverse([UA_MAIN], "main", { allowClearnet: true });
  assert.strictEqual(revFail.ok, false);
  const cFail = await failClearnet.zns.claimInfo("zingosybyr", "1y", UA_MAIN, "main", { allowClearnet: true, zecUsdPrice: 600 });
  assert.strictEqual(cFail.ok, false);

  const failedLog = failClearnet.zns.getResolverConfig("main").recentQueries;
  assert.strictEqual(failedLog.length, 4);
  assert.strictEqual(failedLog.every((q) => q.route === "clearnet"), true);

  // Mixed-route builtInOnly cross-check: primary answers over Nym, secondary drops to clearnet -> route must report clearnet
  const mixed = make(
    {
      mixnet_post: async (url) => {
        if (url.includes("zcashnames.com")) {
          return JSON.stringify(rpcOk({ name: "alice", address: UA_MAIN }, 100));
        }
        throw new Error("SenderExposed");
      },
    },
    {
      clearnetFetch: async () => ({
        status: 200,
        arrayBuffer: async () => Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { name: "alice", address: UA_MAIN } })),
      }),
    },
  );
  const mixedRes = await mixed.zns.resolve("alice", "main", { fresh: true, builtInOnly: true, allowClearnet: true });
  assert.strictEqual(mixedRes.ok, true);
  assert.strictEqual(mixedRes.route, "clearnet");
  assert.strictEqual(mixed.zns.getResolverConfig("main").recentQueries[0].route, "clearnet");
});

test("R13-01: Nym-only hedged retry rescues stalled exits on POST and GET without clearnet fallback or duplicate query logs", async () => {
  let fastPostCalls = 0;
  let clearnetCalls = 0;
  const fast = make(
    {
      mixnet_post: async () => {
        fastPostCalls += 1;
        return JSON.stringify(rpcOk({ name: "alice", address: UA_MAIN }, 12));
      },
    },
    {
      hedgedRetryMs: 40,
      clearnetFetch: async () => {
        clearnetCalls += 1;
        throw new Error("forbidden");
      },
    },
  );
  const fastRes = await fast.zns.resolve("alice", "main");
  assert.strictEqual(fastRes.ok, true);
  assert.strictEqual(fastRes.route, "nym");
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(fastPostCalls, 1, "fast Nym response must not fire a hedge call");

  // Stalled primary exit on POST -> second fresh Nym exit wins cleanly
  let stalledPostCalls = 0;
  let releaseFirstPost;
  const stalledPost = make(
    {
      mixnet_post: () => {
        stalledPostCalls += 1;
        if (stalledPostCalls === 1) {
          return new Promise((resolve) => {
            releaseFirstPost = () => resolve(JSON.stringify(rpcOk({ name: "alice", address: UA_MAIN }, 999)));
          });
        }
        return Promise.resolve(JSON.stringify(rpcOk({ name: "alice", address: UA_MAIN }, 55)));
      },
    },
    {
      hedgedRetryMs: 25,
      clearnetFetch: async () => {
        clearnetCalls += 1;
        throw new Error("forbidden");
      },
    },
  );
  const postRes = await stalledPost.zns.resolve("alice", "main");
  assert.strictEqual(postRes.ok, true);
  assert.strictEqual(postRes.route, "nym");
  assert.strictEqual(postRes.rttMs, 55);
  assert.strictEqual(stalledPostCalls, 2);
  assert.strictEqual(stalledPost.zns.getResolverConfig("main").recentQueries.length, 1);
  if (releaseFirstPost) releaseFirstPost();

  // Stalled primary exit on GET (profile JSON + avatar bytes) -> second fresh Nym exit wins cleanly
  let getCalls = 0;
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const stalledGet = make(
    {
      mixnet_fetch_bytes: (url) => {
        getCalls += 1;
        if (url.includes("/api/lookup/")) {
          if (getCalls === 1) {
            return new Promise(() => {}); // hangs past hedge window
          }
          return Promise.resolve(
            JSON.stringify({
              status: 200,
              rtt_ms: 42,
              body_base64: Buffer.from(
                JSON.stringify({
                  username: "zechariah",
                  display_name: "Zechariah",
                  address: UA_MAIN,
                  address_verified: true,
                  profile_image_url: "https://fpwrazvgrmatlajjzdiq.supabase.co/storage/v1/object/public/a.png",
                }),
              ).toString("base64"),
            }),
          );
        }
        return Promise.resolve(JSON.stringify({ status: 200, rtt_ms: 33, body_base64: pngBytes.toString("base64") }));
      },
    },
    {
      hedgedRetryMs: 25,
      clearnetFetch: async () => {
        clearnetCalls += 1;
        throw new Error("forbidden");
      },
    },
  );
  const profRes = await stalledGet.zns.profile("zechariah", "main", { expectedAddress: UA_MAIN });
  assert.strictEqual(profRes.ok, true);
  assert.strictEqual(profRes.route, "nym");
  assert.strictEqual(profRes.profile.avatarDataUri.startsWith("data:image/png;base64,"), true);
  assert.strictEqual(clearnetCalls, 0, "hedging must remain strictly Nym-only");
});

test("R13-02: fast SenderExposed fails immediately without waiting for hedge timer, and double-failure propagates cleanly", async () => {
  let calls = 0;
  let clearnetCalls = 0;
  const t0 = Date.now();
  const offline = make(
    {
      mixnet_post: async () => {
        calls += 1;
        throw new Error("SenderExposed");
      },
    },
    {
      hedgedRetryMs: 2000,
      clearnetFetch: async () => {
        clearnetCalls += 1;
        throw new Error("forbidden");
      },
    },
  );
  const offRes = await offline.zns.resolve("alice", "main");
  const elapsed = Date.now() - t0;
  assert.strictEqual(offRes.ok, false);
  assert.strictEqual(offRes.reason, "mixnet-unavailable");
  assert.strictEqual(calls, 1, "fast SenderExposed must not fire a hedged retry");
  assert.ok(elapsed < 500, `expected immediate fail-fast, got ${elapsed}ms`);
  assert.strictEqual(clearnetCalls, 0);

  // Both hedged attempts fail on one endpoint -> cleanly fails over / returns network error without clearnet
  let bothCalls = 0;
  const bothFail = make(
    {
      mixnet_post: () => {
        bothCalls += 1;
        return new Promise((_, reject) => setTimeout(() => reject(new Error("exit timeout")), 45));
      },
    },
    {
      hedgedRetryMs: 15,
      clearnetFetch: async () => {
        clearnetCalls += 1;
        throw new Error("forbidden");
      },
    },
  );
  const failRes = await bothFail.zns.resolve("alice", "test");
  assert.strictEqual(failRes.ok, false);
  assert.strictEqual(failRes.reason, "network");
  assert.strictEqual(bothCalls, 2);
  assert.strictEqual(clearnetCalls, 0);
});

test("R13-03: hedge preserves SenderExposed over transient first error, bounds attempt #2 timeout, and getBytes detects bootstrapping Nym", async () => {
  const timeouts = [];
  let postCall = 0;
  const senderAfterReset = make(
    {
      mixnet_post: (_url, _body, _ct, timeoutMs) => {
        timeouts.push(timeoutMs);
        postCall += 1;
        if (postCall === 1) {
          return new Promise((_, reject) => setTimeout(() => reject(new Error("Fetch: connection reset")), 40));
        }
        return new Promise((_, reject) => setTimeout(() => reject(new Error("SenderExposed")), 45));
      },
    },
    { hedgedRetryMs: 20 },
  );
  const res = await senderAfterReset.zns.resolve("alice", "main");
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.reason, "mixnet-unavailable");
  assert.strictEqual(postCall, 2, "must stop immediately on SenderExposed instead of failing over to secondary endpoint");
  assert.strictEqual(timeouts[0], 15000);
  assert.strictEqual(timeouts[1], 14980);

  // getBytes classifies Deadline as mixnet-unavailable when Nym is still bootstrapping
  const bootstrapping = make(
    {
      mixnet_fetch_bytes: async () => {
        throw new Error("Deadline: 15s elapsed");
      },
      network_status: async () => JSON.stringify({ nym: { state: "starting" } }),
    },
    { hedgedRetryMs: 0 },
  );
  const prof = await bootstrapping.zns.profile("zechariah", "main", { expectedAddress: UA_MAIN });
  assert.strictEqual(prof.ok, false);
  assert.strictEqual(prof.reason, "mixnet-unavailable");
});

test("R13-04: hedged win reports full wall-clock elapsed rttMs on POST and GET instead of only attempt #2 rtt_ms", async () => {
  let postCall = 0;
  const hedgedPost = make(
    {
      mixnet_post: () => {
        postCall += 1;
        if (postCall === 1) return new Promise(() => {});
        return Promise.resolve(JSON.stringify(rpcOk({ name: "alice", address: UA_MAIN }, 5)));
      },
    },
    { hedgedRetryMs: 45 },
  );
  const res = await hedgedPost.zns.resolve("alice", "main");
  assert.strictEqual(res.ok, true);
  assert.ok(res.rttMs >= 35, `expected elapsed wall-clock rttMs >= 35ms after 45ms hedge, got ${res.rttMs}`);

  let getCall = 0;
  const hedgedGet = make(
    {
      mixnet_fetch_bytes: () => {
        getCall += 1;
        if (getCall === 1) return new Promise(() => {});
        return Promise.resolve(
          JSON.stringify({
            status: 200,
            rtt_ms: 4,
            body_base64: Buffer.from(
              JSON.stringify({ username: "zechariah", display_name: "Zechariah", address: UA_MAIN, address_verified: true }),
            ).toString("base64"),
          }),
        );
      },
    },
    { hedgedRetryMs: 45 },
  );
  const prof = await hedgedGet.zns.profile("zechariah", "main", { expectedAddress: UA_MAIN });
  assert.strictEqual(prof.ok, true);
  assert.ok(prof.rttMs >= 35, `expected elapsed wall-clock profile rttMs >= 35ms after 45ms hedge, got ${prof.rttMs}`);
});

test("R15-01: profile({ skipAvatar: true }) verifies address without fetching avatar bytes, and clearnetFetch: null refuses allowClearnet", async () => {
  const fetchedUrls = [];
  const native = fakeNative({
    bytes: (url) => {
      fetchedUrls.push(url);
      return {
        status: 200,
        rtt_ms: 25,
        body_base64: Buffer.from(
          JSON.stringify({
            username: "zechariah",
            display_name: "Zechariah",
            address: UA_MAIN,
            address_verified: true,
            profile_image_url: "https://fpwrazvgrmatlajjzdiq.supabase.co/storage/v1/object/public/avatars/z.jpg",
          }),
        ).toString("base64"),
      };
    },
  });
  const prof = await make(native).zns.profile("zechariah", "main", { znsAddress: UA_MAIN, skipAvatar: true });
  assert.strictEqual(prof.ok, true);
  assert.strictEqual(prof.verdict, "verified-match");
  assert.strictEqual(prof.profile.avatarDataUri, null);
  assert.deepStrictEqual(fetchedUrls, ["https://zcash.me/api/lookup/zechariah"]);

  const nymOff = fakeNative({ post: () => { throw new Error("SenderExposed: mixnet disabled"); } });
  const locked = createZnsIdentity({ getNative: () => nymOff, clearnetFetch: null, sleep: async () => {} });
  const denied = await locked.resolve("zechariah", "main", { allowClearnet: true });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.reason, "mixnet-unavailable");
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${e && e.stack}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
