import React, { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import routes from "../../../constants/routes.json";
import { ZcashURITarget } from "../../../utils/uris";
import { PrivateNameError, parseSybyrReplyTo, resolvePrivateName, stripSybyrReplyTo } from "../../../utils/znsReverse";
import Button from "../../ui/Button";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import styles from "../Messages.module.css";
import { ValueTransferClass, ValueTransferKindEnum } from "../../appstate";
import { ContextApp } from "../../../context/ContextAppState";
import { useI18n } from "../../../i18n/i18n";
import Utils from "../../../utils/utils";
import { formatWhen } from "../../../utils/dates";
import { useCopy } from "../../common/useCopy";
import { StatusPill } from "../../ui/Badge";
import CopyInline from "../../ui/CopyInline";
import Icon from "../../ui/Icon";
import { splitReplyTo, transferState } from "../../history/transferText";
import { amountSign, shorten } from "../../history/components/TransferRow";
import { useDiscreet } from "../../common/useDiscreet";

type MessageCardProps = {
  vt: ValueTransferClass;
  /** The name the address is saved under, if it is. */
  contact?: string;
  names?: string;
  onOpen: () => void;
  /** Received since Messages was last open: lit for a moment. */
  fresh?: boolean;
};

/** One memo in the feed; pressing it opens its transfer. */
const MessageCard: React.FC<MessageCardProps> = ({ vt, contact, names, onOpen, fresh = false }) => {
  const { t, language } = useI18n();
  const { hide } = useDiscreet();
  const { info, fiat, currentWallet, readOnly, setSendTo } = useContext(ContextApp);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef<symbol | null>(null);
  const memoCopy = useCopy(1500);

  const incoming: boolean = vt.type === ValueTransferKindEnum.received;
  const failed: boolean = transferState(vt) === "failed";
  const { memo, replyTo } = splitReplyTo(vt.memos);
  const handle = incoming ? parseSybyrReplyTo(memo) : null;
  const displayMemo = handle ? stripSybyrReplyTo(memo) : memo;
  const canVerifyReply =
    !readOnly && !!currentWallet && (currentWallet.chain_name === "main" || currentWallet.chain_name === "test");
  useEffect(() => {
    setBusy(false);
    setError("");
    return () => {
      generation.current = null;
    };
  }, [handle, currentWallet?.id, currentWallet?.chain_name, readOnly]);

  async function reply() {
    if (busy || !handle || !currentWallet || readOnly) return;
    const request = Symbol();
    generation.current = request;
    setBusy(true);
    setError("");
    try {
      const result = await resolvePrivateName(handle, currentWallet.chain_name);
      if (request !== generation.current) return;
      const target = new ZcashURITarget(result.address);
      target.znsAlias = `${handle}.zcash`;
      setSendTo(target);
      navigate(routes.SEND);
    } catch (err) {
      if (request === generation.current) {
        setError(
          err instanceof PrivateNameError && err.reason === "mixnet-unavailable"
            ? "Nym mixnet is unavailable. Turn on Nym to verify this reply address."
            : err instanceof PrivateNameError && err.reason === "not-found"
              ? `${handle}.zcash is not registered on this network.`
              : "Could not verify the reply address via Nym",
        );
      }
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }

  const who: string = incoming
    ? t("messages.received")
    : contact
      ? t("messages.to", { name: contact })
      : t("messages.sent");
  // The value at the time of the transfer, which is in USD.
  const pastFiat: boolean = info.currencyName === "ZEC" && fiat.currency === "USD";

  return (
    <article className={`${styles.card} ${failed ? styles.failed : ""} ${fresh ? styles.fresh : ""}`}>
      <button type="button" className={styles.openCard} title={t("messages.open-hint")} onClick={onOpen}>
        <div className={styles.top}>
          <span className={`${styles.who} ${incoming ? styles.incoming : ""}`}>
            <Icon icon={incoming ? ArrowDownIcon : ArrowUpIcon} size="sm" />
            {who}
          </span>
          <span className={styles.when}>{vt.time ? formatWhen(vt.time, language, t) : ""}</span>
          {failed && <StatusPill tone="danger">{t("messages.failed")}</StatusPill>}
          <span className={styles.amount}>
            <span className={`${styles.zec} ${incoming ? styles.incoming : ""}`}>
              {hide(`${amountSign(vt)}${Utils.maxPrecisionTrimmed(vt.amount)} ${info.currencyName}`)}
            </span>
            {pastFiat && (
              <span className={styles.fiat} title={t("history.usd-at-time")}>
                {hide(Utils.getZecToUsdString(vt.zec_price || 0, vt.amount))}
              </span>
            )}
          </span>
        </div>

        {names && (
          <div
            className={styles.reply}
            style={{
              color: names.includes("clearnet")
                ? "var(--fg-warning)"
                : names.includes("via Nym")
                  ? "var(--fg-nym)"
                  : "var(--fg-muted)",
            }}
          >
            {hide(names)}
          </div>
        )}
        {handle && (
          <div className={styles.reply} style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <div style={{ color: "var(--fg-warning)" }}>
              Reply-To: {hide(`${handle}.zcash`)} · Unverified sender-supplied name
            </div>
            <div>Lookup checks the destination only. Anyone can include this name.</div>
          </div>
        )}
        <div className={styles.body}>{displayMemo}</div>
        {!!replyTo && <div className={styles.reply}>{t("history.reply-to", { name: shorten(replyTo) })}</div>}
      </button>

      {handle && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-8)", marginTop: "var(--space-4)" }}>
          {canVerifyReply && (
            <Button variant="secondary" size="small" busy={busy} onClick={reply}>
              Verify / Reply
            </Button>
          )}
          {error && (
            <span role="alert" style={{ color: "var(--fg-danger)", fontSize: "var(--text-xs)", overflowWrap: "anywhere" }}>
              {error}
            </span>
          )}
        </div>
      )}

      <div className={styles.foot}>
        {/* Its own press: copying the address does not open the transfer. */}
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
          {!!vt.address && (
            <CopyInline value={vt.address} display={shorten(vt.address)} label={t("history.copy-address")} mono />
          )}
        </span>
        <button
          type="button"
          className={styles.copyMemo}
          onClick={(e) => {
            e.stopPropagation();
            memoCopy.copy(displayMemo || memo, t("history.memocopied"));
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {t("messages.copy-memo")}
        </button>
      </div>
    </article>
  );
};

export default MessageCard;
