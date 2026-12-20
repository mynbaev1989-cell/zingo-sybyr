import React, { useEffect, useState } from "react";
import styles from "./NameResult.module.css";
import Utils from "../../../utils/utils";
import { useI18n } from "../../../i18n/i18n";
import { useDiscreet } from "../../common/useDiscreet";
import {
  detectSpoofRisk,
  getZnsCacheGeneration,
  isBuiltinZnsEndpoint,
  isZnsAlias,
  resolveZnsAlias,
  type ZnsRoute,
} from "../../../utils/zns";
import { ServerChainNameEnum } from "../../appstate";

/** How long the field waits after the last keystroke before it looks a name up. */
export const NAME_LOOKUP_MS = 350;

/** Text that starts like a Zcash address or URI, never a name. */
const ADDRESS_LIKE = /^(u1|utest1|uregtest1|zs1|ztestsapling|zregtestsapling|t1|t2|t3|tm|tex|zcash:)/i;
/** A name the protocol allows, typed without its suffix. */
const BARE_NAME = /^[a-z0-9]{1,63}$/;

/** The Zcash Name `text` would be: "maria" reads "maria.zec". Empty when it is no name. */
export const nameQueryOf = (text: string): string => {
  if (detectSpoofRisk(text)) return "";
  const typed = text.trim().toLowerCase();
  if (!typed || ADDRESS_LIKE.test(typed)) return "";
  if (isZnsAlias(typed)) return typed;
  return BARE_NAME.test(typed) ? `${typed}.zec` : "";
};

export type NameLookup =
  | { kind: "none" }
  | { kind: "loading"; name: string }
  | { kind: "found"; name: string; address: string; route?: ZnsRoute; rttMs?: number; endpoint?: string }
  | { kind: "missing"; name: string; reason?: "unsupported-chain" }
  | { kind: "failed"; name: string; reason?: "mixnet-unavailable" | "network" };

type NameResultProps = {
  lookup: Exclude<NameLookup, { kind: "none" }>;
  /** The label of the contact that holds the address the name points to. */
  contact?: string;
  onPick: (name: string, address: string) => void;
  onRetry?: () => void;
};

/** The name being looked up under the recipient field, which a found one lets the user pick. */
const NameResult: React.FC<NameResultProps> = ({ lookup, contact, onPick, onRetry }) => {
  const { t } = useI18n();
  const { hide } = useDiscreet();
  const shownContact = contact ? hide(contact) : undefined;
  const isCustomResolver =
    lookup.kind === "found" && Boolean(lookup.endpoint && !isBuiltinZnsEndpoint(lookup.endpoint));
  const line =
    lookup.kind === "loading"
      ? t("sybyr.lookup-loading")
      : lookup.kind === "missing"
        ? lookup.reason === "unsupported-chain"
          ? t("sybyr.lookup-unsupported")
          : t("sybyr.lookup-missing")
        : lookup.kind === "failed"
          ? lookup.reason === "mixnet-unavailable"
            ? t("sybyr.lookup-nym-off")
            : t("sybyr.lookup-failed")
          : `${shownContact ? t("sybyr.lookup-your-contact", { contact: shownContact }) : t("sybyr.lookup-not-contact")} · ${Utils.trimToSmall(lookup.address, 6)}${
            lookup.route === "nym"
              ? `${t("sybyr.lookup-via-nym")}${Number.isFinite(lookup.rttMs) ? ` · ${t("sybyr.seconds-short", { s: (lookup.rttMs! / 1000).toFixed(1) })}` : ""}`
              : lookup.route === "cache"
                ? t("sybyr.lookup-via-cache")
                : lookup.route === "clearnet"
                  ? t("sybyr.lookup-clearnet")
                  : ""
          }${isCustomResolver ? t("sybyr.lookup-custom") : ""}`;
  const toneClass =
    lookup.kind === "missing" || lookup.kind === "failed"
      ? styles.danger
      : lookup.kind === "found" && (lookup.route === "clearnet" || isCustomResolver)
        ? styles.warning
        : lookup.kind === "found" && lookup.route === "nym"
          ? styles.nym
          : styles.muted;
  const body = (
    <>
      <div className={styles.name}>{lookup.name}</div>
      <div className={`${styles.meta} ${toneClass}`}>
        <span>{line}</span>
        {lookup.kind === "failed" && onRetry && (
          <button type="button" className={styles.retry} onClick={onRetry}>
            {t("sybyr.profile-retry")}
          </button>
        )}
      </div>
    </>
  );
  return lookup.kind === "found" ? (
    <button
      type="button"
      aria-label={t("sybyr.lookup-pay-aria", { name: lookup.name })}
      onClick={() => onPick(lookup.name, lookup.address)}
      className={styles.pickButton}
    >
      {body}
    </button>
  ) : (
    <div role="status" aria-live="polite" className={styles.status}>
      {body}
    </div>
  );
};

export default NameResult;

/**
 * Looks up the name being typed, a moment after the typing stops: found,
 * missing, or not reachable. Empty `nameQuery` (an address, or a name already
 * picked) asks nothing.
 */
export function useNameLookup(nameQuery: string, chain: ServerChainNameEnum | "", retryKey = 0): NameLookup {
  const [lookup, setLookup] = useState<NameLookup>({ kind: "none" });
  useEffect(() => {
    if (!nameQuery) {
      setLookup({ kind: "none" });
      return;
    }
    setLookup({ kind: "loading", name: nameQuery });
    let cancelled = false;
    const id = setTimeout(async () => {
      const startCacheGen = getZnsCacheGeneration();
      try {
        const result = await resolveZnsAlias(nameQuery, chain);
        if (cancelled) return;
        if (getZnsCacheGeneration() !== startCacheGen) {
          setLookup({ kind: "failed", name: nameQuery, reason: "network" });
          return;
        }
        setLookup(
          result.ok
            ? {
                kind: "found",
                name: nameQuery,
                address: result.address,
                route: result.route,
                rttMs: result.rttMs,
                endpoint: result.endpoint,
              }
            : result.reason === "mixnet-unavailable"
              ? { kind: "failed", name: nameQuery, reason: "mixnet-unavailable" }
              : result.reason === "network"
                ? { kind: "failed", name: nameQuery, reason: "network" }
                : result.reason === "unsupported-chain"
                  ? { kind: "missing", name: nameQuery, reason: "unsupported-chain" }
                  : { kind: "missing", name: nameQuery },
        );
      } catch {
        if (!cancelled) setLookup({ kind: "failed", name: nameQuery });
      }
    }, NAME_LOOKUP_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [nameQuery, chain, retryKey]);
  return lookup;
}
