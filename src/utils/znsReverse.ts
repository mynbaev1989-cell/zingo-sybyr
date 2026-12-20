import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ContextApp } from "../context/ContextAppState";
import { ipcRenderer, native } from "../electronBridge";
import { canonicalZcashAddress } from "./spoofShield";

type Transfer = { type: string; address?: string };
type Route = "nym" | "cache" | "clearnet";
type Entry = { names: { name: string }[]; route: Route; rttMs: number };
type Batch = { ok: true; results: Record<string, Entry> } | { ok: false; reason: string };

export const validZnsName = (name: string) => typeof name === "string" && /^[a-z0-9]{1,63}$/.test(name);

export const matchesChain = (address: string, chain: string) =>
  typeof address === "string" &&
  (chain === "main" ? /^u1[a-z0-9]+$/.test(address) : chain === "test" && /^utest1[a-z0-9]+$/.test(address));

export function parseSybyrReplyTo(memo: string): string | null {
  return /^sybyr:([a-z0-9]{1,63})(?:\r?\n|$)/.exec(memo)?.[1] ?? null;
}

export function stripSybyrReplyTo(memo: string): string {
  return parseSybyrReplyTo(memo) ? memo.replace(/^sybyr:[a-z0-9]{1,63}(?:\r?\n|$)/, "") : memo;
}

export function displaySybyrMemo(memo: string, hide: (s: string) => string): string {
  return memo
    .replace(
      /(^|\n)sybyr:([a-z0-9]{1,63})(?=\r?\n|$)/g,
      (_, prefix: string, name: string) => `${prefix}${hide(`sybyr:${name}`)}`,
    )
    .replace(/^ZNS:claim:[^\r\n]+/gm, (claim) => hide(claim));
}

export function isClearnetRoute(label: string | undefined): boolean {
  return typeof label === "string" && label.split(" · ").includes("clearnet");
}

type Resolution =
  | { ok: true; address: string; route: Route; rttMs: number; proofVerified?: boolean }
  | { ok: false; reason: string };

export class PrivateNameError extends Error {
  reason: string;
  constructor(message: string, reason: string) {
    super(message);
    this.name = "PrivateNameError";
    this.reason = reason;
  }
}

export async function resolvePrivateName(
  name: string,
  chain: string,
  { builtInOnly = false }: { builtInOnly?: boolean } = {},
) {
  if (!validZnsName(name) || (chain !== "main" && chain !== "test")) {
    throw new PrivateNameError("Invalid Zcash name or network", "invalid-name");
  }
  // В старом клиенте zns:resolve работает напрямую. Проверяем поддержку нового IPC без передачи имени.
  const config = await ipcRenderer.invoke("zns:getResolverConfig", chain);
  if (config?.chain !== chain) throw new PrivateNameError("Private resolver unavailable", "mixnet-unavailable");
  const resolveOpts = builtInOnly ? { fresh: true, builtInOnly: true } : { fresh: true };
  const result: Resolution = await ipcRenderer.invoke("zns:resolve", name, chain, resolveOpts);
  if (!result.ok) {
    const msg =
      result.reason === "mixnet-unavailable"
        ? "Nym mixnet is unavailable. Turn on Nym to verify this Zcash name."
        : result.reason === "not-found"
          ? "No Zcash name registration found."
          : "Could not verify this Zcash name";
    throw new PrivateNameError(msg, result.reason);
  }
  if (!matchesChain(result.address, chain) || result.proofVerified === false || (result.route !== "nym" && result.route !== "cache")) {
    throw new PrivateNameError("Could not verify this Zcash name", "network");
  }
  return result;
}

export function extractExternalSentUAs(transfers: readonly Transfer[], ownAddresses: Iterable<string>): string[] {
  const own = new Set(Array.from(ownAddresses, (address) => address.toLowerCase()));
  const external = new Set<string>();
  for (const { type, address } of transfers) {
    if (type === "sent" && typeof address === "string" && /^u(?:test)?1[a-z0-9]+$/.test(address) && !own.has(address)) {
      external.add(address);
    }
  }
  return [...external];
}

export function routeLabel(route: Route, rttMs: number): string {
  if (route === "cache") return "cache";
  if (route === "clearnet") return "clearnet";
  return Number.isFinite(rttMs) ? `via Nym · ${(rttMs / 1000).toFixed(1)}s` : "via Nym";
}

