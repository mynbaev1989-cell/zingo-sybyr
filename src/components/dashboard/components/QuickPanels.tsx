import React, { useContext, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { QRCodeCanvas } from "qrcode.react";
import { ArrowUpDownIcon, CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { ContextApp } from "../../../context/ContextAppState";
import { useSwapService } from "../../../context/ContextSwapService";
import { useI18n } from "../../../i18n/i18n";
import routes from "../../../constants/routes.json";
import { ServerChainNameEnum } from "../../appstate";
import { SwapDirectionEnum } from "../../../swap/enums/SwapDirectionEnum";
import type { TokenEntryType } from "../../../swap/types/TokensResponseType";
import { ZcashURITarget } from "../../../utils/uris";
import Utils from "../../../utils/utils";
import { SendPageStateClass, ToAddrClass } from "../../appstate";
import SendConfirmModal from "../../send/components/SendConfirmModal";
import SendManyJsonType from "../../send/components/SendManyJSONType";
import NameResult, { type NameLookup, nameQueryOf, useNameLookup } from "../../send/components/NameResult";
import { detectSpoofRisk, isSameZnsAlias } from "../../../utils/zns";
import { canonicalZcashAddress } from "../../../utils/spoofShield";
import { recipientVerdict, type RecipientVerdict } from "../../send/recipientVerdict";
import { useSendFlow } from "../../send/useSendFlow";
import { useCopy } from "../../common/useCopy";
import { useDiscreet } from "../../common/useDiscreet";
import { isQuotableToken, isZecWrapper } from "../../swap/swapAssets";
import AssetPicker from "../../swap/AssetPicker";
import { contactTone } from "../../addressBook/contactKind";
import { shorten } from "../../history/components/TransferRow";
import Avatar from "../../ui/Avatar";
import Button from "../../ui/Button";
import { Card } from "../../ui/Card";
import Icon from "../../ui/Icon";
import IconButton from "../../ui/IconButton";
import TextField from "../../ui/TextField";
import styles from "../Dashboard.module.css";

type HeadProps = { title: string; dot?: string; link: string; onLink: () => void };

const PanelHead = ({ title, dot, link, onLink }: HeadProps) => (
  <div className={styles.cardHead}>
    <div className={styles.cardTitleRow}>
      {dot && <span className={styles.dot} style={{ background: dot }} />}
      <h2 className={styles.cardTitle}>{title}</h2>
    </div>
    <Button variant="text" size="small" onClick={onLink}>
      {link} →
    </Button>
  </div>
);

/** The wallet's first unified address, as a code to scan and text to copy. */
export const QuickReceive = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { addressesUnified } = useContext(ContextApp);
  const { copied, copy } = useCopy(1500);
  const address = (addressesUnified.find((a) => a.address_index === 0) ?? addressesUnified[0])?.encoded_address ?? "";

  return (
    <Card>
      <PanelHead
        title={t("dashboard.slot-receive")}
        dot="var(--fg-ironwood)"
        link={t("dashboard.all-addresses")}
        onLink={() => navigate(routes.RECEIVE)}
      />
      {address ? (
        <div className={styles.qrBox}>
          <div className={styles.qrPaper}>
            <QRCodeCanvas value={address} size={96} marginSize={0} aria-label={t("dashboard.qr-unified")} />
          </div>
          <div className={styles.qrCaption}>{t("dashboard.qr-unified")}</div>
          <div className={styles.copyRow}>
            <span className={styles.ellipsis}>{shorten(address)}</span>
            <Button
              variant="text"
              size="small"
              icon={copied ? CheckIcon : undefined}
              onClick={() => copy(address, t("history.addresscopied"))}
            >
              {t("settings.copy")}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.emptyRow}>{t("dashboard.no-address")}</div>
      )}
    </Card>
  );
};

type QuickSendProps = {
  sendTransaction: (sendJson: SendManyJsonType[]) => Promise<string>;
  followZnsAlias: (chain: ServerChainNameEnum, alias: string, address: string) => void;
};

/**
 * Pick a contact (or type an address or a Zcash name), an amount and a memo,
 * and review and send here. The checks, the fee, the ZNS lookups and the
 * confirmation are the Send screen's own (`useSendFlow`, `recipientVerdict`,
 * `SendConfirmModal`); Full Send opens that screen with what is typed.
 */
