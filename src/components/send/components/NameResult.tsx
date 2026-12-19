import React, { useEffect, useState } from "react";
import cstyles from "../../common/Common.module.css";
import Utils from "../../../utils/utils";
import { isZnsAlias, resolveZnsAlias, type ZnsRoute } from "../../../utils/zns";
import { ServerChainNameEnum } from "../../appstate";

/** How long the field waits after the last keystroke before it looks a name up. */
export const NAME_LOOKUP_MS = 350;

/** Text that starts like a Zcash address or URI, never a name. */
const ADDRESS_LIKE = /^(u1|utest1|uregtest1|zs1|ztestsapling|zregtestsapling|t1|t3|tm|tex|zcash:)/i;
/** A name the protocol allows, typed without its suffix. */
const BARE_NAME = /^[a-z0-9]{1,63}$/;

/** The Zcash Name `text` would be: "maria" reads "maria.zec". Empty when it is no name. */
export const nameQueryOf = (text: string): string => {
  const typed = text.trim().toLowerCase();
  if (!typed || ADDRESS_LIKE.test(typed)) return "";
  if (isZnsAlias(typed)) return typed;
  return BARE_NAME.test(typed) ? `${typed}.zec` : "";
};

export type NameLookup =
  | { kind: "none" }
  | { kind: "loading"; name: string }
  | { kind: "found"; name: string; address: string; route?: ZnsRoute; rttMs?: number }
  | { kind: "missing"; name: string }
  | { kind: "failed"; name: string };

type NameResultProps = {
  lookup: Exclude<NameLookup, { kind: "none" }>;
  /** The label of the contact that holds the address the name points to. */
  contact?: string;
  onPick: (name: string, address: string) => void;
  onRetry?: () => void;
};

/** The name being looked up under the recipient field, which a found one lets the user pick. */
const NameResult: React.FC<NameResultProps> = ({ lookup, contact, onPick, onRetry }) => {
  const line =
    lookup.kind === "loading"
      ? "Looking it up…"
      : lookup.kind === "missing"
        ? "No one has this name yet. Check the spelling."
        : lookup.kind === "failed"
          ? "Could not look the name up right now."
          : `${contact ? `Your contact ${contact}` : "Not in your contacts"} · ${Utils.trimToSmall(lookup.address, 6)}${
            lookup.route === "nym"
              ? ` · via Nym${lookup.rttMs != null ? ` · ${(lookup.rttMs / 1000).toFixed(1)}s` : ""}`
              : lookup.route === "cache"
                ? " · cache"
                : lookup.route === "clearnet"
                  ? " · clearnet"
                  : ""
          }`;
  const toneColor =
    lookup.kind === "missing" || lookup.kind === "failed"
      ? "var(--fg-danger)"
      : lookup.kind === "found" && lookup.route === "nym"
        ? "var(--fg-nym)"
        : lookup.kind === "found" && lookup.route === "clearnet"
          ? "var(--fg-warning)"
          : "var(--fg-muted)";
  const body = (
    <>
      <div style={{ fontWeight: 600, color: "var(--fg-default)" }}>{lookup.name}</div>
      <div className={cstyles.small} style={{ color: toneColor, marginTop: "2px" }}>
        {line} {lookup.kind === "failed" && onRetry && <button type="button" onClick={onRetry}>Retry</button>}
      </div>
    </>
  );
  return lookup.kind === "found" ? (
    <button
      type="button"
      aria-label={`Pay ${lookup.name}`}
      onClick={() => onPick(lookup.name, lookup.address)}
      style={{
        display: "block",
        width: "100%",
        marginTop: "6px",
        padding: "10px 12px",
        background: "var(--bg-canvas)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-sm)",
        color: "inherit",
        cursor: "pointer",
        textAlign: "left",
      }}
    >
      {body}
    </button>
  ) : (
    <div role="status" style={{ padding: "8px 4px" }}>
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
      try {
        const result = await resolveZnsAlias(nameQuery, chain);
        if (cancelled) return;
        setLookup(
          result.ok
            ? { kind: "found", name: nameQuery, address: result.address, route: result.route, rttMs: result.rttMs }
            : result.reason === "network" || result.reason === "mixnet-unavailable"
              ? { kind: "failed", name: nameQuery }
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