export function localizeRouteLabel(
  label: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  return label
    .replace(/\bvia Nym · (\d+\.\d+)s\b/g, (_m, s) => `${t("sybyr.route-nym")} · ${t("sybyr.seconds-short", { s })}`)
    .replace(/\bvia Nym\b/g, t("sybyr.route-nym"))
    .replace(/(^| · )cache(?= · |$)/g, `$1${t("sybyr.route-cache")}`)
    .replace(/(^| · )clearnet(?= · |$)/g, `$1${t("sybyr.route-clearnet")}`);
}

export async function lookupNames(addresses: string[], chain: string): Promise<Map<string, string>> {
  const response: Batch = await ipcRenderer.invoke("zns:reverse", addresses, chain);
  if (!response.ok) throw new Error(response.reason);
  const labels = new Map<string, string>();
  for (const address of addresses) {
    const entry = response.results[address];
    if (!entry || !["nym", "cache", "clearnet"].includes(entry.route)) throw new Error("Missing result");
    const names = [...new Set(entry.names.map(({ name }) => name).filter(validZnsName))];
    if (names.length) {
      labels.set(address, `${names.map((n) => n + ".zcash").join(", ")} · ${routeLabel(entry.route, entry.rttMs)}`);
    }
  }
  return labels;
}

export type VerifiedAddressNameResult =
  | { ok: true; alias: string; route: "nym" | "cache" }
  | { ok: false; reason: "not-found" | "mixnet-unavailable" | "network" };

/**
 * Opt-in bidirectional ZNS lookup for a pasted Unified Address in Send.
 * Fires zero passive calls, rejects clearnet, and requires a fresh forward
 * Nym resolve to confirm the returned name still points to `address`.
 */
export async function lookupVerifiedAddressName(address: string, chain: string): Promise<VerifiedAddressNameResult> {
  const target = canonicalZcashAddress(address);
  if (!matchesChain(target, chain)) return { ok: false, reason: "not-found" };
  let response: Batch;
  try {
    response = await ipcRenderer.invoke("zns:reverse", [target], chain);
  } catch {
    return { ok: false, reason: "network" };
  }
  if (!response?.ok) {
    return { ok: false, reason: response?.reason === "mixnet-unavailable" ? "mixnet-unavailable" : "network" };
  }
  const entry = response.results?.[target];
  if (!entry || entry.route === "clearnet" || (entry.route !== "nym" && entry.route !== "cache")) {
    return { ok: false, reason: "network" };
  }
  const candidates = [...new Set(entry.names.map(({ name }) => name).filter(validZnsName))].slice(0, 3);
  if (!candidates.length) return { ok: false, reason: "not-found" };

  for (const name of candidates) {
    try {
      const fwd: Resolution = await ipcRenderer.invoke("zns:resolve", name, chain, { fresh: true });
      if (
        fwd?.ok &&
        (fwd.route === "nym" || fwd.route === "cache") &&
        fwd.proofVerified !== false &&
        canonicalZcashAddress(fwd.address) === target
      ) {
        return { ok: true, alias: `${name}.zcash`, route: fwd.route };
      }
      if (!fwd?.ok && fwd?.reason === "mixnet-unavailable") {
        return { ok: false, reason: "mixnet-unavailable" };
      }
    } catch {
      return { ok: false, reason: "network" };
    }
  }
  return { ok: false, reason: "network" };
}

const REVERSE_CACHE_TTL_MS = 5 * 60 * 1000;
type ReverseCacheEntry = { labels: Map<string, string>; expiresAt: number };
const reverseSessionCache = new Map<string, ReverseCacheEntry>();
const reverseCacheListeners = new Set<() => void>();
let reverseCacheGen = 0;

function readReverseCache(scope: string): Map<string, string> {
  const entry = reverseSessionCache.get(scope);
  if (!entry) return new Map();
  if (entry.expiresAt <= Date.now()) {
    reverseSessionCache.delete(scope);
    return new Map();
  }
  return new Map(entry.labels);
}

/** Drop renderer-side reverse-lookup labels (e.g. after changing custom resolver). */
export function clearZnsReverseCache(): void {
  reverseCacheGen += 1;
  reverseSessionCache.clear();
  reverseCacheListeners.forEach((listener) => listener());
}

