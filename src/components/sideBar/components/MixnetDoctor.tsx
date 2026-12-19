import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Modal } from "../../ui/Modal";
import Button from "../../ui/Button";
import styles from "./Mixnet.module.css";
import RPC from "../../../rpc/rpc";
import TextField from "../../ui/TextField";
import { ipcRenderer, native } from "../../../electronBridge";
import { ContextApp } from "../../../context/ContextAppState";
import { useI18n } from "../../../i18n/i18n";
import { clearZnsRendererCache, isBuiltinZnsEndpoint } from "../../../utils/zns";
import { clearZnsReverseCache } from "../../../utils/znsReverse";
import { useCopy } from "../../common/useCopy";
import { useDiscreet } from "../../common/useDiscreet";
import {
  DoctorDirect,
  DoctorRun,
  DoctorState,
  DoctorStep,
  DoctorStepState,
  DoctorTone,
  DoctorVerdict,
  NOT_RUN,
  diagnose,
  doctorReport,
  doctorRows,
  doctorSteps,
  indicator,
  journalLine,
} from "../../../rpc/components/mixnetDoctor";

// Fast enough that a start or a reconnect reads as it happens. It only reads
// what main has already recorded.
const REFRESH_MS = 2000;

export const TONE_CLASS: Record<DoctorTone, string> = {
  ok: styles.ok,
  warn: styles.warn,
  bad: styles.bad,
  neutral: "",
};

export const STEP_MARK: Record<DoctorStepState, string> = {
  ok: "✓",
  fail: "✗",
  running: "…",
  unchecked: "–",
};

export const STEP_CLASS: Record<DoctorStepState, string> = {
  ok: styles.ok,
  fail: styles.bad,
  running: styles.muted,
  unchecked: styles.muted,
};

type ZnsProbe = {
  ok: boolean;
  endpoint: string;
  rttMs: number;
  syncedHeight?: number;
  viewingKey?: string;
  error?: string;
};

type ZnsQueryEntry = {
  at: number;
  chain: string;
  op: string;
  target: string;
  host: string;
  route: "nym" | "clearnet";
  rttMs: number;
  outcome: string;
};

const LOG_OP_KEYS: Record<string, string> = {
  resolve: "sybyr.doctor-log-op-resolve",
  reverse: "sybyr.doctor-log-op-reverse",
  profile: "sybyr.doctor-log-op-profile",
  avatar: "sybyr.doctor-log-op-avatar",
  claim: "sybyr.doctor-log-op-claim",
  "doctor-probe": "sybyr.doctor-log-op-doctor-probe",
};

const LOG_OUTCOME_KEYS: Record<string, string> = {
  ok: "sybyr.doctor-log-outcome-ok",
  available: "sybyr.doctor-log-outcome-available",
  taken: "sybyr.doctor-log-outcome-taken",
  "not-found": "sybyr.doctor-log-outcome-not-found",
  mismatch: "sybyr.doctor-log-outcome-mismatch",
  "proof-failed": "sybyr.doctor-log-outcome-proof-failed",
  "nym-off": "sybyr.doctor-log-outcome-nym-off",
  rejected: "sybyr.doctor-log-outcome-rejected",
  error: "sybyr.doctor-log-outcome-error",
};

const PROBE_ERR_KEYS: Record<string, string> = {
  unavailable: "sybyr.doctor-probe-err-unavailable",
  "mixnet-unavailable": "sybyr.doctor-probe-err-mixnet-unavailable",
  network: "sybyr.doctor-probe-err-network",
  "unsupported-chain": "sybyr.doctor-probe-err-unsupported-chain",
};

type ResolverConfig = {
  chain: string;
  customUrl: string | null;
  viewingKey: string | null;
  recentQueries?: ZnsQueryEntry[];
};

export type MixnetDoctorHandle = {
  probe: ZnsProbe | null;
  clearProbe: () => void;
  run: DoctorRun | null;
  running: boolean;
  verdict: DoctorVerdict | null;
  steps: DoctorStep[];
  runDiagnostics: () => Promise<void>;
  forgetDirect: () => void;
  copyReport: () => void;
};

