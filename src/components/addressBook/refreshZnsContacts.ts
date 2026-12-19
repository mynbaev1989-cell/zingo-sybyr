import { AddressBookEntryClass, ServerChainNameEnum, ZEC_SWAP_CHAIN } from "../appstate";
import { resolveZnsAlias, isZnsAlias } from "../../utils/zns";
import { matchesChain } from "../../utils/znsReverse";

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
  wait?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Stops the loop before the next lookup once it returns true (screen closed or wallet switched). */
  cancelled?: () => boolean;
};

const waitFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
    if (cancelled()) break;
    // Uniform integer jitter, inclusive: 150–450 ms.
    await wait(150 + Math.floor(random() * 301));
    if (cancelled()) break;
    try {
      const result = await resolve(entry.znsAlias!, chain, { fresh: true });
      if (!result.ok) {
        if (result.reason === "not-found") {
          notFound++;
        } else if (result.reason === "mixnet-unavailable") {
          mixnetUnavailable = true;
          failed += order.length - i;
          break;
        } else {
          failed++;
        }
      } else if (result.route === "clearnet" || !matchesChain(result.address, chain)) {
        failed++;
      } else if (result.address === entry.address) {
        unchanged++;
      } else {
        updates.push({ entry, previousAddress: entry.address, address: result.address });
      }
    } catch {
      failed++;
    }
  }
  return mixnetUnavailable
    ? { updates, unchanged, notFound, failed, mixnetUnavailable: true }
    : { updates, unchanged, notFound, failed };
}
