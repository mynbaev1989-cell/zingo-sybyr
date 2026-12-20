import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { render } from "../../../test-utils";
import { StaticI18n } from "../../../i18n/i18n";
import MixnetModal from "./MixnetModal";
import RPC from "../../../rpc/rpc";
import { clipboard, ipcRenderer, native } from "../../../electronBridge";
import { DoctorState } from "../../../rpc/components/mixnetDoctor";
import { deriveMixnetView } from "../../../rpc/components/mixnetPresenter";
import { RPCMixnetStatusType } from "../../../rpc/components/RPCMixnetStatusType";
import { ServerChainNameEnum } from "../../appstate";

jest.mock("../../../electronBridge");
jest.mock("../../../rpc/rpc");

const getState = RPC.getMixnetDoctorState as jest.MockedFunction<typeof RPC.getMixnetDoctorState>;
const lightdInfo = native.get_lightd_info_server as jest.Mock;

const state: DoctorState = {
  at: 1_800_000_000_000,
  app: "3.1.2",
  platform: "win32",
  online: true,
  intent: "on",
  status: { mode: "ready" },
  network: { indexer: { status: "Healthy", label: "healthy", severity: "ok" }, nym: { state: "ready" } },
  journal: [
    { at: 1_800_000_000_000, level: "warn", source: "nym", text: "ready → stalled" },
    { at: 1_800_000_001_000, level: "info", source: "nym", text: "stalled → ready" },
  ],
};

const reconnecting: DoctorState = {
  ...state,
  status: { mode: "bootstrapping", retrying: true, bootstrap_detail: "attempt 3: gateway closed" },
  network: { ...state.network!, nym: { state: "reconnecting", attempt: 3, cause: "gateway closed" } },
};

const wallet = { uri: "https://zec.rocks:443", chain_name: ServerChainNameEnum.mainChainName, alias: "Main" };

const show = (status: RPCMixnetStatusType = { mode: "ready" }) =>
  render(<MixnetModal modalIsOpen closeModal={jest.fn()} />, {
    contextOverrides: { mixnetView: deriveMixnetView(status), currentWallet: wallet as never },
  });

beforeEach(() => {
  (ipcRenderer.invoke as jest.Mock).mockReset();
  getState.mockReset().mockResolvedValue(state);
  lightdInfo.mockReset().mockResolvedValue(JSON.stringify({ chain_name: "main", block_height: 3_700_000 }));
  (clipboard.writeText as jest.Mock).mockReset();
});

test("Tests that the screen opens on the verdict with no diagnostics run when the mixnet is ready.", async () => {
  show();

  expect(await screen.findByText("Connected")).toBeInTheDocument();
  expect(screen.queryByText("Your server")).toBeNull();
  expect(lightdInfo).not.toHaveBeenCalled();
});