/** Reads what main has recorded about the mixnet while the Mixnet screen is open. */
export function useMixnetDoctor(): MixnetDoctorHandle {
  const { currentWallet, info } = useContext(ContextApp);
  const { t } = useI18n();
  const serverUri: string = currentWallet?.uri || info.serverUri || "";
  const chainName: string = currentWallet?.chain_name ?? "";
  const [state, setState] = useState<DoctorState | null>(null);
  const [direct, setDirect] = useState<DoctorDirect>(NOT_RUN);
  const [directIndicator, setDirectIndicator] = useState<string>("");
  const [probe, setProbe] = useState<ZnsProbe | null>(null);
  const [running, setRunning] = useState<boolean>(false);
  const { copy } = useCopy(1500);
  const mounted = useRef<boolean>(true);

  const refresh = useCallback(async () => {
    try {
      const next = await RPC.getMixnetDoctorState();
      if (mounted.current && next) setState(next);
      return next;
    } catch {
      // The last reading stays up. A failed read is not news about the mixnet.
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    refresh();
    const tick = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(tick);
  }, [refresh]);

  const diagGenRef = useRef<number>(0);

  useEffect(() => {
    diagGenRef.current += 1;
    setRunning(false);
    setDirect(NOT_RUN);
    setDirectIndicator("");
    setProbe(null);
  }, [currentWallet?.id, serverUri, chainName]);

  // The direct probe leaves from the real IP, so it waits for the button.
  const runDiagnostics = async () => {
    if (running) return;
    const gen = ++diagGenRef.current;
    setRunning(true);
    setProbe(null);
    const checkZns = async (): Promise<ZnsProbe> => {
      try {
        const response: ZnsProbe = await ipcRenderer.invoke("zns:doctorProbe", chainName);
        if (response) return response;
      } catch {
        // Старый preload ещё не поддерживает этот канал.
      }
      return { ok: false, endpoint: "", rttMs: 0, error: "unavailable" };
    };
    const pendingProbe = checkZns();
    const read = await refresh();
    const start = Date.now();
    let probed: DoctorDirect;
    try {
      const lightd = JSON.parse(await native.get_lightd_info_server(serverUri));
      probed = {
        kind: "answered",
        chainName: String(lightd.chain_name ?? ""),
        blockHeight: Number(lightd.block_height ?? 0),
        latencyMs: Date.now() - start,
      };
    } catch (e) {
      probed = { kind: "failed", cause: e instanceof Error ? e.message : String(e) };
    }
    const result = await pendingProbe;
    if (!mounted.current || diagGenRef.current !== gen) return;
    setProbe(result);
    setDirect(probed);
    setDirectIndicator(read ? indicator(read) : state ? indicator(state) : "");
    setRunning(false);
  };

  const forgetDirect = () => {
    diagGenRef.current += 1;
    setRunning(false);
    setDirect(NOT_RUN);
    setProbe(null);
  };

  // A direct answer speaks for the state it was taken against. Once the mixnet
  // has moved on, the verdict says what is true now and the probe stays only
  // for the details and the report.
  const current = state && directIndicator === indicator(state) ? direct : NOT_RUN;
  const run: DoctorRun | null = state ? { serverUri, chainName, state, direct } : null;
  const verdict = state ? diagnose(state, current) : null;
  const steps = state && (running || current.kind !== "not-run") ? doctorSteps(state, current, running) : [];

  const copyReport = () => {
    if (!run) return;
    copy(doctorReport(run), t("mixnetdoctor.report-copied"));
  };

  return {
    run,
    running,
    verdict,
    steps,
    runDiagnostics,
    forgetDirect,
    copyReport,
    probe,
    clearProbe: () => setProbe(null),
  };
}

export const DoctorTechnicalDetails = ({
  doctor,
  closeModal,
}: {
  doctor: MixnetDoctorHandle;
  closeModal: () => void;
}) => {
  const { t } = useI18n();
  const { run } = doctor;
  if (!run) return null;

  // Newest first: the line that matters when something just went wrong is the last
  // one written, and it should not take a scroll to reach.
  const journal = run.state.journal.slice().reverse();

  return (
    <Modal
      isOpen
      onClose={closeModal}
      title={t("sybyr.doctor-details-title")}
      size="large"
      footer={
        <>
          <Button variant="quiet" onClick={doctor.copyReport}>
            {t("sybyr.doctor-details-copy")}
          </Button>
          <Button variant="primary" onClick={closeModal}>
            {t("sybyr.doctor-details-close")}
          </Button>
        </>
      }
    >
      <div className={styles.details}>
        <dl data-testid="mixnet-doctor-rows" className={styles.rows}>
          {doctorRows(run).map((row) => (
            <div key={row.label} className={styles.row}>
              <dt className={styles.muted}>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>

        <div data-testid="mixnet-doctor-journal" className={styles.journal}>
          {journal.length === 0 && <div className={styles.muted}>{t("sybyr.doctor-details-empty")}</div>}
          {journal.map((entry, index) => (
            <div
              key={`${entry.at}-${journal.length - index}`}
              className={entry.level === "error" ? styles.bad : entry.level === "warn" ? styles.warn : undefined}
            >
              {journalLine(entry)}
            </div>
          ))}
        </div>

        <p className={styles.fine}>{t("sybyr.doctor-details-privacy")}</p>
      </div>
    </Modal>
  );
};

export function ResolverSettings({ chain, doctor }: { chain: string; doctor: MixnetDoctorHandle }) {
  const { t } = useI18n();
  const { hide } = useDiscreet();
  const [config, setConfig] = useState<ResolverConfig | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [logOpen, setLogOpen] = useState(false);
  const [queries, setQueries] = useState<ZnsQueryEntry[]>([]);
  const [logBusy, setLogBusy] = useState(false);
  const logBusyRef = useRef(false);
  const [logError, setLogError] = useState("");
  const chainGenRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    chainGenRef.current += 1;
    setConfig(null);
    setUrl("");
    setError("");
    setLogOpen(false);
    setQueries([]);
    setLogError("");
  }, [chain]);
  const { probe } = doctor;
  const key = probe ? probe.viewingKey : config?.viewingKey;

  useEffect(() => {
    if (!logOpen || !probe) return;
    let cancelled = false;
    const gen = chainGenRef.current;
    (async () => {
      try {
        const saved: ResolverConfig = await ipcRenderer.invoke("zns:getResolverConfig", chain);
        if (!cancelled && mounted.current && chainGenRef.current === gen && saved?.chain === chain) {
          setQueries(Array.isArray(saved.recentQueries) ? saved.recentQueries : []);
        }
      } catch {
        // Keep the last rendered RAM audit snapshot if refresh fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [probe, logOpen, chain]);

  async function edit() {
    if (busyRef.current) return;
    busyRef.current = true;
    const gen = chainGenRef.current;
    setError("");
    setBusy(true);
    try {
      const saved: ResolverConfig = await ipcRenderer.invoke("zns:getResolverConfig", chain);
      if (!mounted.current || chainGenRef.current !== gen) return;
      if (saved?.chain !== chain) throw new Error();
      setConfig(saved);
      setUrl(saved.customUrl ?? "");
    } catch {
      if (mounted.current && chainGenRef.current === gen) setError(t("sybyr.doctor-err-read"));
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function loadLog(clear = false) {
    if (logBusyRef.current) return;
    logBusyRef.current = true;
    const gen = chainGenRef.current;
    setLogError("");
    setLogBusy(true);
    try {
      const saved: ResolverConfig = clear
        ? await ipcRenderer.invoke("zns:getResolverConfig", chain, { clearLog: true })
        : await ipcRenderer.invoke("zns:getResolverConfig", chain);
      if (!mounted.current || chainGenRef.current !== gen) return;
      if (saved?.chain !== chain) throw new Error();
      setQueries(Array.isArray(saved.recentQueries) ? saved.recentQueries : []);
      setLogOpen(true);
    } catch {
      if (mounted.current && chainGenRef.current === gen) setLogError(t("sybyr.doctor-err-read"));
    } finally {
      logBusyRef.current = false;
      if (mounted.current) setLogBusy(false);
    }
  }

  async function save(value: string | null) {
    if (busyRef.current) return;
    busyRef.current = true;
    const gen = chainGenRef.current;
    setBusy(true);
    setError("");
    try {
      const saved = await ipcRenderer.invoke("zns:setResolverUrl", value, chain);
      if (!saved?.ok) throw new Error();
      // Always drop renderer caches once main persists the resolver change, even if the modal unmounts mid-flight.
      clearZnsRendererCache();
      clearZnsReverseCache();
      if (!mounted.current || chainGenRef.current !== gen) return;
      doctor.clearProbe();
      setUrl(saved.customUrl ?? "");
      setConfig({ chain, customUrl: saved.customUrl, viewingKey: null });
    } catch {
      if (mounted.current && chainGenRef.current === gen) setError(t("sybyr.doctor-err-save"));
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const canSave = !!config && !!url.trim() && !doctor.running && !busy && url.trim() !== config.customUrl;
  const clearnetCount = queries.filter((q) => q.route === "clearnet").length;
  const nymCount = queries.length - clearnetCount;

  const toggleLog = () => {
    if (logOpen) {
      setLogOpen(false);
      setLogError("");
    } else {
      void loadLog(false);
    }
  };
  const logToggleButton = (
    <Button variant="text" size="small" onClick={toggleLog} busy={logBusy} disabled={doctor.running}>
      {logOpen ? t("sybyr.doctor-log-hide") : t("sybyr.doctor-log-btn")}
    </Button>
  );

  return (
    <div className={styles.znsBlock}>
      {probe && (
        <div className={styles.stepValue} role="status">
          <span
            className={
              !probe.ok
                ? styles.bad
                : probe.endpoint && !isBuiltinZnsEndpoint(probe.endpoint)
                  ? styles.warn
                  : styles.ok
            }
          >
            {!probe.ok
              ? t("sybyr.doctor-probe-fail")
              : probe.endpoint && !isBuiltinZnsEndpoint(probe.endpoint)
                ? t("sybyr.doctor-probe-custom")
                : t("sybyr.doctor-probe-ok")}{" "}
            · {t("addwallet.ms", { ms: probe.rttMs })}
            {probe.ok && probe.syncedHeight != null && t("sybyr.doctor-synced-height", { height: probe.syncedHeight })}
            {!probe.ok && probe.error && ` · ${PROBE_ERR_KEYS[probe.error] ? t(PROBE_ERR_KEYS[probe.error]) : probe.error}`}
          </span>
          <div className={styles.muted}>{probe.endpoint}</div>
        </div>
      )}
      {key && (
        <details className={styles.vkDetails}>
          <summary className={styles.vkSummary}>{t("sybyr.doctor-vk-summary")}</summary>
          <code className={styles.vkCode}>{key}</code>
        </details>
      )}
      {!config ? (
        <div className={styles.doctorActions}>
          <Button variant="text" size="small" onClick={edit} busy={busy} disabled={doctor.running}>
            {t("sybyr.doctor-custom-btn")}
          </Button>
          {logToggleButton}
        </div>
      ) : (
        <>
          <TextField
            label={t("sybyr.doctor-custom-label")}
            placeholder="https://resolver.example.org"
            mono
            tone={error ? "invalid" : config.customUrl ? "warning" : "neutral"}
            value={url}
            disabled={busy || doctor.running}
            onChange={(event) => {
              setUrl(event.target.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && canSave) {
                event.preventDefault();
                void save(url.trim());
              }
            }}
            help={t("sybyr.doctor-custom-help", { active: config.customUrl ?? t("sybyr.doctor-default-resolver") })}
          />
          <div className={styles.doctorActions}>
            <Button
              variant="secondary"
              size="small"
              busy={busy}
              disabled={!canSave}
              onClick={() => save(url.trim())}
            >
              {t("sybyr.doctor-save-resolver")}
            </Button>
            <Button
              variant="quiet"
              size="small"
              busy={busy}
              disabled={!config.customUrl || doctor.running || busy}
              onClick={() => save(null)}
            >
              {t("sybyr.doctor-restore-default")}
            </Button>
            <Button
              variant="text"
              size="small"
              disabled={busy}
              onClick={() => {
                setConfig(null);
                setError("");
              }}
            >
              {t("sendscreen.done")}
            </Button>
            {logToggleButton}
          </div>
        </>
      )}
      {error && (
        <div className={styles.bad} role="alert">
          {error}
        </div>
      )}
      {logOpen && (
        <div className={styles.queryLogPanel} data-testid="zns-query-log">
          <div className={styles.queryLogHeader}>
            <span className={clearnetCount > 0 ? styles.warn : styles.ok}>
              {t("sybyr.doctor-log-summary", { nym: nymCount, clearnet: clearnetCount })}
            </span>
            <div className={styles.doctorActions}>
              <Button
                variant="text"
                size="small"
                busy={logBusy}
                disabled={doctor.running}
                onClick={() => void loadLog(false)}
              >
                {t("sybyr.doctor-log-refresh")}
              </Button>
              <Button
                variant="text"
                size="small"
                busy={logBusy}
                disabled={doctor.running || queries.length === 0}
                onClick={() => void loadLog(true)}
              >
                {t("sybyr.doctor-log-clear")}
              </Button>
            </div>
          </div>
          {queries.length === 0 ? (
            <div className={styles.muted}>{t("sybyr.doctor-log-empty")}</div>
          ) : (
            <ul className={styles.queryLogList}>
              {queries.map((q, idx) => (
                <li key={`${q.at}-${idx}`} className={styles.queryLogRow}>
                  <span className={styles.queryLogMeta}>
                    <span className={q.route === "clearnet" ? styles.warn : styles.ok}>
                      {q.route === "clearnet" ? t("sybyr.route-clearnet") : "Nym"}
                    </span>
                    {" · "}
                    <span>{LOG_OP_KEYS[q.op] ? t(LOG_OP_KEYS[q.op]) : q.op}</span>
                    {q.target ? ` · ${hide(q.target)}` : ""}
                  </span>
                  <span className={styles.queryLogRight}>
                    {q.host} · {t("addwallet.ms", { ms: q.rttMs })} ·{" "}
                    <span
                      className={
                        q.outcome === "ok" || q.outcome === "available"
                          ? styles.ok
                          : q.outcome === "not-found" || q.outcome === "taken"
                            ? styles.muted
                            : styles.bad
                      }
                    >
                      {LOG_OUTCOME_KEYS[q.outcome] ? t(LOG_OUTCOME_KEYS[q.outcome]) : q.outcome}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className={styles.fine}>{t("sybyr.doctor-log-privacy")}</p>
        </div>
      )}
      {logError && (
        <div className={styles.bad} role="alert">
          {logError}
        </div>
      )}
    </div>
  );
}
