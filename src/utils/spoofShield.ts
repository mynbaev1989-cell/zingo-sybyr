import {
  AddressBookEntryClass,
  ServerChainNameEnum,
  ValueTransferClass,
  ValueTransferKindEnum,
  ValueTransferStatusEnum,
} from "../components/appstate";

const ZNS_ALIAS_RE = /^([a-z0-9]{1,63})\.(?:zcash|zec)$/i;
const ZNS_LABEL_ALIAS_RE = /\(([a-z0-9]{1,63})\.(?:zcash|zec)\)\s*$/i;

function extractZnsName(raw?: string | null): string | null {
  if (!raw) return null;
  const match = ZNS_ALIAS_RE.exec(raw.trim());
  return match ? match[1].toLowerCase() : null;
}

function contactZnsName(entry: AddressBookEntryClass): string | null {
  const direct = extractZnsName(entry.znsAlias) ?? extractZnsName(entry.address) ?? extractZnsName(entry.label);
  if (direct) return direct;
  if (entry.label) {
    const embedded = ZNS_LABEL_ALIAS_RE.exec(entry.label.trim());
    if (embedded) return embedded[1].toLowerCase();
  }
  return null;
}

export type PriorPaymentSummary = {
  /** Number of distinct prior non-failed outgoing transactions to this address. */
  count: number;
  /** Unix timestamp (seconds) of the most recent payment, or 0 if unknown. */
  lastTime: number;
};

export type AddressPoisoningMatch = {
  /** The legitimate known address being mimicked. */
  address: string;
  /** Contact label if matched against the Address Book. */
  label?: string;
  source: "contact" | "history";
};

export type NameTyposquatMatch = {
  /** The ZNS alias currently being paid. */
  typedAlias: string;
  /** The known saved ZNS contact alias that is 1 edit away. */
  knownAlias: string;
  /** Contact label in the Address Book, if any. */
  label?: string;
};

const MIN_ADDRESS_LEN = 24;
const MIN_BODY_LEN = 16;
const EDGE_CHARS = 5;

const BECH32_PREFIX_RE = /^(utest1|uregtest1|u1|ztestsapling1|zregtestsapling1|zs1|textest1|tex1)/i;
const BASE58_PREFIX_RE = /^(t1|t2|t3|tm)/;

type SplitAddress = { prefix: string; body: string; canonical: string };

function splitAddress(address: string): SplitAddress | null {
  const trimmed = address.trim();
  if (trimmed.length < MIN_ADDRESS_LEN) return null;
  const bech32 = BECH32_PREFIX_RE.exec(trimmed);
  if (bech32) {
    // Bech32/Bech32m (ZIP-316) is case-insensitive; uppercase QR addresses must normalize to lowercase.
    const lower = trimmed.toLowerCase();
    const prefix = bech32[1].toLowerCase();
    const body = lower.slice(prefix.length);
    return body.length >= MIN_BODY_LEN ? { prefix, body, canonical: lower } : null;
  }
  const base58 = BASE58_PREFIX_RE.exec(trimmed);
  if (base58) {
    const body = trimmed.slice(base58[1].length);
    return body.length >= MIN_BODY_LEN ? { prefix: base58[1], body, canonical: trimmed } : null;
  }
  return null;
}

/**
 * Canonicalizes Bech32/Bech32m Zcash addresses to lowercase (ZIP-316 QR codes may
 * be uppercase) while keeping Base58 transparent addresses case-sensitive.
 */
