import React from "react";
import ReactModal from "react-modal";
import { fireEvent, render, screen, within } from "../../test-utils";
import { ipcRenderer, native } from "../../electronBridge";
import routes from "../../constants/routes.json";
import {
  AppState,
  SendPageStateClass,
  TotalBalanceClass,
  UnifiedAddressClass,
  ValueTransferClass,
  WalletType,
} from "../appstate";
import WalletSwitcher from "./WalletSwitcher";

jest.mock("../../electronBridge");
jest.mock("../swap/useSwapAddresses", () => ({ useSwapAddresses: () => new Map([["utest1swap", {}]]) }));
const mockNavigate = jest.fn();
jest.mock("react-router-dom", () => ({ ...jest.requireActual("react-router-dom"), useNavigate: () => mockNavigate }));

const wallet = { id: 7, alias: "Test wallet", chain_name: "test", creationType: "Seed" } as WalletType;
const mine = "utest1qqqqqqqqqqqq";
const treasury = "utest1tttttttttttt";
const quote = {
  ok: true,
  name: "zingosybyr",
  available: true,
  term: "1y",
  treasuryAddress: treasury,
  memo: "ZNS:claim:1y:zingosybyr:" + mine,
  usdPrice: 18,
  estimatedZats: 3060000,
  route: "nym",
};
const payment = {
  type: "sent",
  status: "confirmed",
  txid: "test-payment",
  address: treasury,
  amount: 0.0306,
  memos: [quote.memo],
} as ValueTransferClass;
const invoke = ipcRenderer.invoke as jest.Mock;
const rename = jest.fn();
const setSendTo = jest.fn();
const button = (name: string) => screen.getByRole("button", { name });
const typeName = (value: string) => fireEvent.change(screen.getByLabelText("Name"), { target: { value } });
const check = () => fireEvent.click(button("Check via Nym"));
const openMenu = () => fireEvent.click(screen.getByRole("button", { expanded: false }));

function setup(overrides: Partial<AppState> = {}) {
  const valueTransfers: ValueTransferClass[] = [];
  const totalBalance = Object.assign(new TotalBalanceClass(), { totalSpendableBalance: 1 });
  const view = render(<WalletSwitcher navigateToLoadingScreenChangingWallet={jest.fn()} renameWallet={rename} />, {
    contextOverrides: {
      currentWallet: wallet,
      wallets: [wallet],
      setSendTo,
      zecPrice: 600,
      totalBalance,
      valueTransfers,
      addressesUnified: ["utest1swap", "u1mainnet", mine].map(
        (a, i) => new UnifiedAddressClass(0, i, a, true, false, false),
      ),
      ...overrides,
    },
  });
  openMenu();
  return { valueTransfers, ...view };
}

function openClaim(overrides: Partial<AppState> = {}) {
  const view = setup(overrides);
  fireEvent.click(button("Claim .zcash name"));
  typeName(quote.name);
  return view;
}

async function review(optIn = true) {
  const view = openClaim();
  check();
  const box = await screen.findByLabelText("Use zingosybyr.zcash as my wallet name");
  expect(box).not.toBeChecked();
  if (optIn) fireEvent.click(box);
  fireEvent.click(button("Review in Send"));
  return view;
}

function registration() {
  openMenu();
  fireEvent.click(button("Check registration"));
  return button("Verify registration");
}

beforeAll(() => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  ReactModal.setAppElement(root);
});

beforeEach(() => {
  window.localStorage.clear();
  jest.clearAllMocks();
  rename.mockReset().mockResolvedValue(undefined);
  invoke.mockReset().mockImplementation(async (channel: string) => {
    if (channel === "zns:claimInfo") return quote;
    if (channel === "zns:getResolverConfig") return { chain: "test" };
    if (channel === "zns:resolve") return { ok: true, route: "nym", address: mine, rttMs: 20 };
    throw new Error("Unexpected IPC");
  });
  (native.check_my_address as jest.Mock).mockReset().mockResolvedValue('{"is_wallet_address":true}');
  (native.parse_address as jest.Mock).mockReset().mockResolvedValue(
    JSON.stringify({
      status: "success",
      address_kind: "unified",
      chain_name: "test",
      receivers_available: ["orchard"],
    }),
  );
  Object.assign(native, { zec_price_over_mixnet: jest.fn().mockResolvedValue('{"current_price":600}') });
});

