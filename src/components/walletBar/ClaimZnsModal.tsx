import React, { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import routes from "../../constants/routes.json";
import { ContextApp } from "../../context/ContextAppState";
import { ipcRenderer, native } from "../../electronBridge";
import { useI18n } from "../../i18n/i18n";
import { ZcashURITarget } from "../../utils/uris";
import Utils from "../../utils/utils";
import { PrivateNameError, matchesChain, resolvePrivateName, validZnsName } from "../../utils/znsReverse";
import { AddressKindEnum, ToAddrClass, WalletType } from "../appstate";
import { MAX_MEMO_LENGTH } from "../send/recipientVerdict";
import { useSwapAddresses } from "../swap/useSwapAddresses";
import AlertBanner from "../ui/AlertBanner";
import Button from "../ui/Button";
import { Checkbox } from "../ui/Choice";
import { Modal } from "../ui/Modal";
import Select from "../ui/Select";
import TextField from "../ui/TextField";
import styles from "./ClaimZnsModal.module.css";

const TERM_VALUES = ["1y", "2y", "3y", "4y", "5y", "forever"] as const;
const PENDING_CLAIM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const pendingClaimKey = (walletId: number, chain: string) => `sybyr:pendingClaim:${walletId}:${chain}`;

type Quote = {
  ok: true;
  name: string;
  term: string;
  available: boolean;
  treasuryAddress: string;
  memo: string;
  estimatedZats: number | null;
  usdPrice: number;
  route: string;
};

export type PendingClaim = {
  quote: Quote;
  address: string;
  rename: boolean;
  previousIds: Set<string>;
};

export function savePendingClaim(walletId: number, chain: string, claim: PendingClaim | null): void {
  try {
    const key = pendingClaimKey(walletId, chain);
    if (!claim) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(
      key,
      JSON.stringify({
        quote: claim.quote,
        address: claim.address,
        rename: claim.rename,
        previousIds: Array.from(claim.previousIds),
        savedAt: Date.now(),
      }),
    );
  } catch {
    // Ignore storage errors (private mode / quota); in-memory tracking still works.
  }
}

export function loadPendingClaim(walletId: number, chain: string): PendingClaim | null {
  try {
    const raw = window.localStorage.getItem(pendingClaimKey(walletId, chain));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > PENDING_CLAIM_TTL_MS) {
      window.localStorage.removeItem(pendingClaimKey(walletId, chain));
      return null;
    }
    const q = parsed.quote;
    const addr = parsed.address;
    if (
      !q ||
      typeof q !== "object" ||
      typeof addr !== "string" ||
      !validZnsName(q.name) ||
      !TERM_VALUES.includes(q.term) ||
      !matchesChain(addr, chain) ||
      !matchesChain(q.treasuryAddress, chain) ||
      q.memo !== `ZNS:claim:${q.term}:${q.name}:${addr}` ||
      !Number.isSafeInteger(q.estimatedZats) ||
      q.estimatedZats <= 0 ||
      !Number.isFinite(q.usdPrice) ||
      q.usdPrice <= 0
    ) {
      window.localStorage.removeItem(pendingClaimKey(walletId, chain));
      return null;
    }
    const prevIds = Array.isArray(parsed.previousIds)
      ? parsed.previousIds.filter((s: unknown): s is string => typeof s === "string")
      : [];
    return {
      quote: {
        ok: true,
        name: q.name,
        term: q.term,
        available: true,
        treasuryAddress: q.treasuryAddress,
        memo: q.memo,
        estimatedZats: q.estimatedZats,
        usdPrice: q.usdPrice,
        route: "nym",
      },
      address: addr,
      rename: parsed.rename === true,
      previousIds: new Set(prevIds),
    };
  } catch {
    return null;
  }
}

type Props = {
  currentWallet: WalletType;
  renameWallet: (id: number, alias: string) => Promise<void>;
  pending: PendingClaim | null;
  setPending: (claim: PendingClaim | null) => void;
  onClose: () => void;
};

const owns = async (address: string) => JSON.parse(await native.check_my_address(address))?.is_wallet_address === true;