test("Tests that the report carries the reconnect cause when the Nym client reconnects.", async () => {
  getState.mockResolvedValue(reconnecting);
  show(reconnecting.status);

  expect(await screen.findByText("Connecting…")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Copy report" }));
  expect((clipboard.writeText as jest.Mock).mock.calls[0][0]).toContain('"attempt 3: gateway closed"');
  expect(screen.getByRole("status")).toHaveTextContent("Report copied to clipboard");
});

test("Tests that both steps pass when the server answers directly and the mixnet is ready.", async () => {
  show();
  await screen.findByText("Connected");

  fireEvent.click(screen.getByRole("button", { name: "Run diagnostics" }));

  const steps = await screen.findAllByRole("listitem");
  expect(lightdInfo).toHaveBeenCalledWith("https://zec.rocks:443");
  expect(steps.map((step) => step.textContent)).toEqual(["✓Your server", "✓Mixnet"]);
});

test("Tests that the server is blamed with a server choice when it does not answer directly.", async () => {
  getState.mockResolvedValue({
    ...state,
    status: { mode: "died" },
    network: { ...state.network!, nym: { state: "stopped" } },
  });
  lightdInfo.mockRejectedValue(new Error("connection refused"));
  show({ mode: "died" });
  await screen.findByText("The connection to the mixnet was lost");

  fireEvent.click(screen.getByRole("button", { name: "Run diagnostics" }));

  expect(await screen.findByText("Your server isn't answering")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Choose server" })).toBeInTheDocument();
  expect(screen.getByText("not checked")).toBeInTheDocument();
});

test("Tests that the details show the rows and the journal newest first when they are opened. Closing them returns to the Mixnet screen.", async () => {
  show();
  await screen.findByText("Connected");

  fireEvent.click(screen.getByRole("button", { name: "Technical details" }));

  expect(within(screen.getByTestId("mixnet-doctor-rows")).getByText("https://zec.rocks:443")).toBeInTheDocument();
  const journal = screen.getByTestId("mixnet-doctor-journal");
  expect(within(journal).getAllByText(/nym:/)[0]).toHaveTextContent("stalled → ready");

  fireEvent.click(within(screen.getAllByRole("dialog").slice(-1)[0]).getByRole("button", { name: "Copy report" }));
  expect((clipboard.writeText as jest.Mock).mock.calls[0][0]).toContain("ready → stalled");

  fireEvent.click(screen.getAllByRole("button", { name: "Close" }).pop()!);
  expect(screen.queryByTestId("mixnet-doctor-journal")).toBeNull();
  expect(screen.getByText("Connected")).toBeInTheDocument();
});

test("Tests that the screen reads main every two seconds while it is open and stops when it closes.", async () => {
  jest.useFakeTimers();
  try {
    const { unmount } = show();
    await act(async () => {
      await Promise.resolve();
    });
    const opened = getState.mock.calls.length;

    await act(async () => {
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(getState.mock.calls.length).toBe(opened + 1);

    unmount();
    jest.advanceTimersByTime(10000);
    expect(getState.mock.calls.length).toBe(opened + 1);
  } finally {
    jest.useRealTimers();
  }
});

test("ZNS POST is opt-in and displays real latency, height and registry key", async () => {
  const invoke = (ipcRenderer.invoke as jest.Mock).mockResolvedValueOnce({
    ok: true,
    endpoint: "https://main.zcashnames.com",
    rttMs: 734,
    syncedHeight: 3689818,
    viewingKey: "registry-key",
  });
  show();
  await screen.findByText("Connected");
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Run diagnostics" }));
  expect(await screen.findByText(/ZNS POST via Nym · 734 ms · Synced height 3689818/)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("zns:doctorProbe", "main");
  expect(screen.getByText("registry-key")).toBeInTheDocument();
});

test("a failed ZNS probe never claims a successful route", async () => {
  (ipcRenderer.invoke as jest.Mock).mockRejectedValueOnce(new Error("offline"));
  show();
  await screen.findByText("Connected");
  fireEvent.click(screen.getByRole("button", { name: "Run diagnostics" }));
  expect(await screen.findByText(/ZNS probe failed/)).toBeInTheDocument();
  expect(screen.queryByText(/ZNS POST via Nym/)).toBeNull();
});

test("reads settings on demand, handles a rejection, saves and restores the default", async () => {
  const url = "https://resolver.example.org/private";
  const invoke = (ipcRenderer.invoke as jest.Mock)
    .mockResolvedValueOnce({ chain: "main", customUrl: null, viewingKey: "old-key" })
    .mockResolvedValueOnce({ ok: false, reason: "invalid-url" })
    .mockResolvedValueOnce({ ok: true, customUrl: url })
    .mockResolvedValueOnce({ ok: true, customUrl: null });
  show();
  await screen.findByText("Connected");
  fireEvent.click(screen.getByRole("button", { name: "Custom ZNS resolver" }));
  const input = await screen.findByLabelText("Custom ZNS resolver URL");
  expect(invoke).toHaveBeenCalledWith("zns:getResolverConfig", "main");
  expect(screen.getByText("old-key")).toBeInTheDocument();
  fireEvent.change(input, { target: { value: "http://localhost" } });
  fireEvent.click(screen.getByText("Save resolver"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
  fireEvent.change(input, { target: { value: url } });
  fireEvent.click(screen.getByText("Save resolver"));
  await screen.findByText(/Active: https:/);
  expect(invoke).toHaveBeenLastCalledWith("zns:setResolverUrl", url, "main");
  expect(screen.queryByText("old-key")).toBeNull();
  fireEvent.click(screen.getByText("Restore default"));
  await screen.findByText(/Active: Default/);
  expect(invoke).toHaveBeenLastCalledWith("zns:setResolverUrl", null, "main");
});

test("distinguishes a custom resolver probe from the built-in ZNS resolver", async () => {
  (ipcRenderer.invoke as jest.Mock).mockResolvedValueOnce({
    ok: true,
    endpoint: "https://custom.example.org/zns",
    rttMs: 410,
    syncedHeight: 3700000,
  });
  show();
  await screen.findByText("Connected");
  fireEvent.click(screen.getByRole("button", { name: "Run diagnostics" }));
  expect(await screen.findByText(/Custom ZNS POST via Nym · 410 ms · Synced height 3700000/)).toBeInTheDocument();
});

test("localizes DoctorTechnicalDetails modal chrome and privacy note in Russian", async () => {
  render(
    <StaticI18n language="ru">
      <MixnetModal modalIsOpen closeModal={jest.fn()} />
    </StaticI18n>,
    { contextOverrides: { mixnetView: deriveMixnetView({ mode: "ready" }), currentWallet: wallet as never } },
  );
  await screen.findByText("Connected");
  fireEvent.click(screen.getByRole("button", { name: "Технические подробности" }));
  expect(screen.getByRole("heading", { name: "Технические подробности" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Скопировать отчёт" }).length).toBeGreaterThanOrEqual(1);
  expect(screen.getByText(/Отчёт содержит серверы, время и ошибки/)).toBeInTheDocument();
});

test("Nym ZNS query log is opt-in, renders route summary, clears on demand, and never leaks into copied reports", async () => {
  const invoke = (ipcRenderer.invoke as jest.Mock)
    .mockResolvedValueOnce({
      chain: "main",
      customUrl: null,
      viewingKey: null,
      recentQueries: [
        {
          at: 1_800_000_002_000,
          chain: "main",
          op: "profile",
          target: "zechariah.zcash",
          host: "zcash.me",
          route: "nym",
          rttMs: 412,
          outcome: "ok",
        },
        {
          at: 1_800_000_001_000,
          chain: "main",
          op: "resolve",
          target: "zechariah.zcash",
          host: "main.zcashnames.com",
          route: "nym",
          rttMs: 280,
          outcome: "ok",
        },
      ],
    })
    .mockResolvedValueOnce({ chain: "main", customUrl: null, viewingKey: null, recentQueries: [] });

  show();
  await screen.findByText("Connected");
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Nym ZNS query log" }));
  const panel = await screen.findByTestId("zns-query-log");
  expect(invoke).toHaveBeenCalledWith("zns:getResolverConfig", "main");
  expect(within(panel).getByText("Nym: 2 · Clearnet: 0")).toBeInTheDocument();
  expect(within(panel).getAllByText(/zechariah\.zcash/)).toHaveLength(2);
  expect(within(panel).getByText(/main\.zcashnames\.com · 280 ms/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Copy report" }));
  expect((clipboard.writeText as jest.Mock).mock.calls[0][0]).not.toContain("zechariah.zcash");

  fireEvent.click(within(panel).getByRole("button", { name: "Clear log" }));
  expect(await within(panel).findByText("The query log is empty.")).toBeInTheDocument();
  expect(invoke).toHaveBeenLastCalledWith("zns:getResolverConfig", "main", { clearLog: true });
});

test("Nym ZNS query log masks queried names in Discreet Mode and localizes in Russian", async () => {
  (ipcRenderer.invoke as jest.Mock).mockResolvedValueOnce({
    chain: "main",
    customUrl: null,
    viewingKey: null,
    recentQueries: [
      {
        at: 1_800_000_003_000,
        chain: "main",
        op: "resolve",
        target: "almatymeetup.zcash",
        host: "main.zcashnames.com",
        route: "nym",
        rttMs: 310,
        outcome: "ok",
      },
    ],
  });

  render(
    <StaticI18n language="ru">
      <MixnetModal modalIsOpen closeModal={jest.fn()} />
    </StaticI18n>,
    {
      contextOverrides: {
        mixnetView: deriveMixnetView({ mode: "ready" }),
        currentWallet: wallet as never,
        discreet: true,
      },
    },
  );
  await screen.findByText("Connected");

  fireEvent.click(screen.getByRole("button", { name: "Журнал Nym-запросов ZNS" }));
  const panel = await screen.findByTestId("zns-query-log");
  expect(within(panel).queryByText(/almatymeetup\.zcash/)).toBeNull();
  expect(within(panel).getByText(/••••/)).toBeInTheDocument();
  expect(within(panel).getByText(/поиск/)).toBeInTheDocument();
  expect(within(panel).getByText(/310 мс/)).toBeInTheDocument();
  expect(within(panel).getByText("ок")).toBeInTheDocument();
  expect(within(panel).getByText(/Хранится только в ОЗУ/)).toBeInTheDocument();

  // Opening Custom ZNS resolver keeps the Hide query log button available
  (ipcRenderer.invoke as jest.Mock).mockResolvedValueOnce({ chain: "main", customUrl: null, viewingKey: null });
  fireEvent.click(screen.getByRole("button", { name: "Свой ZNS-резолвер" }));
  await screen.findByLabelText("URL своего ZNS-резолвера");
  const hideBtn = screen.getByRole("button", { name: "Скрыть журнал" });
  expect(hideBtn).toBeInTheDocument();
  fireEvent.click(hideBtn);
  expect(screen.queryByTestId("zns-query-log")).toBeNull();
});
