import React, { useContext, useEffect, useRef, useState } from "react";
import { ContextApp } from "../../../context/ContextAppState";
import { detectSpoofRisk } from "../../../utils/zns";
import { PrivateNameError, resolvePrivateName, routeLabel } from "../../../utils/znsReverse";
import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import { native } from "../../../electronBridge";
import { useI18n } from "../../../i18n/i18n";
import Button from "../../ui/Button";
import Icon from "../../ui/Icon";
import { Modal } from "../../ui/Modal";
import TextField from "../../ui/TextField";
import styles from "../Receive.module.css";

type VerifyAddressModalProps = {
  onClose: () => void;
};

/** A pasted payment URI checks the address it pays. */
const addressOf = (input: string): string => {
  const trimmed: string = input.replace(/\s+/g, "");
  return trimmed.toLowerCase().startsWith("zcash:") ? trimmed.slice("zcash:".length).split("?")[0] : trimmed;
};

/** Asks zingolib whether an address was derived by the open wallet's keys. */
const VerifyAddressModal = ({ onClose }: VerifyAddressModalProps) => {
  const { t } = useI18n();
  const [input, setInput] = useState<string>("");
  const [mine, setMine] = useState<boolean | null>(null);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const address: string = addressOf(input);
  const isName = !/^zcash:/i.test(input.trim()) && input.includes(".");
  const { currentWallet } = useContext(ContextApp);
  const [route, setRoute] = useState("");
  const generation = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      generation.current = null;
    },
    [],
  );

  const verify = async () => {
    if (busy || !address) return;
    const request = Symbol();
    generation.current = request;
    setBusy(true);
    setRoute("");
    setError("");
    setMine(null);
    try {
      let target = address;
      if (isName) {
        // Поддерживаем регистронезависимые .zcash и .zec алиасы, как в Send.
        const name = detectSpoofRisk(input)
          ? undefined
          : /^([a-z0-9]{1,63})\.(?:zcash|zec)$/i.exec(input.trim())?.[1]?.toLowerCase();
        if (!name || !currentWallet) {
          throw new Error("Could not verify: use plain Latin letters and numbers like alice.zcash or alice.zec");
        }
        const resolved = await resolvePrivateName(name, currentWallet.chain_name);
        if (request !== generation.current) return;
        target = resolved.address;
        setRoute(routeLabel(resolved.route, resolved.rttMs));
      }
      const answer: { is_wallet_address?: boolean } = JSON.parse(await native.check_my_address(target));
      if (request === generation.current) setMine(answer.is_wallet_address === true);
    } catch (err) {
      if (request === generation.current) {
        if (err instanceof PrivateNameError && err.reason === "mixnet-unavailable") {
          setError("Nym mixnet is unavailable. Turn on Nym to verify this name.");
        } else if (err instanceof PrivateNameError && err.reason === "not-found") {
          setError("No Zcash name registration found on this network.");
        } else {
          const message = String(err instanceof Error ? err.message : err);
          setError(
            isName && !message.startsWith("Could not verify:") ? "Could not verify this name via Nym" : message,
          );
        }
      }
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t("receive.verify-title")}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant={isName ? "nym" : "primary"} busy={busy} disabled={!address} onClick={verify}>
            {isName ? "Verify via Nym" : t("verify")}
          </Button>
        </>
      }
    >
      <p className={styles.verifySub}>{t("receive.verify-sub")}</p>
      <TextField
        mono
        placeholder="Address or name.zcash"
        aria-label={t("receive.address")}
        value={input}
        tone={error ? "invalid" : "neutral"}
        help={error || undefined}
        onChange={(e) => {
          generation.current = null;
          setBusy(false);
          setRoute("");
          setInput(e.target.value);
          setMine(null);
          setError("");
        }}
        onKeyDown={(e) => e.key === "Enter" && !!address && !busy && verify()}
      />
      {route && (
        <p
          className={styles.verifySub}
          style={{
            color: route.includes("clearnet")
              ? "var(--fg-warning)"
              : route.includes("via Nym")
                ? "var(--fg-nym)"
                : "var(--fg-muted)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {route}
        </p>
      )}
      {mine !== null && (
        <div className={`${styles.verifyResult} ${mine ? styles.verifyMine : styles.verifyNotMine}`} role="status">
          <Icon icon={mine ? CircleCheckIcon : CircleXIcon} size="sm" />
          <span>{mine ? t("receive.verification-success") : t("receive.verification-failure")}</span>
        </div>
      )}
    </Modal>
  );
};

export default VerifyAddressModal;
