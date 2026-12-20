# Security advisory: `zcashname-sdk@0.12.0` Merkle proof verification

- **Package:** `zcashname-sdk@0.12.0` (npm), source `zcashme/ZNS`, `sdk/typescript/src/zns.ts`
- **Artifact checked:** `zcashname-sdk-0.12.0.tgz`, sha1 `e6023c9bc297d9cf5eeaeb576758c30a9c7df408` (matching the `yarn.lock` `resolved` URL fragment in Zingo Sybyr; `yarn.lock` `integrity` holds the tarball SHA-512)
- **Code read:** `dist/zns.cjs` (the published build). The upstream `.ts` source was not available to us, so the patch below is written against that build and its `.d.ts`
- **Reporter:** Zingo Sybyr team
- **Status:** mitigated in Zingo Sybyr (`public/znsIdentity.js`, `defaultVerifyProof`); prepared for coordinated handoff to the ZNS maintainers at Zcash Build Weekend Kazakhstan

All results below come from running the published 0.12.0 build under Node 22. Nothing here depends on a live indexer.

## Summary

The docs for `ZNS.verifyProof()` say that a passing proof means the indexer "cannot have lied about this specific name without also committing to a globally forged root". In 0.12.0 this is not true. An indexer that holds the honest root can make `verifyProof()` return `true` for a different name than the one the client asked for. The function also accepts proofs whose `index`, `root` and `path` are not in canonical form. Separately, `isValidUnifiedAddress()` only checks the prefix of the address.

| ID | Severity (our assessment) | Function | Problem |
|---|---|---|---|
| ZNS-01 | High | `resolveNameWithProof`, `verifyProof` | The registration is not checked against the name that was queried |
| ZNS-02 | Medium | `verifyProof` | `proof.index` is not validated: high bits are ignored, and negative, fractional, string and `null` values are accepted. `leafCount` is never used |
| ZNS-03 | Low | `verifyProof` / `hexToBytes` | `root` and `path` can be non-hex, carry a `0x` prefix, or have any byte length |
| ZNS-04 | Low | `verifyProof` | Malformed input throws instead of returning `false`. `nonce` is not range-checked, so `-1` and `2^64-1` hash to the same leaf |
| ZNS-05 | Low | `isValidUnifiedAddress` | Any string that starts with `u1` or `utest1` passes, so `prepareClaim`, `prepareUpdate` and `prepareBuy` produce memos that the SDK's own `validatePayload()` rejects |
| ZNS-06 | Low | `buildZcashUri`, `listCommission` | Some amounts come out in exponent notation or with more than 8 decimals, which ZIP-321 does not allow |
| ZNS-07 | Info | `verifyEd25519` | Bad base64 makes `verifySignature`, `verifyRegistration` and `verifyListing` throw instead of returning `false` |

## Details

### ZNS-01: no binding to the queried name

`resolveNameWithProof(name)` normalizes `name` and sends it to the indexer, but it never checks that the returned `reg.name` equals the normalized query. `verifyProof(reg)` hashes whatever `reg.name` the indexer sent, and it has no parameter for the expected name.

An indexer asked for `alice` can return Bob's real registration together with Bob's real path to the real root. `verifyProof()` returns `true`, and cross-checking `proof.root` against an honest second indexer also passes, because the root really is honest. The client then pays Bob's address under the label `alice`. This is the case the documented trust model says the proof rules out.

### ZNS-02: `index` is only partly checked

```js
let idx = reg.proof.index;
for (const siblingHex of reg.proof.path) {
  h = idx % 2 === 0 ? this.hashInternal(h, sibling) : this.hashInternal(sibling, h);
  idx = Math.floor(idx / 2);
}
```

The fold reads only the low `path.length` bits of `index`, and nothing rejects the bits that remain. For a tree of depth `d`, every index `i + k·2^d` verifies. With `d = 1`, the values `0`, `2`, `2^40` and `2^60` all verify, and so do `-2`, `"0"`, `null` and `0.5`. A proof with an empty `path` and `root = hashLeaf(reg)` verifies for any `index`. `proof.leafCount` is part of the type but is never compared with `index`. As a result, the position of a leaf is not bound by the proof. Any caller that uses `index` as a leaf id, or checks it against `leafCount`, gets a value the indexer chose.

### ZNS-03: non-canonical hex

`hexToBytes` decodes each byte with `parseInt(pair, 16)`. Because of that:

- `"zz"` decodes to `0x00` (NaN is stored as 0 in a `Uint8Array`).
- `"dg"` decodes to `0x0d` (parseInt stops at the first non-hex character).
- A `0x` prefix is stripped.

No byte length is enforced, so a 1-byte sibling verifies. One root therefore has many string forms that all verify. A caller that compares or caches roots as strings across indexers will not match them reliably.

### ZNS-04: throws, and nonce wraps