export default function ClaimZnsModal({ currentWallet, renameWallet, pending, setPending, onClose }: Props) {
  const { addressesUnified, zecPrice, sendPageState, setSendTo, valueTransfers, totalBalance } = useContext(ContextApp);
  const { t } = useI18n();
  const navigate = useNavigate();
  const terms = [1, 2, 3, 4, 5]
    .map((years) => ({
      value: years + "y",
      label:
        years === 1
          ? t("sybyr.claim-period-1y")
          : years === 5
            ? t("sybyr.claim-period-5y")
            : t("sybyr.claim-period-ny", { years }),
    }))
    .concat({ value: "forever", label: t("sybyr.claim-period-forever") });
  const chain = currentWallet.chain_name;
  const swaps = useSwapAddresses();
  const addresses = addressesUnified
    .filter((a) => a.has_orchard || a.has_sapling)
    .map((a) => a.encoded_address)
    .filter((a) => matchesChain(a, chain) && !swaps.has(a));
  const [selected, setSelected] = useState("");
  const address = (selected && addresses.includes(selected) ? selected : addresses[0]) ?? "";
  const [name, setName] = useState("");
  const [term, setTerm] = useState("1y");
  const [rename, setRename] = useState(pending?.rename ?? false);
  const [quote, setQuote] = useState<(Quote & { expires: number }) | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [verified, setVerified] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const hasDraft = sendPageState.toaddrs.some(ToAddrClass.hasContent);
  const valid = validZnsName(name) && addresses.includes(address) && TERM_VALUES.includes(term as (typeof TERM_VALUES)[number]);
  const memo = `ZNS:claim:${term}:${name}:${address}`;
  const ready = quote && valid && quote.memo === memo ? quote.estimatedZats : null;
  // Require strictly more than the claim price because ZIP-317 adds a non-zero network fee.
  const insufficient = ready !== null && Math.round(totalBalance.totalSpendableBalance * 1e8) <= ready;
  const edit = () => {
    setQuote(null);
    setError("");
    setRename(false);
  };

  const hasDuplicateClaim = (targetName: string): boolean => {
    const isClaimForName = (m: string) => {
      const parts = m.split(":");
      return parts.length >= 5 && parts[0] === "ZNS" && parts[1] === "claim" && parts[3] === targetName;
    };
    const nowSec = Date.now() / 1000;
    return valueTransfers.some((v) => {
      if (v.type !== "sent" || v.status === "failed" || !v.memos?.some(isClaimForName)) return false;
      if (v.status !== "confirmed") return true;
      // Block accidental double-payment right after confirmation while zns-mint is still indexing the block.
      return typeof v.time === "number" && v.time > 0 && nowSec - v.time < 600;
    });
  };

  const check = async () => {
    if (!valid || busy || busyRef.current) return;
    // Все поля прошли ASCII-фильтр, поэтому длина совпадает с числом байт UTF-8.
    // Согласовано с MAX_MEMO_LENGTH (511) в recipientVerdict.ts, чтобы Send принял мемо без отказа.
    if (memo.length > MAX_MEMO_LENGTH) {
      return setError(t("sybyr.claim-err-memo", { max: MAX_MEMO_LENGTH }));
    }
    // Защита от повторной оплаты, пока прошлая отправка claim для того же имени ещё в mempool или только что подтвердилась.
    if (hasDuplicateClaim(name)) {
      return setError(t("sybyr.claim-err-inflight"));
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await owns(address))) {
        if (mounted.current) setError(t("sybyr.claim-err-own"));
        return;
      }
      if (!mounted.current) return;
      // На testnet кошелёк не обновляет курс ZEC в фоне.
      const rate = zecPrice > 0 ? zecPrice : JSON.parse(await native.zec_price_over_mixnet()).current_price;
      if (!mounted.current) return;
      if (!Number.isFinite(rate) || rate <= 0) return setError(t("sybyr.claim-err-rate"));
      const result: Quote | { ok: false; reason: string } = await ipcRenderer.invoke(
        "zns:claimInfo",
        name,
        term,
        address,
        chain,
        { zecUsdPrice: rate },
      );
      if (!mounted.current) return;
      if (
        !result?.ok ||
        result.route !== "nym" ||
        result.name !== name ||
        result.term !== term ||
        result.memo !== memo
      ) {
        throw new Error();
      }
      if (result.available === false) return setError(t("sybyr.claim-err-taken", { name }));
      const cents = Math.round(rate * 100);
      const expectedZats =
        Number.isSafeInteger(cents) && cents > 0 && Number.isSafeInteger(result.usdPrice) && result.usdPrice > 0
          ? Number((BigInt(result.usdPrice) * BigInt(100000000) * BigInt(102) + BigInt(cents) - BigInt(1)) / BigInt(cents))
          : -1;
      if (
        result.available !== true ||
        !matchesChain(result.treasuryAddress, chain) ||
        !Number.isSafeInteger(result.estimatedZats) ||
        !result.estimatedZats ||
        result.estimatedZats < 0 ||
        result.estimatedZats !== expectedZats ||
        !Number.isFinite(result.usdPrice) ||
        result.usdPrice <= 0
      )
        throw new Error();
      const info = await Utils.getAddressInfo(result.treasuryAddress, chain);
      if (!mounted.current) return;
      if (
        info?.kind !== AddressKindEnum.unified ||
        !info.receivers.some((r) => r === "orchard" || r === "ironwood")
      ) {
        return setError(t("sybyr.claim-err-treasury"));
      }
      setQuote({ ...result, expires: Date.now() + 5 * 60_000 });
    } catch {
      if (mounted.current) {
        setError(t("sybyr.claim-err-quote"));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const review = () => {
    if (!ready || !quote || hasDraft || insufficient) return;
    if (hasDuplicateClaim(name)) {
      edit();
      setError(t("sybyr.claim-err-inflight"));
      return;
    }
    if (Date.now() >= quote.expires) {
      edit();
      setError(t("sybyr.claim-err-expired"));
      return;
    }
    const target = new ZcashURITarget(quote.treasuryAddress, ready / 1e8, quote.memo);
    target.label = t("sybyr.claim-target-label", { alias: name });
    target.message = t("sybyr.claim-target-message");
    setPending({
      quote,
      address,
      rename,
      previousIds: new Set(valueTransfers.filter((v) => v.memos?.includes(quote.memo)).map((v) => v.txid)),
    });
    setSendTo(target);
    onClose();
    navigate(routes.SEND);
  };

  if (pending) {
    const { quote: paid, previousIds } = pending;
    const alias = paid.name + ".zcash";
    // Send редактируемый. Сверяем фактический платёж и запись реестра до переименования.
    const confirmed = valueTransfers.some(
      (v) =>
        v.type === "sent" &&
        v.status === "confirmed" &&
        v.txid &&
        !previousIds.has(v.txid) &&
        v.address === paid.treasuryAddress &&
        Math.round(v.amount * 1e8) === paid.estimatedZats &&
        v.memos?.length === 1 &&
        v.memos[0] === paid.memo,
    );
    const verify = async () => {
      if (!confirmed || busy || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError("");
      try {
        const result = await resolvePrivateName(paid.name, chain, { builtInOnly: true });
        if (!mounted.current) return;
        if (result.address !== pending.address || !(await owns(result.address))) throw new Error();
        if (!mounted.current) return;
        if (rename) {
          try {
            await renameWallet(currentWallet.id, alias);
          } catch {
            if (mounted.current) {
              setError(t("sybyr.claim-err-rename"));
            }
            return;
          }
        }
        savePendingClaim(currentWallet.id, chain, null);
        if (mounted.current) setVerified(true);
      } catch (err) {
        if (mounted.current) {
          setError(
            err instanceof PrivateNameError && err.reason === "mixnet-unavailable"
              ? t("sybyr.claim-err-nym")
              : t("sybyr.claim-err-unverified"),
          );
        }
      } finally {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      }
    };
    const finish = () => {
      setPending(null);
      onClose();
    };
    return (
      <Modal
        isOpen
        title={alias}
        onClose={verified ? finish : onClose}
        dismissible={!busy}
        footer={
          verified ? (
            <Button variant="primary" onClick={finish}>
              {t("sendscreen.done")}
            </Button>
          ) : (
            <>
              <Button variant="quiet" disabled={busy} onClick={finish}>
                {t("sybyr.claim-stop-tracking")}
              </Button>
              <Button variant="nym" busy={busy} disabled={!confirmed} onClick={verify}>
                {t("sybyr.claim-verify-btn")}
              </Button>
            </>
          )
        }
      >
        {verified ? (
          <p role="status">{rename ? t("sybyr.claim-verified-renamed") : t("sybyr.claim-verified")}</p>
        ) : (
          <>
            <p>{confirmed ? t("sybyr.claim-wait-confirmed") : t("sybyr.claim-wait-pending")}</p>
            <p>{t("sybyr.claim-tracking-note")}</p>
            <Checkbox
              checked={rename}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setRename(next);
                setPending({ ...pending, rename: next });
              }}
              label={<span style={{ overflowWrap: "anywhere" }}>{t("sybyr.claim-rename-label", { alias })}</span>}
            />
            {error && <AlertBanner tone="warning">{error}</AlertBanner>}
          </>
        )}
      </Modal>
    );
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t("sybyr.claim-title")}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {t("cancel")}
          </Button>
          {ready ? (
            <Button variant="primary" disabled={hasDraft || insufficient} onClick={review}>
              {t("sybyr.claim-review-send")}
            </Button>
          ) : (
            <Button variant="nym" busy={busy} disabled={!valid || hasDraft} onClick={check}>
              {t("sybyr.claim-check-nym")}
            </Button>
          )}
        </>
      }
    >
      <TextField
        label={t("sybyr.claim-name-label")}
        value={name}
        placeholder="alice"
        autoFocus
        disabled={busy}
        tone={name && !validZnsName(name) ? "warning" : "neutral"}
        help={t("sybyr.claim-name-help")}
        onChange={(e) => {
          edit();
          setName(e.target.value);
        }}
      />
      <Select
        label={t("sybyr.claim-period-label")}
        options={terms}
        value={term}
        disabled={busy}
        onChange={(e) => {
          edit();
          setTerm(e.target.value);
        }}
      />
      {addresses.length ? (
        <Select
          label={t("sybyr.claim-address-label")}
          value={address}
          disabled={busy}
          options={addresses.map((a) => ({ value: a, label: Utils.trimToSmall(a, 12) }))}
          onChange={(e) => {
            edit();
            setSelected(e.target.value);
          }}
          help={t("sybyr.claim-address-help")}
        />
      ) : (
        <AlertBanner tone="warning">{t("sybyr.claim-create-ua")}</AlertBanner>
      )}
      {hasDraft && <AlertBanner tone="warning">{t("sybyr.claim-clear-draft")}</AlertBanner>}
      {insufficient && <AlertBanner tone="warning">{t("sybyr.claim-insufficient")}</AlertBanner>}
      {error && <AlertBanner tone="warning">{error}</AlertBanner>}
      {ready && quote && (
        <>
          <p role="status" className={styles.available}>
            {t("sybyr.claim-available", { name })}
          </p>
          <p className={styles.price}>
            {t("sybyr.claim-price", {
              usd: quote.usdPrice,
              amount: Utils.maxPrecisionTrimmed(ready / 1e8),
              currency: chain === "test" ? "TAZ" : "ZEC",
            })}
          </p>
          <details className={styles.details}>
            <summary className={styles.summary}>{t("sybyr.claim-details-summary")}</summary>
            <p className={styles.monoLine}>{quote.treasuryAddress}</p>
            <p className={styles.monoLineLast}>{quote.memo}</p>
          </details>
          <div className={styles.renameWrap}>
            <Checkbox
              checked={rename}
              onChange={(e) => setRename(e.target.checked)}
              label={
                <span style={{ overflowWrap: "anywhere" }}>
                  {t("sybyr.claim-rename-label", { alias: `${name}.zcash` })}
                </span>
              }
            />
          </div>
          <p className={styles.note}>{rename ? t("sybyr.claim-note-rename") : t("sybyr.claim-note")}</p>
        </>
      )}
    </Modal>
  );
}