export function canonicalZcashAddress(address: string): string {
  const trimmed = address.trim();
  return BECH32_PREFIX_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

const canonicalAddress = canonicalZcashAddress;

function isLookalikeAddress(a: SplitAddress, rawB: string): boolean {
  const b = splitAddress(rawB);
  if (!b || a.canonical === b.canonical || a.prefix !== b.prefix) return false;
  return (
    a.body.slice(0, EDGE_CHARS) === b.body.slice(0, EDGE_CHARS) &&
    a.body.slice(-EDGE_CHARS) === b.body.slice(-EDGE_CHARS)
  );
}

/**
 * Counts prior non-failed outgoing transfers to `targetAddress` strictly from
 * local wallet history (zero network calls).
 */
export function summarizePriorPayments(
  targetAddress: string,
  transfers: readonly ValueTransferClass[],
): PriorPaymentSummary {
  const target = canonicalAddress(targetAddress);
  if (!target) return { count: 0, lastTime: 0 };
  const seenTxids = new Set<string>();
  let count = 0;
  let lastTime = 0;
  for (const vt of transfers) {
    if (
      vt.type !== ValueTransferKindEnum.sent ||
      vt.status === ValueTransferStatusEnum.failed ||
      !vt.address ||
      canonicalAddress(vt.address) !== target
    ) {
      continue;
    }
    const dedupeKey = vt.txid || `idx:${count}:${vt.time}`;
    if (!seenTxids.has(dedupeKey)) {
      seenTxids.add(dedupeKey);
      count += 1;
    }
    if (Number.isFinite(vt.time) && vt.time > lastTime) {
      lastTime = vt.time;
    }
  }
  return { count, lastTime };
}

/**
 * Sybyr Spoof Shield Layer 3: locally detects clipboard / dust address-poisoning
 * lookalikes whose HRP + first 5 and last 5 payload characters match a saved
 * contact or previously paid address while the middle differs (zero network calls).
 */
export function detectAddressPoisoning(
  targetAddress: string,
  addressBook: readonly AddressBookEntryClass[],
  transfers: readonly ValueTransferClass[],
  chain: ServerChainNameEnum,
): AddressPoisoningMatch | null {
  const target = targetAddress.trim();
  const parsedTarget = splitAddress(target);
  if (!parsedTarget) return null;

  // If the target address is already an exact saved contact on this chain,
  // it is a known trusted destination rather than a poisoned lookalike.
  const exactContact = addressBook.some(
    (entry) => (!entry.chain || entry.chain === chain) && canonicalAddress(entry.address) === parsedTarget.canonical,
  );
  if (exactContact) return null;

  for (const entry of addressBook) {
    if (entry.chain && entry.chain !== chain) continue;
    if (isLookalikeAddress(parsedTarget, entry.address)) {
      return { address: entry.address, label: entry.label || undefined, source: "contact" };
    }
  }

  for (const vt of transfers) {
    if (
      vt.type !== ValueTransferKindEnum.sent ||
      vt.status === ValueTransferStatusEnum.failed ||
      !vt.address
    ) {
      continue;
    }
    if (isLookalikeAddress(parsedTarget, vt.address)) {
      return { address: vt.address, source: "history" };
    }
  }

  return null;
}

/** True when `a` and `b` are distinct strings within Damerau-Levenshtein distance 1. */
function isOneEditAway(a: string, b: string): boolean {
  if (a === b) return false;
  const diff = a.length - b.length;
  if (diff < -1 || diff > 1) return false;
  let i = 0;
  const minLen = Math.min(a.length, b.length);
  while (i < minLen && a[i] === b[i]) i += 1;
  if (diff === 0) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return i + 1 < a.length && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return diff === 1 ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * Sybyr Spoof Shield Layer 3b: locally warns when a recipient `.zcash`/`.zec` name
 * is one keystroke (substitution, insertion, deletion, or swap) away from a saved
 * ZNS contact on the same chain that points to a different address (zero network calls).
 */
export function detectNameTyposquat(
  recipientAlias: string | undefined,
  recipientAddress: string,
  addressBook: readonly AddressBookEntryClass[],
  chain: ServerChainNameEnum,
): NameTyposquatMatch | null {
  const typedName = recipientAlias ? extractZnsName(recipientAlias) : null;
  if (!typedName || typedName.length < 4) return null;

  const targetAddr = canonicalAddress(recipientAddress);
  const sameChain = addressBook.filter(
    (entry) => (!entry.chain || entry.chain === chain) && (!entry.swapChain || entry.swapChain === "ZEC"),
  );
  const exactNameSaved = sameChain.some((entry) => contactZnsName(entry) === typedName);
  if (exactNameSaved) return null;

  for (const entry of sameChain) {
    const knownName = contactZnsName(entry);
    if (!knownName || knownName.length < 4 || knownName === typedName) continue;
    if (targetAddr && canonicalAddress(entry.address) === targetAddr) continue;
    if (isOneEditAway(typedName, knownName)) {
      return {
        typedAlias: `${typedName}.zcash`,
        knownAlias: `${knownName}.zcash`,
        label: entry.label || undefined,
      };
    }
  }
  return null;
}
