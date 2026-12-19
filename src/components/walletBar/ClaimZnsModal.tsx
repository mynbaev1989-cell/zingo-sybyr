import React, { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import routes from "../../constants/routes.json";
import { ContextApp } from "../../context/ContextAppState";
import { ipcRenderer, native } from "../../electronBridge";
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

const terms = [1, 2, 3, 4, 5]
  .map((years) => ({
    value: years + "y",
    label: years === 1 ? "1 year" : years + " years",
  }))
  .concat({ value: "forever", label: "Forever" });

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
  const navigate = useNavigate();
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
  const valid = validZnsName(name) && addresses.includes(address) && terms.some((t) => t.value === term);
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
      return setError(`The claim memo exceeds ${MAX_MEMO_LENGTH} bytes. Choose a shorter address or name.`);
    }
    // Защита от повторной оплаты, пока прошлая отправка claim для того же имени ещё в mempool или только что подтвердилась.
    if (hasDuplicateClaim(name)) {
      return setError("A pending claim payment with this memo is already in flight. Check History before paying again.");
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await owns(address))) {
        if (mounted.current) setError("Choose an address belonging to this wallet.");
        return;
      }
      if (!mounted.current) return;
      // На testnet кошелёк не обновляет курс ZEC в фоне.
      const rate = zecPrice > 0 ? zecPrice : JSON.parse(await native.zec_price_over_mixnet()).current_price;
      if (!mounted.current) return;
      if (!Number.isFinite(rate) || rate <= 0) return setError("No ZEC/USD rate available. Try again via Nym.");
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
      if (result.available === false) return setError(name + ".zcash is already registered.");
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
        return setError("The treasury has no valid shielded receiver on this network.");
      }
      setQuote({ ...result, expires: Date.now() + 5 * 60_000 });
    } catch {
      if (mounted.current) {
        setError("Could not get a valid claim quote via Nym. Check the connection and try again.");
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
      setError("A pending claim payment with this memo is already in flight. Check History before paying again.");
      return;
    }
    if (Date.now() >= quote.expires) {
      edit();
      setError("The quote expired. Check the name and price again.");
      return;
    }
    const target = new ZcashURITarget(quote.treasuryAddress, ready / 1e8, quote.memo);
    target.label = "ZNS claim · " + name + ".zcash";
    target.message = "Keep the amount and memo unchanged. Leave Reply-To off.";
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
              setError("Registration verified. Could not rename this wallet. Retry without paying again.");
            }
            return;
          }
        }
        if (mounted.current) setVerified(true);
      } catch (err) {
        if (mounted.current) {
          setError(
            err instanceof PrivateNameError && err.reason === "mixnet-unavailable"
              ? "Nym mixnet is unavailable. Turn on Nym and retry without paying again."
              : "Registration could not be verified for this address yet. Check again later without paying again.",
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
              Done
            </Button>
          ) : (
            <>
              <Button variant="quiet" disabled={busy} onClick={finish}>
                Stop tracking
              </Button>
              <Button variant="nym" busy={busy} disabled={!confirmed} onClick={verify}>
                Verify registration
              </Button>
            </>
          )
        }
      >
        {verified ? (
          <p role="status">Registration verified.{rename && " Wallet renamed."}</p>
        ) : (
          <>
            <p>
              {confirmed
                ? "Payment confirmed. Check that the registry points to your address."
                : "Waiting for a matching confirmed payment. Check Send or History before paying again."}
            </p>
            <p>Tracking ends when you switch wallets or close the app. Stopping does not cancel a payment.</p>
            <Checkbox
              checked={rename}
              disabled={busy}
              onChange={(e) => {
                const next = e.target.checked;
                setRename(next);
                setPending({ ...pending, rename: next });
              }}
              label={<span style={{ overflowWrap: "anywhere" }}>Use {alias} as my wallet name</span>}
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
      title="Claim .zcash name"
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          {ready ? (
            <Button variant="primary" disabled={hasDraft || insufficient} onClick={review}>
              Review in Send
            </Button>
          ) : (
            <Button variant="nym" busy={busy} disabled={!valid || hasDraft} onClick={check}>
              Check via Nym
            </Button>
          )}
        </>
      }
    >
      <TextField
        label="Name"
        value={name}
        placeholder="alice"
        autoFocus
        disabled={busy}
        tone={name && !validZnsName(name) ? "warning" : "neutral"}
        help="Enter 1–63 lowercase letters a–z or digits, without .zcash."
        onChange={(e) => {
          edit();
          setName(e.target.value);
        }}
      />
      <Select
        label="Registration period"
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
          label="Receiving address"
          value={address}
          disabled={busy}
          options={addresses.map((a) => ({ value: a, label: Utils.trimToSmall(a, 12) }))}
          onChange={(e) => {
            edit();
            setSelected(e.target.value);
          }}
          help="Registration publicly links this address to your name."
        />
      ) : (
        <AlertBanner tone="warning">Create a shielded Unified Address in Receive first.</AlertBanner>
      )}
      {hasDraft && <AlertBanner tone="warning">Finish or clear your existing Send draft first.</AlertBanner>}
      {insufficient && (
        <AlertBanner tone="warning">Insufficient spendable balance to cover this claim and network fee.</AlertBanner>
      )}
      {error && <AlertBanner tone="warning">{error}</AlertBanner>}
      {ready && quote && (
        <>
          <p role="status" className={styles.available}>
            {name}.zcash is available via Nym
          </p>
          <p className={styles.price}>
            The registry price is USD {quote.usdPrice}. Including the 2% buffer, you pay{" "}
            {Utils.maxPrecisionTrimmed(ready / 1e8)} {chain === "test" ? "TAZ" : "ZEC"}. Network fee calculated in Send.
          </p>
          <details className={styles.details}>
            <summary className={styles.summary}>
              Check the treasury address and memo from your resolver
            </summary>
            <p className={styles.monoLine}>{quote.treasuryAddress}</p>
            <p className={styles.monoLineLast}>{quote.memo}</p>
          </details>
          <div className={styles.renameWrap}>
            <Checkbox
              checked={rename}
              onChange={(e) => setRename(e.target.checked)}
              label={<span style={{ overflowWrap: "anywhere" }}>Use {name}.zcash as my wallet name</span>}
            />
          </div>
          <p className={styles.note}>
            No active registration was found; protected names may require an access code (zns-mint refunds rejected
            claims minus fees). Keep the amount and memo unchanged and leave Reply-To off. After confirmation, open the
            wallet menu and select Check registration to verify the name{rename && " and rename this wallet"}.
          </p>
        </>
      )}
    </Modal>
  );
}