it("does no lookup on open, filters swap and wrong-chain addresses and rejects ambiguous names locally", () => {
  openClaim();
  expect(screen.getByLabelText("Receiving address")).toHaveValue(mine);
  expect(screen.getByLabelText("Receiving address").children).toHaveLength(1);
  for (const name of ["", "аlice", "ALICE", "a.b", "a-b", "alice.zcash", "a".repeat(64)]) {
    typeName(name);
    expect(button("Check via Nym")).toBeDisabled();
  }
  typeName("a".repeat(63));
  expect(button("Check via Nym")).toBeEnabled();
  expect(invoke).not.toHaveBeenCalled();
  expect(native.check_my_address).not.toHaveBeenCalled();
  expect(native.zec_price_over_mixnet).not.toHaveBeenCalled();
});

it.each([
  { readOnly: true },
  { currentWalletOpenError: "locked" },
  { currentWallet: { ...wallet, chain_name: "regtest" } as WalletType },
])("does not offer a claim for an unavailable wallet %p", (opts) => {
  setup(opts);
  expect(screen.queryByText("Claim .zcash name")).not.toBeInTheDocument();
});

it("does not append a treasury payment to a draft", () => {
  const draft = new SendPageStateClass();
  draft.toaddrs[0].to = "utest1another";
  openClaim({ sendPageState: draft });
  expect(button("Check via Nym")).toBeDisabled();
  expect(setSendTo).not.toHaveBeenCalled();
});

it("warns and disables Review in Send when spendable balance cannot cover the claim and fee", async () => {
  openClaim({ totalBalance: Object.assign(new TotalBalanceClass(), { totalSpendableBalance: 0 }) });
  check();
  expect(await screen.findByText(/Insufficient spendable balance/i)).toBeInTheDocument();
  expect(button("Review in Send")).toBeDisabled();
  expect(setSendTo).not.toHaveBeenCalled();
});

it("refuses an oversize ASCII memo before IPC", async () => {
  openClaim({ addressesUnified: [new UnifiedAddressClass(0, 0, "utest1" + "q".repeat(500), true, false, false)] });
  check();
  expect(await screen.findByText(/exceeds 511/)).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
});

it("checks ownership locally before requesting a quote", async () => {
  (native.check_my_address as jest.Mock).mockResolvedValueOnce('{"is_wallet_address":false}');
  openClaim();
  check();
  expect(await screen.findByText(/belonging to this wallet/)).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  { available: false },
  { ok: false },
  { route: "clearnet" },
  { name: "another" },
  { term: "forever" },
  { memo: quote.memo + "extra" },
  { treasuryAddress: "u1other" },
  { treasuryAddress: "t1abc" },
  { estimatedZats: null },
  { estimatedZats: 0 },
  { estimatedZats: 1.5 },
  { estimatedZats: 3060001 },
  { estimatedZats: -1 },
])("rejects an unavailable or unsafe quote %p", async (changes) => {
  invoke.mockResolvedValueOnce({ ...quote, ...changes });
  openClaim();
  check();
  expect(await within(screen.getByRole("dialog")).findByRole("status")).toHaveTextContent(
    /already registered|Could not get a valid claim quote/,
  );
  expect(screen.queryByText("Review in Send")).not.toBeInTheDocument();
  expect(setSendTo).not.toHaveBeenCalled();
});

it("validates the actual treasury receivers using the native parser", async () => {
  (native.parse_address as jest.Mock).mockResolvedValueOnce(
    JSON.stringify({
      status: "success",
      chain_name: "test",
      address_kind: "unified",
      receivers_available: ["transparent"],
    }),
  );
  openClaim();
  check();
  expect(await screen.findByText(/no valid shielded receiver/)).toBeInTheDocument();
});

