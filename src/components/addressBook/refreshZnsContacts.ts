import { AddressBookEntryClass, ServerChainNameEnum, ZEC_SWAP_CHAIN } from "../appstate";
import { canonicalZcashAddress } from "../../utils/spoofShield";
import { resolveZnsAlias, isZnsAlias } from "../../utils/zns";
import { matchesChain } from "../../utils/znsReverse";

const REFRESH_TIMEOUT_MS = 10_000;

export type ZnsContactUpdate = {
  entry: AddressBookEntryClass;
  previousAddress: string;
  address: string;
};

export type ZnsContactRefreshResult = {
  updates: ZnsContactUpdate[];
  unchanged: number;
  notFound: number;
  failed: number;
  mixnetUnavailable?: boolean;
};

type RefreshOptions = {
  resolve?: typeof resolveZnsAlias;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  /** Stops the loop before the next lookup once it returns true (screen closed or wallet switched). */
  cancelled?: () => boolean;
  /** Immediately aborts waiting jitter timers and bounded in-flight lookups. */
  signal?: AbortSignal;
  /** Max time per contact lookup before counting it as failed (default 10 s). */
  timeoutMs?: number;
};

const waitFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(id);
      resolve();
    };
    const id = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

function shuffled<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Explicitly refreshes saved ZNS contacts for the current Zcash network.
 * It returns a reviewable diff and never persists changes. Call only in
 * response to the user's refresh action; opening Address Book does no lookups.
 */
export async function refreshZnsContacts(
  addressBook: AddressBookEntryClass[],
  chain: ServerChainNameEnum,
  options: RefreshOptions = {},
): Promise<ZnsContactRefreshResult> {
  const resolve = options.resolve ?? resolveZnsAlias;
  const wait = options.wait ?? waitFor;
  const random = options.random ?? Math.random;
  const cancelled = options.cancelled ?? (() => false);
  const { signal } = options;
  const timeoutMs = options.timeoutMs ?? REFRESH_TIMEOUT_MS;
  const isStopped = () => Boolean(signal?.aborted) || cancelled();
  const eligible = addressBook.filter(
    (entry) =>
      (entry.swapChain ?? ZEC_SWAP_CHAIN) === ZEC_SWAP_CHAIN &&
      entry.chain === chain &&
      !!entry.znsAlias &&
      isZnsAlias(entry.znsAlias),
  );
  const updates: ZnsContactUpdate[] = [];
  let unchanged = 0;
  let notFound = 0;
  let failed = 0;
  let mixnetUnavailable = false;
  const order = shuffled(eligible, random);

  for (let i = 0; i < order.length; i++) {
    const entry = order[i];
    if (isStopped()) break;
    // Uniform integer jitter, inclusive: 150–450 ms.
    await wait(150 + Math.floor(random() * 301), signal);
    if (isStopped()) break;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const bound = new Promise<null>((done) => {
        if (signal?.aborted) {
          done(null);
          return;
        }
        onAbort = () => {
          if (timer !== undefined) clearTimeout(timer);
          done(null);
        };
        timer = setTimeout(() => {
          if (onAbort) signal?.removeEventListener("abort", onAbort);
          done(null);
        }, timeoutMs);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      const result = await Promise.race([resolve(entry.znsAlias!, chain, { fresh: true }), bound]);
      if (isStopped() && !result) break;
      if (!result || !result.ok) {
        if (result && !result.ok && result.reason === "not-found") {
          notFound++;
        } else if (result && !result.ok && result.reason === "mixnet-unavailable") {
          mixnetUnavailable = true;
          failed += order.length - i;
          break;
        } else {
          failed++;
        }
      } else if (result.route === "clearnet" || !matchesChain(result.address, chain)) {
        failed++;
      } else if (canonicalZcashAddress(result.address) === canonicalZcashAddress(entry.address)) {
        unchanged++;
      } else {
        updates.push({ entry, previousAddress: entry.address, address: result.address });
      }
    } catch {
      failed++;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }
  return mixnetUnavailable
    ? { updates, unchanged, notFound, failed, mixnetUnavailable: true }
    : { updates, unchanged, notFound, failed };
}
