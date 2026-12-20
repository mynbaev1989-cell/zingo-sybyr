import React, { useEffect, useState } from "react";
import { ServerChainNameEnum } from "../../appstate";
import { useI18n } from "../../../i18n/i18n";
import { canonicalZcashAddress } from "../../../utils/spoofShield";
import { lookupZcashMeProfile, type ZnsProfileResult } from "../../../utils/zns";
import styles from "./ZnsProfileCard.module.css";

type ZnsProfileCardProps = {
  name: string;
  chain: ServerChainNameEnum | "";
  znsAddress: string;
};

const shortAddress = (address: string): string =>
  address.length > 22 ? `${address.slice(0, 10)}…${address.slice(-8)}` : address;

const safeAvatar = (value: string | null): boolean =>
  !!value && /^data:image\/(?:png|jpeg|webp);base64,/i.test(value);

// Flag invisible/format/bidi-isolate characters, fullwidth/math confusables, and
// mixed Latin + confusable-script homoglyphs without flagging pure Cyrillic or
// Latin names (including standard accents).
const hasIdentitySpoof = (value: string | null): boolean => {
  if (!value) return false;
  if (
    /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\u2800\u3164\uFE00-\uFE0F\uFEFF\u{E0100}-\u{E01EF}]|\p{Cf}|\p{Cc}/u.test(
      value,
    )
  ) {
    return true;
  }
  if (/[\uFF00-\uFFEF\u{1D400}-\u{1D7FF}]/u.test(value)) return true;
  return (
    /[A-Za-z]/.test(value) &&
    /[\u0250-\u02AF\u0370-\u03FF\u0400-\u052F\u0530-\u058F\u13A0-\u13FF\u1C80-\u1C8F\u1D00-\u1DBF\u1F00-\u1FFF\u2100-\u218F\uA640-\uA69F]/.test(
      value,
    )
  );
};

/** Shows the ZNS recipient and the corresponding public Zcash.me profile. */
const ZnsProfileCard: React.FC<ZnsProfileCardProps> = ({ name, chain, znsAddress }) => {
  const { t } = useI18n();
  const [result, setResult] = useState<ZnsProfileResult | null>(null);
  const [retry, setRetry] = useState<number>(0);

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    void lookupZcashMeProfile(name, chain, { znsAddress, fresh: retry > 0 }).then((next) => {
      if (!cancelled) setResult(next);
    });
    return () => {
      cancelled = true;
    };
  }, [name, chain, znsAddress, retry]);

  if (!result) {
    return (
      <section className={styles.card} role="status" aria-live="polite">
        <div className={styles.muted}>{t("sybyr.profile-loading")}</div>
      </section>
    );
  }

  if (!result.ok) {
    const message =
      result.reason === "mainnet-only"
        ? t("sybyr.profile-mainnet-only")
        : result.reason === "not-found"
          ? t("sybyr.profile-not-found")
          : result.reason === "mixnet-unavailable"
            ? t("sybyr.profile-nym-off")
            : t("sybyr.profile-failed");
    return (
      <section className={styles.card} role="status" aria-live="polite">
        <div className={styles.cardHeader}>
          <strong>{name}</strong>
          <span className={styles.neutral}>{t("sybyr.profile-zns-badge")}</span>
        </div>
        <div className={styles.muted}>{message}</div>
        {result.reason !== "mainnet-only" && result.reason !== "not-found" && (
          <button type="button" className={styles.retry} onClick={() => setRetry((value) => value + 1)}>
            {t("sybyr.profile-retry")}
          </button>
        )}
      </section>
    );
  }

  const profile = result.profile;
  const mismatch = result.addressMismatch || canonicalZcashAddress(profile.address) !== canonicalZcashAddress(znsAddress);
  const tone = mismatch
    ? styles.danger
    : result.verdict === "clearnet-warning" || profile.isSuffixedClone
      ? styles.warning
      : result.verdict === "verified-match"
        ? styles.verified
        : styles.neutral;
  const label = mismatch
    ? t("sybyr.profile-mismatch-badge")
    : result.verdict === "clearnet-warning"
      ? t("sybyr.profile-clearnet-badge")
      : result.verdict === "verified-match"
        ? t("sybyr.profile-verified-badge")
        : t("sybyr.profile-unverified-badge");

  return (
    <section
      className={styles.card}
      role={mismatch ? "alert" : "status"}
      aria-live={mismatch ? undefined : "polite"}
      aria-label={t("sybyr.profile-aria", { name })}
    >
      <div className={styles.cardHeader}>
        <div className={styles.identity}>
          {safeAvatar(profile.avatarDataUri) ? (
            <img className={styles.avatar} src={profile.avatarDataUri ?? undefined} alt="" />
          ) : (
            <div className={styles.avatarFallback} aria-hidden="true">
              {(profile.displayName || profile.username || name).slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className={styles.identityText}>
            <strong>{profile.displayName || profile.username}</strong>
            <span className={styles.handle}>{profile.username}.zcash</span>
          </div>
        </div>
        <span className={tone}>{label}</span>
      </div>

      {mismatch && (
        <div className={styles.dangerText}>
          {t("sybyr.profile-mismatch-body", {
            profileAddr: shortAddress(profile.address),
            znsAddr: shortAddress(znsAddress),
          })}
        </div>
      )}
      {profile.isSuffixedClone && (
        <div className={styles.warningText}>{t("sybyr.profile-clone-body", { name })}</div>
      )}
      {(hasIdentitySpoof(profile.displayName) || hasIdentitySpoof(profile.username)) && (
        <div className={styles.warningText}>{t("sybyr.profile-spoof-body")}</div>
      )}
      {profile.bio && <p className={styles.bio}>{profile.bio}</p>}
      {profile.location && <div className={styles.muted}>{profile.location}</div>}
      <div className={styles.addressLine}>
        <span>{t("sybyr.profile-zns-recipient")}</span>
        <code>{shortAddress(znsAddress)}</code>
      </div>
      {profile.links.length > 0 && (
        <div className={styles.links}>
          {profile.links.map((link, index) => (
            <span key={`${link.platform}-${index}`}>{link.label || link.platform}</span>
          ))}
        </div>
      )}
      {result.route === "nym" && (
        <div className={styles.route}>{t("sybyr.profile-checked-nym", { rtt: result.rttMs })}</div>
      )}
      {result.route === "clearnet" && (
        <div className={styles.warningText}>{t("sybyr.profile-checked-clearnet")}</div>
      )}
      <button type="button" className={styles.retry} onClick={() => setRetry((value) => value + 1)}>
        {t("sybyr.profile-refresh")}
      </button>
    </section>
  );
};

export default ZnsProfileCard;