export const QuickSend = ({ sendTransaction, followZnsAlias }: QuickSendProps) => {
  const { t } = useI18n();
  const { discreet, hide } = useDiscreet();
  const navigate = useNavigate();
  const {
    addressBook,
    currentWallet,
    setSendTo,
    addressesUnified,
    addressesTransparent,
    info,
    totalBalance,
    mixnetView,
  } = useContext(ContextApp);
  // Zcash contacts on this wallet's network, as the Address Book files them.
  const contacts = useMemo(
    () =>
      addressBook
        .filter(
          (e) =>
            !e.own &&
            ![...addressesUnified, ...addressesTransparent].some((a) => a.encoded_address === e.address) &&
            (e.swapChain ?? "ZEC") === "ZEC" &&
            (e.chain ?? ServerChainNameEnum.mainChainName) === currentWallet?.chain_name,
        )
        .slice(0, 3),
    [addressBook, currentWallet?.chain_name, addressesUnified, addressesTransparent],
  );

  // One recipient, kept here rather than in the Send screen's form, so a send
  // being written there is left alone.
  const [page, setPage] = useState<SendPageStateClass>(() => new SendPageStateClass());
  const row: ToAddrClass = page.toaddrs[0];
  const [addressText, setAddressText] = useState<string>("");
  const [amountText, setAmountText] = useState<string>("");
  const [verdict, setVerdict] = useState<RecipientVerdict | null>(null);
  const [lookupRetry, setLookupRetry] = useState<number>(0);
  const chain: ServerChainNameEnum = currentWallet?.chain_name ?? ServerChainNameEnum.mainChainName;

  useEffect(() => {
    setPage(new SendPageStateClass());
    setAddressText("");
    setAmountText("");
    setVerdict(null);
    setLookupRetry(0);
  }, [currentWallet?.id, chain]);

  const replaceRows = (toaddrs: ToAddrClass[]) => {
    const next = new SendPageStateClass();
    next.toaddrs = toaddrs.length > 0 ? toaddrs : [new ToAddrClass()];
    setPage(next);
  };
  const update = (change: (toaddr: ToAddrClass) => void) => {
    change(row);
    replaceRows([row]);
  };
  const clear = () => {
    setPage(new SendPageStateClass());
    setAddressText("");
    setAmountText("");
    setVerdict(null);
  };

  const flow = useSendFlow({
    rows: page.toaddrs,
    rowStatuses: verdict
      ? { [row.id]: { valid: verdict.valid, addressKind: verdict.addressKind, publicReceiver: verdict.publicReceiver } }
      : {},
    replaceRows,
    sendTransaction,
    followZnsAlias,
  });

  useEffect(() => {
    let cancelled = false;
    recipientVerdict({
      to: row.to,
      amount: row.amount,
      memo: row.memo,
      fromAmount: flow.totalAmountAvailable,
      chain,
    }).then((v) => {
      if (cancelled) return;
      setVerdict(v);
      if (v.addressIsValid === 1 && !v.memoAllowed && row.memo !== "") {
        setPage((prev) => {
          const current = prev.toaddrs[0];
          if (!current || !current.memo) return prev;
          current.memo = "";
          const next = new SendPageStateClass();
          next.toaddrs = [current];
          return next;
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [row.to, row.amount, row.memo, flow.totalAmountAvailable, chain]);

  // A Zcash name is looked up as it is typed, and goes in once picked, as in Send.
  const spoofWarning: boolean = detectSpoofRisk(addressText);
  const lookup: NameLookup = useNameLookup(
    row.znsAlias || spoofWarning ? "" : nameQueryOf(addressText),
    chain,
    lookupRetry,
  );
  const targetAddress = row.to ? canonicalZcashAddress(row.to) : "";
  const contact = !targetAddress
    ? undefined
    : row.znsAlias
      ? (contacts.find((c) => !!c.znsAlias && isSameZnsAlias(c.znsAlias, row.znsAlias)) ??
        contacts.find((c) => !c.znsAlias && canonicalZcashAddress(c.address) === targetAddress))
      : contacts.find((c) => !c.znsAlias && canonicalZcashAddress(c.address) === targetAddress);
  const pickedName: string = contact?.label ?? row.znsAlias;

  const pick = (address: string, znsAlias: string) => {
    setAddressText(address);
    update((r) => {
      r.to = address;
      r.znsAlias = znsAlias;
    });
  };

  const typeAddress = (text: string) => {
    setAddressText(text);
    update((r) => {
      r.to = text.replace(/\s+/g, "");
      r.znsAlias = "";
    });
  };

  const typeAmount = (text: string) => {
    setAmountText(text);
    update((r) => {
      r.amount = text.trim() === "" ? 0 : Number(text.trim().replace(",", "."));
    });
  };

  const openSend = () => {
    if (row.to) {
      const target = new ZcashURITarget(row.to, row.amount > 0 ? row.amount : undefined, undefined);
      if (row.memo) target.memoString = row.memo;
      if (row.znsAlias) target.znsAlias = row.znsAlias;
      setSendTo(target);
    }
    navigate(routes.SEND);
  };

  const zec = (amount: number): string => `${Utils.maxPrecisionTrimmed(amount)} ${info.currencyName}`;
  const memoOff: boolean = !!verdict && verdict.addressIsValid === 1 && !verdict.memoAllowed;
  const problem: string = spoofWarning
    ? t("sybyr.spoof-chars")
    : verdict?.addressIsValid === -1 && lookup.kind === "none"
      ? t(verdict.addressError ?? "send.to-invalid")
      : verdict?.amountError
        ? t(verdict.amountError)
        : verdict?.memoError
          ? t(verdict.memoError)
          : flow.batchError;
  const nymOn: boolean = mixnetView.statusKey !== "mixnet.status.off";

  return (
    <Card>
      <SendConfirmModal
        sendPageState={page}
        totalBalance={totalBalance}
        info={info}
        sendTransaction={flow.sendAndFollowNames}
        closeModal={flow.closeModal}
        znsChecks={flow.znsChecks}
        goneNames={flow.goneNames}
        modalIsOpen={flow.modalIsOpen}
        clearToAddrs={clear}
        sendFee={flow.sendFee}
        currencyName={info.currencyName}
      />
      <PanelHead title={t("dashboard.slot-send")} link={t("dashboard.full-send")} onLink={openSend} />
      <div className={styles.quickBody}>
        {!discreet && contacts.length > 0 && (
          <div className={styles.miniContacts} role="group" aria-label={t("dashboard.quick-contacts")}>
            {contacts.map((c) => (
              <button
                key={`${c.label}:${c.znsAlias ?? ""}:${c.address}`}
                type="button"
                aria-pressed={contact === c}
                className={`${styles.miniContact} ${contact === c ? styles.miniContactActive : ""}`}
                onClick={() => (contact === c ? pick("", "") : pick(c.address, c.znsAlias ?? ""))}
                title={c.label}
              >
                <Avatar tone={contactTone(c.label)} name={c.label} />
                <span className={`${styles.ellipsis} ${styles.miniContactLabel}`}>{c.label}</span>
              </button>
            ))}
          </div>
        )}
        {pickedName ? (
          <div className={styles.widgetLabel}>
            <span className={styles.ellipsis}>{t("dashboard.quick-to", { name: hide(pickedName) })}</span>
            <span className={styles.ellipsis}>{shorten(row.to)}</span>
            {(!contact || discreet) && (
              <IconButton icon={XIcon} label={t("sendscreen.clear-recipient")} onClick={() => pick("", "")} />
            )}
          </div>
        ) : (
          <>
            <TextField
              aria-label={t("dashboard.quick-address")}
              placeholder={t("dashboard.quick-address")}
              mono
              value={addressText}
              tone={spoofWarning || (verdict?.addressIsValid === -1 && lookup.kind === "none") ? "invalid" : "neutral"}
              onChange={(e) => typeAddress(e.target.value)}
            />
            {lookup.kind !== "none" && (
              <NameResult
                lookup={lookup}
                contact={
                  lookup.kind === "found"
                    ? (addressBook.find(
                        (e) =>
                          !e.own &&
                          (!e.chain || e.chain === chain) &&
                          !!e.znsAlias &&
                          isSameZnsAlias(e.znsAlias, lookup.name),
                      )?.label ??
                      addressBook.find(
                        (e) =>
                          !e.own &&
                          !e.znsAlias &&
                          (!e.chain || e.chain === chain) &&
                          canonicalZcashAddress(e.address) === canonicalZcashAddress(lookup.address),
                      )?.label)
                    : undefined
                }
                onPick={(name, address) => pick(address, name)}
                onRetry={() => setLookupRetry((v) => v + 1)}
              />
            )}
          </>
        )}
        <TextField
          aria-label={t("dashboard.quick-amount")}
          placeholder={t("dashboard.quick-amount")}
          inputMode="decimal"
          value={amountText}
          onChange={(e) => typeAmount(e.target.value)}
        />
        <TextField
          aria-label={t("dashboard.quick-memo")}
          placeholder={memoOff ? t("sendscreen.memo-off") : t("dashboard.quick-memo")}
          disabled={memoOff}
          value={memoOff ? "" : row.memo}
          onChange={(e) => update((r) => (r.memo = e.target.value))}
        />
        {!!problem && <div className={styles.quickProblem}>{problem}</div>}
        {!problem && (flow.priced || flow.pricing) && (
          <div className={styles.quickFee} data-testid="quick-fee">
            {flow.priced
              ? `${t("send.network-fee")} ${zec(flow.sendFee)} · ${t("send.total")} ${zec(flow.totalWithFee)}`
              : t("sendscreen.calculating-fee")}
          </div>
        )}
        <Button
          variant={nymOn ? "nym" : "primary"}
          disabled={!flow.canReview || spoofWarning}
          busy={flow.checkingNames}
          onClick={flow.openModal}
        >
          {flow.checkingNames ? t("sendscreen.checking-names") : t("sendscreen.review-send")}
        </Button>
      </div>
    </Card>
  );
};

const DEFAULT_TOKEN = "BTC.BTC";

/** Pick the other asset, the way round and the amount, and Swap opens with them filled in. */
export const QuickSwap = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setSwapTo } = useContext(ContextApp);
  const swapService = useSwapService();
  const [direction, setDirection] = useState<SwapDirectionEnum>(SwapDirectionEnum.Outbound);
  const [tokens, setTokens] = useState<TokenEntryType[] | null>(null);
  const [token, setToken] = useState<TokenEntryType | null>(null);
  const [amount, setAmount] = useState<string>("");
  const [picking, setPicking] = useState<boolean>(false);
  const outbound = direction === SwapDirectionEnum.Outbound;

  // The catalog of this direction, as the Swap screen filters it.
  useEffect(() => {
    if (!swapService) return;
    let live = true;
    setTokens(null);
    swapService
      .listRoutableTokens(outbound ? "outbound" : "inbound")
      .then((all) => {
        if (!live) return;
        const catalog = all.filter((x) => isQuotableToken(x) && !(outbound && isZecWrapper(x)));
        setTokens(catalog);
        setToken(
          (cur) =>
            catalog.find((x) => x.identifier === cur?.identifier) ??
            catalog.find((x) => x.identifier === DEFAULT_TOKEN) ??
            catalog[0] ??
            null,
        );
      })
      .catch(() => live && setTokens([]));
    return () => {
      live = false;
    };
  }, [swapService, outbound]);

  const open = () => {
    if (token) {
      setSwapTo({
        address: "",
        swapChain: token.chain,
        swapKitId: token.identifier,
        direction,
        amount: amount || undefined,
      });
    }
    navigate(routes.SWAP);
  };

  const tokenPill = (
    <Button
      variant="secondary"
      size="small"
      disabled={!tokens || tokens.length === 0}
      onClick={() => setPicking(true)}
      aria-label={t("dashboard.quick-asset")}
    >
      {token?.ticker ?? token?.symbol ?? "…"}
      <Icon icon={ChevronDownIcon} size="sm" />
    </Button>
  );
  const zecPill = <span className={styles.poolsCount}>ZEC</span>;

  return (
    <Card>
      <PanelHead
        title={t("dashboard.slot-swap")}
        link={t("dashboard.full-swap")}
        onLink={() => navigate(routes.SWAP)}
      />
      <div className={styles.quickBody}>
        <div className={styles.swapBox}>
          <div className={styles.swapBoxMain}>
            <span className={styles.widgetLabel}>{t("dashboard.quick-pay")}</span>
            <TextField
              aria-label={t("dashboard.quick-pay")}
              placeholder="0"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          {outbound ? zecPill : tokenPill}
        </div>
        <IconButton
          icon={ArrowUpDownIcon}
          label={t("dashboard.quick-flip")}
          className={styles.swapFlip}
          onClick={() => setDirection(outbound ? SwapDirectionEnum.Inbound : SwapDirectionEnum.Outbound)}
        />
        <div className={styles.swapBox}>
          <div className={styles.swapBoxMain}>
            <span className={styles.widgetLabel}>{t("dashboard.quick-receive")}</span>
            <span className={styles.muted}>{t("dashboard.quote-in-swap")}</span>
          </div>
          {outbound ? tokenPill : zecPill}
        </div>
        <Button variant="primary" disabled={!token} onClick={open}>
          {t("dashboard.open-swap")} →
        </Button>
      </div>
      {tokens && (
        <AssetPicker
          tokens={tokens}
          selected={token}
          modalIsOpen={picking}
          closeModal={() => setPicking(false)}
          onSelect={(x) => {
            setToken(x);
            setPicking(false);
          }}
        />
      )}
    </Card>
  );
};

/** Which panel the right column shows, falling back where the wallet cannot use it. */
export const effectiveSlot = (
  slot: "server" | "receive" | "send" | "swap" | "none",
  readOnly: boolean,
  chain: string | undefined,
): "server" | "receive" | "send" | "swap" | "none" => {
  // A view-only wallet cannot spend, and SwapKit routes nothing off mainnet.
  if (readOnly && (slot === "send" || slot === "swap")) return "receive";
  if (slot === "swap" && chain !== ServerChainNameEnum.mainChainName) return "receive";
  return slot;
};