it("obtains a missing reference rate privately and invalidates a quote on term changes", async () => {
  openClaim({ zecPrice: 0 });
  check();
  expect(await screen.findByText(/0\.0306 TAZ/)).toBeInTheDocument();
  expect(native.zec_price_over_mixnet).toHaveBeenCalledTimes(1);
  const term = screen.getByLabelText("Registration period");
  expect(Array.from((term as HTMLSelectElement).options, (o) => o.value)).toEqual([
    "1y",
    "2y",
    "3y",
    "4y",
    "5y",
    "forever",
  ]);
  fireEvent.change(term, { target: { value: "forever" } });
  expect(screen.queryByText("Review in Send")).not.toBeInTheDocument();
  check();
  await within(screen.getByRole("dialog")).findByRole("status");
  expect(invoke).toHaveBeenLastCalledWith("zns:claimInfo", quote.name, "forever", mine, "test", { zecUsdPrice: 600 });
});

it("uses Send with the live treasury, exact memo and buffered zats, with no automatic transfer or rename", async () => {
  await review();
  expect(invoke).toHaveBeenCalledWith("zns:claimInfo", quote.name, "1y", mine, "test", { zecUsdPrice: 600 });
  expect(setSendTo).toHaveBeenCalledWith(
    expect.objectContaining({ address: treasury, amount: 0.0306, memoString: quote.memo }),
  );
  expect(mockNavigate).toHaveBeenCalledWith(routes.SEND);
  expect(native.send).not.toHaveBeenCalled();
  expect(native.confirm).not.toHaveBeenCalled();
  expect(registration()).toBeDisabled();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(rename).not.toHaveBeenCalled();
});

it.each([
  { status: "failed" },
  { status: "mempool" },
  { type: "received" },
  { memos: ["other"] },
  { amount: 3 },
  { address: mine },
])("does not accept an edited or unconfirmed payment %p", async (changes) => {
  const { valueTransfers } = await review();
  valueTransfers.push({ ...payment, ...changes } as ValueTransferClass);
  expect(registration()).toBeDisabled();
  expect(rename).not.toHaveBeenCalled();
});

it.each([true, false])("verifies the registration and respects the rename choice %s", async (optIn) => {
  const { valueTransfers } = await review(optIn);
  valueTransfers.push(payment);
  const verify = registration();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(rename).not.toHaveBeenCalled();
  fireEvent.click(verify);
  expect(await screen.findByText(/Registration verified/)).toBeInTheDocument();
  expect(invoke).toHaveBeenLastCalledWith("zns:resolve", quote.name, "test", { fresh: true, builtInOnly: true });
  expect(native.check_my_address).toHaveBeenCalledTimes(2);
  expect(rename.mock.calls).toEqual(optIn ? [[7, "zingosybyr.zcash"]] : []);
});

it("does not rename when the registry reports a different address", async () => {
  const { valueTransfers } = await review();
  valueTransfers.push(payment);
  invoke
    .mockResolvedValueOnce({ chain: "test" })
    .mockResolvedValueOnce({ ok: true, route: "nym", address: "utest1different" });
  fireEvent.click(registration());
  expect(await within(screen.getByRole("dialog")).findByRole("status")).toHaveTextContent("without paying again");
  expect(rename).not.toHaveBeenCalled();
});

it("does not reuse a confirmed payment that predates this draft", async () => {
  openClaim({ valueTransfers: [payment] });
  check();
  fireEvent.click(await screen.findByText("Review in Send"));
  expect(registration()).toBeDisabled();
});

it("blocks starting a duplicate claim while a matching payment is still in flight", async () => {
  openClaim({
    valueTransfers: [
      { ...payment, status: "mempool", memos: ["ZNS:claim:2y:zingosybyr:utest1otheraddr"] } as ValueTransferClass,
    ],
  });
  check();
  expect(await screen.findByText(/already in flight/i)).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
});