`verifyProof({ ...reg, nonce: 1.5 })` throws `RangeError` from `BigInt`, and a missing `proof` throws `TypeError`. A caller that writes `if (!zns.verifyProof(r))` without a `try` crashes on hostile input instead of rejecting it. `u64BE` uses `setBigUint64`, which wraps modulo 2^64, so `nonce: -1` and `nonce: 2^64-1` give the same leaf.

### ZNS-05: unified address check is a prefix check

```js
if (address.startsWith("utest1")) return true;
if (address.startsWith("u1")) return true;
try { const decoded = bech32m.decode(address); ... }
```

The `bech32m` branch never runs for `u1…` or `utest1…` strings. If it did run, it would reject every real UA, because `bech32m.decode` has a default length limit of 90 characters. The registry addresses in `NETWORKS` throw `Exceeds length limit`.

As a result, `isValidUnifiedAddress("u1")` and `isValidUnifiedAddress("u1x:12345")` both return `true`. `prepareClaim("alice", "u1x:12345", cost)` builds the payload `CLAIM:alice:u1x:12345` and the memo `ZNS:CLAIM:alice:u1x:12345:<sig>`. The SDK's own `validatePayload()` rejects that payload (`valid: false`). `bech32m.decode(address, 1023)` accepts both registry UAs and rejects these inputs.

### ZNS-06: ZIP-321 amounts

`buildZcashUri` writes `amountZats / 1e8` with JavaScript number formatting:

- `5` zats becomes `amount=5e-8`.
- `listCommission({ tiers: [1234567] })` returns `123456.70000000001`, and the URI gets `amount=0.0012345670000000002`.

ZIP-321 allows neither form. Scientific notation affects any amount under 100 zats (even multiples of 10, e.g. `tiers: [100]` -> `amount=1e-7`); `>8`-decimal commissions occur when the lowest pricing tier is not a multiple of 10 zats. We did not check the live tiers.

### ZNS-07: signature helpers throw on bad base64

`decodeBase64` runs outside the `try` in `verifyEd25519`, so `verifySignature("x", "!!!", "AAAA")` rejects with `InvalidCharacterError` instead of resolving to `false`.

### Note (not a vulnerability)

`normalizeName` lowercases non-ASCII input before it applies `NAME_RE`. For example, `"\u212Aate"` (KELVIN SIGN) becomes `"kate"`, and `"\uFEFFalice\u00A0"` becomes `"alice"`. Wallets that show the raw input next to the resolved name may want to reject non-ASCII input before calling the SDK. Zingo Sybyr already does this.

## Offline reproduction

Run this from the Zingo Sybyr repository root after `yarn install`. It needs no network access and no native addon.

```js
const { ZNS } = require("zcashname-sdk"), { createZnsIdentity } = require("./public/znsIdentity");
const zns = new ZNS({ network: "mainnet" }), hex = (b) => Buffer.from(b).toString("hex");
const ua = (c) => "u1" + c.repeat(70);
const alice = { name: "alice", address: ua("q"), nonce: 0, lastAction: "CLAIM" };
const bob = { name: "bob", address: ua("p"), nonce: 0, lastAction: "CLAIM" };
const root = hex(zns.hashInternal(zns.hashLeaf(alice), zns.hashLeaf(bob)));
const cases = { // what a hostile indexer returns for resolveNameWithProof("alice")
  "bob's leaf for alice": { ...bob, proof: { index: 1, path: [hex(zns.hashLeaf(alice))], root } },
  "index 2^40 (high bits dropped)": { ...alice, proof: { index: 2 ** 40, path: [hex(zns.hashLeaf(bob))], root } },
  "non-hex root (\"0d\" -> \"dg\")": { ...alice, proof: { index: 0, path: [hex(zns.hashLeaf(bob))], root: root.replace(/0([0-9a-f])(?=(?:[0-9a-f]{2})*$)/, "$1g") } },
};
for (const [label, reg] of Object.entries(cases)) {
  const wire = { name: reg.name, address: reg.address, nonce: 0, last_action: "CLAIM", proof: reg.proof };
  const native = { mixnet_post: async () => JSON.stringify({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: wire }), rtt_ms: 1 }) };
  createZnsIdentity({ getNative: () => native, sleep: async () => {} }).resolve("alice", "main")
    .then((r) => console.log(`${label.padEnd(32)} sdk.verifyProof=${zns.verifyProof(reg)}  sybyr=${r.ok && r.proofVerified ? "ACCEPT" : "REJECT"}`));
}
```

Output:

```
bob's leaf for alice             sdk.verifyProof=true  sybyr=REJECT
index 2^40 (high bits dropped)   sdk.verifyProof=true  sybyr=REJECT
non-hex root ("0d" -> "dg")      sdk.verifyProof=true  sybyr=REJECT
```

## Proposed upstream patch (`sdk/typescript/src/zns.ts`)

This patch is written against the published 0.12.0 build. Hunk positions may need to be regenerated against `zcashme/ZNS` main.

`expectedName` is optional, so existing callers keep compiling. We applied the same edits to a copy of `dist/zns.cjs` and checked them:

- The valid two-leaf proof (both leaves) and the valid single-leaf proof still return `true`, and so do both `NETWORKS` registry UAs.
- Every malformed case above now returns `false` instead of `true` or a throw, including `isValidUnifiedAddress("u1")` and bad base64.

```diff
--- a/sdk/typescript/src/zns.ts
+++ b/sdk/typescript/src/zns.ts
@@ const NULL_BYTE = new Uint8Array([0]);
 const NULL_BYTE = new Uint8Array([0]);
+const HEX32_RE = /^[0-9a-fA-F]{64}$/;
+const MAX_PROOF_DEPTH = 64;
@@ function isValidUnifiedAddress(address: string): boolean {
   if (!address) return false;
-  if (address.startsWith("utest1")) return true;
-  if (address.startsWith("u1")) return true;
   try {
-    const decoded = bech32m.decode(address);
+    // UAs are longer than bech32's default 90-char limit.
+    const decoded = bech32m.decode(address, 1023);
     return decoded.prefix === "u" || decoded.prefix === "utest";
@@ async resolveNameWithProof(name: string): Promise<RegistrationWithProof | null> {
     const reg = normalizeApiResponse(raw) as RegistrationWithProof;
+    if (reg.name !== normalized) {
+      throw new Error(`Indexer returned a registration for a different name than "${normalized}".`);
+    }
     if (!reg.proof) {
@@ verifyProof(reg: RegistrationWithProof): boolean {
-  verifyProof(reg: RegistrationWithProof): boolean {
-    let h = this.hashLeaf(reg);
-    let idx = reg.proof.index;
-    for (const siblingHex of reg.proof.path) {
+  verifyProof(reg: RegistrationWithProof, expectedName?: string): boolean {
+    const proof = reg?.proof;
+    if (!proof || !Array.isArray(proof.path) || proof.path.length > MAX_PROOF_DEPTH) return false;
+    const { index, path, root, leafCount } = proof;
+    if (!Number.isSafeInteger(index) || index < 0) return false;
+    // The fold below reads only the low path.length bits of index.
+    if (BigInt(index) >> BigInt(path.length) !== 0n) return false;
+    if (Number.isSafeInteger(leafCount) && index >= leafCount) return false;
+    if (typeof root !== "string" || !HEX32_RE.test(root)) return false;
+    if (!path.every((s) => typeof s === "string" && HEX32_RE.test(s))) return false;
+    if (typeof reg.name !== "string" || !isValidName(reg.name)) return false;
+    if (expectedName !== undefined && reg.name !== normalizeName(expectedName)) return false;
+    if (typeof reg.address !== "string" || typeof reg.lastAction !== "string") return false;
+    if (!Number.isSafeInteger(reg.nonce) || reg.nonce < 0) return false;
+    let h = this.hashLeaf(reg);
+    let idx = index;
+    for (const siblingHex of path) {
       const sibling = hexToBytes(siblingHex);
       h = idx % 2 === 0 ? this.hashInternal(h, sibling) : this.hashInternal(sibling, h);
       idx = Math.floor(idx / 2);
     }
-    const claimed = hexToBytes(reg.proof.root);
+    const claimed = hexToBytes(root);
     return bytesEqual(h, claimed);
   }
@@ private async verifyEd25519(payload: string, signatureB64: string, pubkeyB64: string): Promise<boolean> {
-    const sigBytes = this.decodeBase64(signatureB64);
-    const pkBytes = this.decodeBase64(pubkeyB64);
-    if (sigBytes.length !== 64 || pkBytes.length !== 32) return false;
     try {
+      const sigBytes = this.decodeBase64(signatureB64);
+      const pkBytes = this.decodeBase64(pubkeyB64);
+      if (sigBytes.length !== 64 || pkBytes.length !== 32) return false;
       const message = new TextEncoder().encode(payload);
```

Notes for review:

- `MAX_PROOF_DEPTH = 64` covers any tree whose size fits in a JS safe integer.
- The `leafCount` check is skipped when the indexer omits `leafCount`, so older indexers keep working.
- ZNS-06 has no patch here. The fix depends on how the indexer rounds commission, which we could not see. We suggest that `listCommission` return integer zats, and that `buildZcashUri` format integer zats as a fixed 8-decimal string with the trailing zeros trimmed.
- For callers: pass the name you asked for, as in `zns.verifyProof(reg, name)`. Until a fixed release is out, also check `reg.name === normalizedQuery` before you use `reg.address`.

## How Zingo Sybyr handles this today

`public/znsIdentity.js` `defaultVerifyProof` runs these checks before it calls the SDK:

- the expected name;
- `Number.isSafeInteger` on `index` and `nonce`;
- 64-hex `root` and `path` entries, with `path.length <= 64`;
- `index >> path.length === 0`.

`resolve()` also rejects a response whose `name` differs from the query. A failed proof is never cached, and the renderer (`resolveZnsAlias`, `resolvePrivateName`) treats `proofVerified === false` as a failed lookup. Regression test: `AUDIT-R5` in `public/znsIdentity.test.js`.
