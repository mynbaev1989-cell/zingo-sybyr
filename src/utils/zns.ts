// Zcash Name Service (ZNS) — renderer-side client.
//
// All network calls run in the main process via "zns:*" IPC handlers routed
// through in-process Nym 4.0 (public/znsIdentity.js). The renderer cannot
// contact external hosts directly because:
//   - the production CSP forbids `connect-src` to external hosts
//   - cross-origin fetch from `file://` is blocked by CORS
//   - MAS / Flatpak sandboxes grant network at the app level (main process)
//
// This module keeps the public API stable (callers don't know about IPC) and
// adds an in-memory cache so a debounced UI doesn't hammer the indexer.

import { ServerChainNameEnum } from "../components/appstate";
import { ipcRenderer } from "../electronBridge";

// Names must be [a-z0-9]{1,63} per the ZNS protocol.
const ZNS_NAME_RE = /^[a-z0-9]{1,63}$/;

// The suffix is ours, not the protocol's: a registration is the bare name
// and the rules forbid a dot inside it, so the registry never sees
// ".zcash" or ".zec" and cannot tell them apart. What the suffix decides
// here is whether the user means a name at all, rather than a mistyped
// address.
//
// Which is why this list stays closed. Accepting any suffix would turn a
// fumbled address, a domain or half an email into a silent lookup of
// whoever owns its first label, and hand back a real address to send to.
// These two earn their place by being in circulation — .zcash from
// zcashnames itself, .zec from Edge, which hands out names in that form —
// so someone typing one is asking for a name. Nothing else is.
const ZNS_ALIAS_RE = /^([a-z0-9]{1,63})\.(?:zcash|zec)$/i;