it("delays a failed rename for retry without making another payment", async () => {
  const { valueTransfers } = await review();
  valueTransfers.push(payment);
  rename.mockRejectedValueOnce(new Error("busy"));
  fireEvent.click(registration());
  expect(await screen.findByText(/Could not rename/)).toBeInTheDocument();
  fireEvent.click(button("Verify registration"));
  expect(await screen.findByText(/Wallet renamed/)).toBeInTheDocument();
  expect(rename).toHaveBeenCalledTimes(2);
  expect(setSendTo).toHaveBeenCalledTimes(1);
});

it("requires a fresh quote after five minutes", async () => {
  openClaim();
  check();
  const reviewButton = await screen.findByText("Review in Send");
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  try {
    fireEvent.click(reviewButton);
    expect(screen.getByText(/quote expired/)).toBeInTheDocument();
    expect(setSendTo).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});

it("prepares a mainnet claim with the selected period and receiving address", async () => {
  const main = { ...wallet, chain_name: "main" } as WalletType;
  const ua = "u1qqqqqqqqqqqq";
  const memo = "ZNS:claim:5y:zingosybyr:" + ua;
  openClaim({
    currentWallet: main,
    wallets: [main],
    addressesUnified: [mine, ua].map((a, i) => new UnifiedAddressClass(0, i, a, true, false, false)),
  });
  fireEvent.change(screen.getByLabelText("Registration period"), { target: { value: "5y" } });
  invoke.mockResolvedValueOnce({
    ...quote,
    term: "5y",
    memo,
    usdPrice: 90,
    estimatedZats: 15300000,
    treasuryAddress: "u1tttttttttttt",
  });
  (native.parse_address as jest.Mock).mockResolvedValueOnce(
    JSON.stringify({
      status: "success",
      address_kind: "unified",
      chain_name: "main",
      receivers_available: ["orchard", "sapling"],
    }),
  );
  check();
  expect(await screen.findByText(/0\.153 ZEC/)).toBeInTheDocument();
  expect(invoke).toHaveBeenLastCalledWith("zns:claimInfo", quote.name, "5y", ua, "main", { zecUsdPrice: 600 });
  fireEvent.click(button("Review in Send"));
  expect(setSendTo).toHaveBeenCalledWith(
    expect.objectContaining({ address: "u1tttttttttttt", amount: 0.153, memoString: memo }),
  );
});

it("rejects a Sapling-only treasury UA and blocks recently confirmed duplicate claims", async () => {
  const { unmount } = openClaim();
  (native.parse_address as jest.Mock).mockResolvedValueOnce(
    JSON.stringify({
      status: "success",
      address_kind: "unified",
      chain_name: "test",
      receivers_available: ["sapling"],
    }),
  );
  check();
  expect(await screen.findByText(/no valid shielded receiver/i)).toBeInTheDocument();
  unmount();

  openClaim({
    valueTransfers: [
      { ...payment, time: Math.floor(Date.now() / 1000) - 60 } as ValueTransferClass,
    ],
  });
  check();
  expect(await screen.findByText(/already in flight/i)).toBeInTheDocument();
});

it("verifies claimed registration strictly via built-in endpoints (builtInOnly: true)", async () => {
  const { valueTransfers } = await review();
  valueTransfers.push(payment);
  fireEvent.click(registration());
  expect(await screen.findByText(/Registration verified/)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith("zns:resolve", quote.name, "test", { fresh: true, builtInOnly: true });
});

it("persists pending claim tracker across wallet restart and clears it on Stop tracking", async () => {
  const { unmount } = await review();
  unmount();

  // Simulated app restart: remounting WalletSwitcher restores "Check registration" without re-paying.
  const restarted = setup({ valueTransfers: [payment] });
  fireEvent.click(registration());
  expect(await screen.findByText(/Registration verified/)).toBeInTheDocument();
  fireEvent.click(button("Done"));
  restarted.unmount();

  // After completion, restarting no longer offers "Check registration".
  const second = setup({ valueTransfers: [payment] });
  expect(screen.queryByRole("button", { name: "Check registration" })).not.toBeInTheDocument();
  second.unmount();
});