/** Subscribe to reverse-cache clears (e.g. when the user changes or restores a custom ZNS resolver). */
export function onZnsReverseCacheClear(listener: () => void): () => void {
  reverseCacheListeners.add(listener);
  return () => {
    reverseCacheListeners.delete(listener);
  };
}

/** Read-only access to reverse-resolved ZNS labels for the active wallet/chain (fires zero network calls). */
export function useCachedZnsReverse(): Map<string, string> {
  const { currentWallet } = useContext(ContextApp);
  const scope = `${currentWallet?.id}:${currentWallet?.fileName ?? ""}:${currentWallet?.chain_name ?? ""}`;
  const [labels, setLabels] = useState<Map<string, string>>(() => readReverseCache(scope));
  useEffect(() => {
    setLabels(readReverseCache(scope));
    const onClear = () => setLabels(new Map());
    reverseCacheListeners.add(onClear);
    return () => {
      reverseCacheListeners.delete(onClear);
    };
  }, [scope]);
  return labels;
}

export function useZnsReverse(transfers: readonly Transfer[]) {
  const { addressesUnified, currentWallet } = useContext(ContextApp);
  const chain = currentWallet?.chain_name ?? "";
  const scope = `${currentWallet?.id}:${currentWallet?.fileName ?? ""}:${chain}`;
  const candidates = useMemo(() => {
    const own = addressesUnified.map((a) => a.encoded_address);
    if (!own.some((a) => matchesChain(a, chain))) return [];
    return extractExternalSentUAs(transfers, own).filter((a) => matchesChain(a, chain));
  }, [addressesUnified, transfers, chain]);
  const [labels, setLabels] = useState(() => readReverseCache(scope));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<"" | "empty" | "error">("");
  const generation = useRef<symbol | null>(null);

  useEffect(() => {
    setLabels(readReverseCache(scope));
    setStatus("");
    setStatusKind("");
    setBusy(false);
    const onClear = () => {
      generation.current = null;
      setLabels(new Map());
      setStatus("");
      setStatusKind("");
      setBusy(false);
    };
    reverseCacheListeners.add(onClear);
    return () => {
      generation.current = null;
      reverseCacheListeners.delete(onClear);
    };
  }, [scope]);

  async function resolve() {
    if (busy || !candidates.length) return;
    const request = Symbol();
    const cacheGen = reverseCacheGen;
    generation.current = request;
    setBusy(true);
    setStatus("");
    setStatusKind("");
    setLabels(new Map());
    reverseSessionCache.delete(scope);
    try {
      const found = new Map<string, string>();
      // Shuffle candidates before chunking into batches of 20 so coarse
      // chronological buckets from History order are not leaked across batches.
      const shuffled = candidates.slice();
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      // Полный список своих адресов может ещё загружаться. Проверяем по ключам локально.
      for (let start = 0; start < shuffled.length; start += 20) {
        const external: string[] = [];
        for (const address of shuffled.slice(start, start + 20)) {
          if (request !== generation.current || cacheGen !== reverseCacheGen) return;
          const ownership = JSON.parse(await native.check_my_address(address));
          if (typeof ownership?.is_wallet_address !== "boolean") throw new Error("Unknown ownership");
          if (!ownership.is_wallet_address) external.push(address);
        }
        if (request !== generation.current || cacheGen !== reverseCacheGen) return;
        if (!external.length) continue;
        // Порядок запросов и случайные задержки задаёт обработчик zns:reverse.
        const batch = await lookupNames(external, chain);
        if (request !== generation.current || cacheGen !== reverseCacheGen) return;
        batch.forEach((value, address) => found.set(address, value));
        const next = new Map(found);
        reverseSessionCache.set(scope, { labels: next, expiresAt: Date.now() + REVERSE_CACHE_TTL_MS });
        setLabels(next);
      }
      if (request === generation.current && cacheGen === reverseCacheGen && !found.size) {
        setStatus("No registered names found");
        setStatusKind("empty");
      }
    } catch {
      if (request === generation.current && cacheGen === reverseCacheGen) {
        setStatus("Could not check all names. Check Nym and try again.");
        setStatusKind("error");
      }
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }

  return { labels, busy, resolve, status, statusKind, available: candidates.length > 0 };
}