const SPOOF_CHAR_RE = /[^\x20-\x7E]|[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/;
const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const INVISIBLE_CHAR_RE = /\p{Cf}|\p{Cc}|[\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180E\u2800\u3164\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
// Sub-word hair/thin/narrow spaces that NFKC/NFKD collapses to ASCII 0x20, letting `alice.z\u200Aec` slip past the suffix check.
const NARROW_SPACE_RE = /[\u2004-\u200A\u202F\u205F]/g;
const ZNS_CONFUSABLES: Record<string, string> = {
  // Cyrillic, Greek, Armenian & dot confusables that can disguise a .zcash / .zec suffix in untrusted URI labels.
  "\u0430": "a", // а
  "\u0435": "e", // е
  "\u0441": "c", // с
  "\u0437": "z", // з
  "\u0455": "s", // ѕ
  "\u04BB": "h", // һ
  "\u043D": "h", // н
  "\u03B1": "a", // α
  "\u03B5": "e", // ε
  "\u03B6": "z", // ζ
  "\u03B7": "h", // η (lowercased Greek capital Η)
  "\u03C2": "c", // ς
  "\u03F2": "c", // ϲ
  "\u0570": "h", // Armenian հ
  "\u2027": ".", // hyphenation point
  "\u0589": ".", // Armenian full stop
  "\u06D4": ".", // Arabic full stop
  "\uFF0E": ".", // fullwidth full stop
  "\u2024": ".", // one dot leader
  "\u3002": ".", // ideographic full stop
  "\u00B7": ".", // middle dot
  "\u2219": ".", // bullet operator
};

/** True when a recipient entry contains non-ASCII or invisible characters. */
export function detectSpoofRisk(value: string): boolean {
  return SPOOF_CHAR_RE.test(value);
}

/**
 * True when an untrusted label (e.g. a zcash: URI `label=` parameter) looks like
 * a `.zcash` or `.zec` ZNS handle, including bidi overrides, Cyrillic/Greek/Armenian
 * suffix homoglyphs, dot lookalikes, or invisible/format characters split inside the suffix.
 */
export function looksLikeZnsLabel(label: string): boolean {
  if (BIDI_CONTROL_RE.test(label)) return true;
  const normalized = label
    .replace(NARROW_SPACE_RE, "")
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(INVISIBLE_CHAR_RE, "")
    .replace(
      /[\u0430\u0435\u0441\u0437\u0455\u04BB\u043D\u03B1\u03B5\u03B6\u03B7\u03C2\u03F2\u0570\u2027\u0589\u06D4\uFF0E\u2024\u3002\u00B7\u2219]/g,
      (ch) => ZNS_CONFUSABLES[ch] ?? ch,
    );
  return /\.(?:zcash|zec)(?:\b|$)/i.test(normalized);
}

const BUILTIN_ZNS_ENDPOINTS = new Set([
  "https://main.zcashnames.com",
  "https://light.zcash.me/zns-mainnet",
  "https://light.zcash.me/zns-testnet",
]);

/** True when `endpoint` is one of Sybyr's built-in ZNS resolver URLs (trailing slash ignored). */
export function isBuiltinZnsEndpoint(endpoint?: string | null): boolean {
  if (!endpoint) return true;
  return BUILTIN_ZNS_ENDPOINTS.has(endpoint.trim().replace(/\/+$/, ""));
}

const CACHE_TTL_MS = 5 * 60 * 1000;
type CacheEntry = { address: string | null; endpoint?: string; expiresAt: number };
const cache: Map<string, CacheEntry> = new Map();

export type ZnsRoute = "nym" | "clearnet" | "cache";
export type ZnsTrustVerdict = "verified-match" | "zns-only" | "address-mismatch" | "clearnet-warning";

export type ZnsResolveResult =
  | { ok: true; address: string; route?: ZnsRoute; rttMs?: number; txid?: string; height?: number; expiresAt?: string; proofVerified?: boolean; endpoint?: string }
  | { ok: false; reason: "not-found" | "network" | "mixnet-unavailable" | "unsupported-chain" | "invalid-name"; route?: ZnsRoute };

export type ZcashMeProfile = {
  username: string;
  displayName: string | null;
  address: string;
  addressVerified: boolean;
  znsActive: boolean;
  isSuffixedClone: boolean;
  lastVerifiedAt: string | null;
  bio: string | null;
  location: string | null;
  avatarDataUri: string | null;
  links: Array<{ platform: string; label: string; url: string }>;
};

export type ZnsProfileResult =
  | { ok: true; profile: ZcashMeProfile; addressMismatch: boolean; verdict: ZnsTrustVerdict; route: ZnsRoute; rttMs: number }
  | { ok: false; reason: "not-found" | "mainnet-only" | "mixnet-unavailable" | "network" | "invalid-name"; route: ZnsRoute };

type ProfileCacheEntry = { result: Extract<ZnsProfileResult, { ok: true }>; expiresAt: number };
const profileCache: Map<string, ProfileCacheEntry> = new Map();
// Bumped by clearZnsRendererCache: an answer from a request started before a
// resolver change must not land in the freshly cleared cache.
let cacheGeneration = 0;

/** True if `s` looks like a ZNS alias (e.g. "alice.zcash" or "alice.zec"). */
export function isZnsAlias(s: string): boolean {
  if (detectSpoofRisk(s)) return false;
  return ZNS_ALIAS_RE.test(s.trim());
}

/** Strips the suffix; returns null if `s` is not a valid alias. */
export function extractZnsName(s: string): string | null {
  if (detectSpoofRisk(s)) return null;
  const m = s.trim().toLowerCase().match(ZNS_ALIAS_RE);
  return m ? m[1] : null;
}

/**
 * True when two strings name the same ZNS registration.
 *
 * The registry stores a bare label, so "pepe.zcash" and "pepe.zec" are one
 * name written two ways — and so are "Pepe.zcash" and "pepe.zcash". Comparing
 * the text as typed would file them as separate contacts that resolve to the
 * same address.
 */
export function isSameZnsAlias(a: string, b: string): boolean {
  const name = extractZnsName(a);
  return name !== null && name === extractZnsName(b);
}

/**
 * The label of a contact saved from a ZNS alias: the name the user gave it,
 * then the alias in parentheses, as in "Pepe (pepe.zec)".
 *
 * Written by the startup migration of contacts that stored the alias itself.
 * Contacts saved before `znsAlias` existed carry the name only here, and
 * `znsAliasInLabel` reads it back. Adding one that is already there changes
 * nothing.
 */
export function labelWithZnsAlias(label: string, alias: string): string {
  const trimmed = label.trim();
  const suffix = ` (${alias.trim().toLowerCase()})`;
  return trimmed.toLowerCase().endsWith(suffix.toLowerCase()) ? trimmed : `${trimmed}${suffix}`;
}

/**
 * The alias at the end of a label `labelWithZnsAlias` wrote, when the label
 * holds exactly one: "Pepe (pepe.zec)" gives "pepe.zec".
 */
export function znsAliasInLabel(label: string): string | null {
  const found = [...label.matchAll(/\(([a-z0-9]{1,63}\.(?:zcash|zec))\)/gi)];
  if (found.length !== 1 || !label.trim().endsWith(found[0][0])) return null;
  return found[0][1].toLowerCase();
}

/**
 * Resolve a name (or a full alias like "alice.zcash") to a UA via the
 * main-process IPC. `fresh` skips the cache: the lookup right before a payment
 * must see a change made a minute ago.
 */
export async function resolveZnsAlias(
  aliasOrName: string,
  chain: ServerChainNameEnum | "",
  { fresh = false, allowClearnet }: { fresh?: boolean; allowClearnet?: boolean } = {},
): Promise<ZnsResolveResult> {
  const bare = aliasOrName.includes(".") ? extractZnsName(aliasOrName) : aliasOrName.trim().toLowerCase();
  if (!bare || !ZNS_NAME_RE.test(bare) || detectSpoofRisk(aliasOrName)) return { ok: false, reason: "invalid-name" };

  const cacheKey = `${chain}:${bare}:clearnet-${allowClearnet === true}`;
  const cached = cache.get(cacheKey);
  if (!fresh && cached && cached.expiresAt > Date.now()) {
    return cached.address
      ? { ok: true, address: cached.address, route: "cache", ...(cached.endpoint ? { endpoint: cached.endpoint } : {}) }
      : { ok: false, reason: "not-found", route: "cache" };
  }

  const ipcOpts: { allowClearnet?: boolean; fresh?: boolean } = {};
  if (allowClearnet !== undefined) ipcOpts.allowClearnet = allowClearnet;
  if (fresh) ipcOpts.fresh = true;
  const generation = cacheGeneration;
  let result: ZnsResolveResult;
  try {
    result = await (Object.keys(ipcOpts).length === 0
      ? ipcRenderer.invoke("zns:resolve", bare, chain)
      : ipcRenderer.invoke("zns:resolve", bare, chain, ipcOpts));
  } catch {
    return { ok: false, reason: "network" };
  }
  if (!result) {
    return { ok: false, reason: "network" };
  }

  // Reject failed Merkle proofs rather than treating them as valid or caching them.
  if (result?.ok && result.proofVerified === false) {
    return { ok: false, reason: "network", route: result.route };
  }

  // Cache Nym resolutions and not-found answers, but NEVER clearnet answers
  // or transient network errors so route provenance stays honest.
  if (generation !== cacheGeneration) return result;
  if (result?.ok && result.route !== "clearnet") {
    cache.set(cacheKey, { address: result.address, endpoint: result.endpoint, expiresAt: Date.now() + CACHE_TTL_MS });
  } else if (result && !result.ok && result.reason === "not-found" && result.route !== "clearnet") {
    cache.set(cacheKey, { address: null, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  return result;
}

/**
 * Fetch the public Zcash.me profile through the main-process IPC. Renderer code
 * never makes a direct network request; the main process routes it over Nym.
 */
export async function lookupZcashMeProfile(
  aliasOrName: string,
  chain: ServerChainNameEnum | "",
  { znsAddress, fresh = false, skipAvatar = false }: { znsAddress?: string; fresh?: boolean; skipAvatar?: boolean } = {},
): Promise<ZnsProfileResult> {
  const bare = aliasOrName.includes(".")
    ? extractZnsName(aliasOrName)
    : aliasOrName.trim().toLowerCase();
  if (!bare || !ZNS_NAME_RE.test(bare) || detectSpoofRisk(aliasOrName)) {
    return { ok: false, reason: "invalid-name", route: "nym" };
  }
  if (chain !== ServerChainNameEnum.mainChainName) {
    return { ok: false, reason: "mainnet-only", route: "nym" };
  }

  const key = `${chain}:${bare}:${znsAddress ?? ""}`;
  const cached = profileCache.get(key);
  if (!fresh && cached && cached.expiresAt > Date.now()) {
    return { ...cached.result, route: "cache", rttMs: 0 };
  }

  const generation = cacheGeneration;
  try {
    const payload = skipAvatar ? { znsAddress, skipAvatar: true } : { znsAddress };
    const result = (await ipcRenderer.invoke("zns:profile", bare, chain, payload)) as ZnsProfileResult;
    if (!skipAvatar && result?.ok && result.route !== "clearnet" && generation === cacheGeneration) {
      profileCache.set(key, { result, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return result ?? { ok: false, reason: "network", route: "nym" };
  } catch {
    // A missing or unavailable IPC handler must never trigger a renderer fetch.
    return { ok: false, reason: "network", route: "nym" };
  }
}

/** Drop all renderer-side ZNS and profile cache entries (e.g. after changing resolver). */
export function clearZnsRendererCache(): void {
  cacheGeneration += 1;
  cache.clear();
  profileCache.clear();
}

/** Monotonic generation bumped on every resolver/cache reset (used to cancel stale refreshes). */
export function getZnsCacheGeneration(): number {
  return cacheGeneration;
}

export function _clearZnsProfileCacheForTests(): void {
  profileCache.clear();
}

/** Test-only: drop all cached entries. */
export function _clearZnsCacheForTests(): void {
  cache.clear();
}
