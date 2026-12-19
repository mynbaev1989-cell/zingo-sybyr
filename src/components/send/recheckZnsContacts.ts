import { AddressBookEntryClass, ServerChainNameEnum, ToAddrClass } from "../appstate";
import { canonicalZcashAddress } from "../../utils/spoofShield";
import { isSameZnsAlias, resolveZnsAlias } from "../../utils/zns";
import type { ZnsResolveResult } from "../../utils/zns";
import { matchesChain } from "../../utils/znsReverse";

/** How long the lookup of one name may hold up opening the confirmation. */
const RECHECK_TIMEOUT_MS = 8000;
const BATCH_JITTER_MIN_MS = 150;
const BATCH_JITTER_MAX_MS = 450;

const defaultBatchJitter = (): number =>
  BATCH_JITTER_MIN_MS + Math.floor(Math.random() * (BATCH_JITTER_MAX_MS - BATCH_JITTER_MIN_MS + 1));

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (signal?.aborted) {
      done();
      return;
    }
    const onAbort = () => {
      clearTimeout(id);
      done();
    };
    const id = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      done();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export type RecheckOptions = {
  jitterMs?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
};

/** What the lookup right before a payment found for one recipient. */
export type ZnsCheckType =
  /** The owner pointed the name away from the address the contact holds. */
  | { kind: "changed"; alias: string; previous: string }
  /** The resolver did not answer: the payment goes to the address saved. */
  | { kind: "unchecked"; alias: string };

export type ZnsRecheckType = {
  /** By recipient id. Recipients the name still points to are absent. */
  checks: { [id: number]: ZnsCheckType };
  /** Recipients whose address has to become the one the name points to now. */
  moved: { id: number; alias: string; address: string }[];
  /** Names nobody holds any more. The payment does not go ahead. */
  gone: string[];
};

/**
 * The contact saved from a ZNS name that this recipient pays: by the address
 * the contact holds, or by the name, once an earlier check moved the
 * recipient to where the name points now.
 */
export const znsContactFor = (
  toaddr: ToAddrClass,
  addressBook: AddressBookEntryClass[],
  chain: ServerChainNameEnum,
): AddressBookEntryClass | undefined => {
  if (toaddr.znsAlias) {
    return addressBook.find(
      (entry) => entry.chain === chain && !!entry.znsAlias && isSameZnsAlias(entry.znsAlias, toaddr.znsAlias),
    );
  }
  const target = canonicalZcashAddress(toaddr.to);
  return addressBook.find(
    (entry) => entry.chain === chain && !!entry.znsAlias && canonicalZcashAddress(entry.address) === target,
  );
};

/**
 * Resolve again, skipping the cache, the name of every recipient that either
 * was entered as a ZNS alias or is a contact saved from one, and compare it
 * with the previous address. Each name is asked once, all at the same time,
 * each bounded.
 */
export const recheckZnsContacts = async (
  toaddrs: ToAddrClass[],
  addressBook: AddressBookEntryClass[],
  chain: ServerChainNameEnum,
  resolve: (alias: string, chain: ServerChainNameEnum) => Promise<ZnsResolveResult> = (alias, c) =>
    resolveZnsAlias(alias, c, { fresh: true }),
  timeoutMs: number = RECHECK_TIMEOUT_MS,
  options: RecheckOptions = {},
): Promise<ZnsRecheckType> => {
  const targets = toaddrs
    .map((toaddr) => {
      const contact = znsContactFor(toaddr, addressBook, chain);
      const alias = toaddr.znsAlias || contact?.znsAlias || "";
      return alias ? { toaddr, contact, alias } : null;
    })
    .filter(
      (pair): pair is { toaddr: ToAddrClass; contact: AddressBookEntryClass | undefined; alias: string } => !!pair,
    );

  const uniqueAliases = [...new Set(targets.map(({ alias }) => alias))];
  // Multi-recipient batches shuffle and jitter ZNS rechecks so the indexer cannot
  // trivially link co-occurring names to a single outgoing transaction.
  if (uniqueAliases.length > 1) {
    for (let i = uniqueAliases.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [uniqueAliases[i], uniqueAliases[j]] = [uniqueAliases[j], uniqueAliases[i]];
    }
  }
  const jitterMs = options.jitterMs ?? defaultBatchJitter;
  const sleep = options.sleep ?? defaultSleep;
  const { signal } = options;

  const answers = new Map<string, ZnsResolveResult | null>();
  const pending: Promise<void>[] = [];

  const lookupOne = async (alias: string): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const timeout = new Promise<null>((done) => {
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
    try {
      answers.set(alias, await Promise.race([resolve(alias, chain), timeout]));
    } catch {
      answers.set(alias, null);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  };

  for (let i = 0; i < uniqueAliases.length; i += 1) {
    if (signal?.aborted) break;
    if (i > 0) {
      const wait = jitterMs();
      if (wait > 0) await sleep(wait, signal);
      if (signal?.aborted) break;
    }
    pending.push(lookupOne(uniqueAliases[i]));
  }
  await Promise.all(pending);

  const result: ZnsRecheckType = { checks: {}, moved: [], gone: [] };
  for (const { toaddr, contact, alias } of targets) {
    const answer = answers.get(alias);
    const previous = contact ? contact.address : toaddr.to;
    if (answer?.ok && answer.route !== "clearnet" && matchesChain(answer.address, chain)) {
      const answerCanonical = canonicalZcashAddress(answer.address);
      if (answerCanonical !== canonicalZcashAddress(previous)) {
        result.checks[toaddr.id] = { kind: "changed", alias, previous };
      }
      if (answerCanonical !== canonicalZcashAddress(toaddr.to)) {
        result.moved.push({ id: toaddr.id, alias, address: answer.address });
      }
    } else if (answer && !answer.ok && answer.reason === "not-found") {
      if (!result.gone.includes(alias)) result.gone.push(alias);
    } else {
      result.checks[toaddr.id] = { kind: "unchecked", alias };
    }
  }
  return result;
};
