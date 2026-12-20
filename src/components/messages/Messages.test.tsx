import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { ipcRenderer, native } from "../../electronBridge";
import { clearZnsRendererCache } from "../../utils/zns";
import { clearZnsReverseCache } from "../../utils/znsReverse";
import { render } from "../../test-utils";
import {
  AddressBookEntryClass,
  UnifiedAddressClass,
  type WalletType,
  ValueTransferClass,
  ValueTransferKindEnum,
  ValueTransferStatusEnum,
  ServerChainNameEnum,
} from "../appstate";

jest.mock("../../electronBridge");

// Stub the transfer detail — it's tested independently.
jest.mock("../history/components/TransferDrawer", () => ({
  __esModule: true,
  default: jest.fn(() => <div data-testid="vt-modal-open" />),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Messages = require("./Messages").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const VtModalMock = require("../history/components/TransferDrawer").default as jest.Mock;

beforeEach(() => {
  VtModalMock.mockImplementation(() => <div data-testid="vt-modal-open" />);
});

const makeVt = (overrides: Partial<ValueTransferClass> = {}): ValueTransferClass =>
  Object.assign(
    new ValueTransferClass(
      ValueTransferKindEnum.received,
      10,
      0,
      ValueTransferStatusEnum.confirmed,
      "abc123txid",
      1_700_000_000,
      0.5,
      "u1shortaddr",
    ),
    { memos: ["Hello, world!"], ...overrides },
  );

describe("Messages", () => {
  it("renders without crashing", () => {
    render(<Messages />);
  });

  it("Tests that the feed says there are no memos when the wallet has none.", () => {
    render(<Messages />);
    expect(screen.getByText("No encrypted memos yet")).toBeInTheDocument();
  });

  it("renders a message bubble for each message with memos", () => {
    const vts = [makeVt({ txid: "tx1" }), makeVt({ txid: "tx2" })];
    render(<Messages />, { contextOverrides: { messages: vts } });
    // Both bubbles render — the memo is "Hello, world!"
    expect(screen.getAllByText("Hello, world!")).toHaveLength(2);
  });

  it("filters out messages with no memo content", () => {
    const valid = makeVt({ txid: "tx1", memos: ["Yo"] });
    const empty = makeVt({ txid: "tx2", memos: [] });
    render(<Messages />, { contextOverrides: { messages: [valid, empty] } });
    expect(screen.getAllByText("Yo")).toHaveLength(1);
  });

  it("opens the modal when a message bubble is clicked", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const VtModalMock = require("../history/components/TransferDrawer").default as jest.Mock;
    const vt = makeVt({ txid: "tx1" });
    render(<Messages />, { contextOverrides: { messages: [vt] } });
    fireEvent.click(screen.getByRole("button", { name: /Hello, world!/ }));
    await waitFor(() => {
      const lastProps = VtModalMock.mock.calls[VtModalMock.mock.calls.length - 1][0] as {
        item: { vt: { txid: string } };
      };
      expect(lastProps.item.vt.txid).toBe("tx1");
    });
  });

  it("hides 'Load more' when there are <= 100 messages", () => {
    const vts = Array.from({ length: 50 }, (_, i) => makeVt({ txid: `tx${i}` }));
    render(<Messages />, { contextOverrides: { messages: vts } });
    expect(screen.queryByRole("button", { name: /Load more/i })).not.toBeInTheDocument();
  });

  it("shows 'Load more' when there are more than 100 messages, and clicking increments", async () => {
    const vts = Array.from({ length: 150 }, (_, i) => makeVt({ txid: `tx${i}` }));
    render(<Messages />, { contextOverrides: { messages: vts } });
    const btn = await screen.findByRole("button", { name: /Load more/i });
    fireEvent.click(btn);
    // After clicking, all 150 are shown so Load more should disappear.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Load more/i })).not.toBeInTheDocument();
    });
  });

  it("shows fetch error banner", () => {
    render(<Messages />, {
      contextOverrides: { fetchError: { command: "msg", error: "fail" } as any },
    });
    expect(screen.getByText("msg: fail")).toBeInTheDocument();
  });

  it("builds the address book map for label lookup", () => {
    const vt = makeVt({ address: "u1known", type: ValueTransferKindEnum.sent });
    const ab = new AddressBookEntryClass("BobLabel", "u1known", ServerChainNameEnum.mainChainName);
    render(<Messages />, {
      contextOverrides: { messages: [vt], addressBook: [ab] },
    });
    expect(screen.getByText("To: BobLabel")).toBeInTheDocument();
  });

  it("closes the detail via its onClose callback", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const VtModalMock = require("../history/components/TransferDrawer").default as jest.Mock;
    const vt = makeVt({ txid: "tx1" });
    render(<Messages />, { contextOverrides: { messages: [vt] } });
    fireEvent.click(screen.getByRole("button", { name: /Hello, world!/ }));
    expect(await screen.findByTestId("vt-modal-open")).toBeInTheDocument();
    const props = VtModalMock.mock.calls[VtModalMock.mock.calls.length - 1][0] as { onClose: () => void };
    await act(async () => {
      props.onClose();
    });
    // After onClose, Messages unmounts the detail — so the stub disappears.
    await waitFor(() => expect(screen.queryByTestId("vt-modal-open")).not.toBeInTheDocument());
  });
});

describe("Messages — search", () => {
  const vts = [
    makeVt({ txid: "tx1", memos: ["Factura número 34"] }),
    makeVt({ txid: "tx2", memos: ["See you tomorrow"] }),
  ];

  it("narrows the messages by their text, ignoring accents", () => {
    render(<Messages />, { contextOverrides: { messages: vts } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search messages" }), { target: { value: "numero" } });
    expect(screen.getByText("Factura número 34")).toBeInTheDocument();
    expect(screen.queryByText("See you tomorrow")).not.toBeInTheDocument();
  });

  it("says so when nothing matches", () => {
    render(<Messages />, { contextOverrides: { messages: vts } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search messages" }), { target: { value: "zzz" } });
    expect(screen.getByText("No messages match that")).toBeInTheDocument();
  });

  // A search looks through every message, not only the loaded hundred.
  it("searches beyond the messages loaded so far", () => {
    const many = [
      makeVt({ txid: "old", memos: ["the oldest one"], time: 1_600_000_000 }),
      ...Array.from({ length: 150 }, (_, i) => makeVt({ txid: `tx${i}` })),
    ];
    render(<Messages />, { contextOverrides: { messages: many } });
    expect(screen.queryByText("the oldest one")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search messages" }), { target: { value: "oldest" } });
    expect(screen.getByText("the oldest one")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /load more/i })).not.toBeInTheDocument();
  });
});

describe("Messages — feed", () => {
  it("Tests that the newest memo comes first, under its month.", () => {
    render(<Messages />, {
      contextOverrides: {
        messages: [
          makeVt({ txid: "a", memos: ["older"], time: 1_700_000_000 }),
          makeVt({ txid: "b", memos: ["newer"], time: 1_705_000_000 }),
        ],
      },
    });
    const cards = screen.getAllByRole("button", { name: /older|newer/ });
    expect(cards[0]).toHaveTextContent("newer");
    expect(screen.getByText("January 2024")).toBeInTheDocument();
    expect(screen.getByText("2 memos")).toBeInTheDocument();
  });

  it("Tests that the filter keeps only the memos received or sent when chosen.", () => {
    render(<Messages />, {
      contextOverrides: {
        messages: [
          makeVt({ txid: "in", memos: ["came in"] }),
          makeVt({ txid: "out", memos: ["went out"], type: ValueTransferKindEnum.sent }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sent" }));
    expect(screen.getByText("went out")).toBeInTheDocument();
    expect(screen.queryByText("came in")).not.toBeInTheDocument();
    expect(screen.getByText("1 memo")).toBeInTheDocument();
  });

  it("Tests that copying the memo does not open the transfer when pressed.", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const VtModalMock = require("../history/components/TransferDrawer").default as jest.Mock;
    VtModalMock.mockClear();
    render(<Messages />, { contextOverrides: { messages: [makeVt()] } });
    fireEvent.click(screen.getByRole("button", { name: "Copy memo" }));
    expect(VtModalMock).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Memo copied to Clipboard");
  });

  it("Tests that a failed memo says so.", () => {
    render(<Messages />, {
      contextOverrides: { messages: [makeVt({ status: ValueTransferStatusEnum.failed, confirmations: 0 })] },
    });
    expect(screen.getByText("Failed")).toBeInTheDocument();
  });
});

describe("ZNS messages", () => {
  const currentWallet = { id: 1, chain_name: ServerChainNameEnum.mainChainName } as WalletType;
  const messages = [makeVt({ memos: ["sybyr:alice\nLunch"] })];
  const invoke = ipcRenderer.invoke as jest.Mock;
  beforeEach(() => {
    clearZnsReverseCache();
    invoke.mockReset();
  });

  it("labels a supplied handle and only fills Send after an explicit private lookup", async () => {
    const setSendTo = jest.fn();
    invoke
      .mockResolvedValueOnce({ chain: "main" })
      .mockResolvedValueOnce({ ok: true, address: "u1dest", route: "nym" });
    render(<Messages />, { contextOverrides: { currentWallet, messages, setSendTo } });
    expect(screen.getByText(/Reply-To: alice.zcash · Unverified/)).toBeInTheDocument();
    expect(screen.getByText("Lunch")).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Verify / Reply" }));
    await waitFor(() => expect(setSendTo).toHaveBeenCalledWith(expect.objectContaining({ address: "u1dest" })));
    expect(invoke).toHaveBeenLastCalledWith("zns:resolve", "alice", "main", { fresh: true });
    expect(screen.queryByTestId("vt-modal-open")).toBeNull();
  });

  it("never opens Send after a failed verification", async () => {
    const setSendTo = jest.fn();
    invoke.mockRejectedValueOnce(new Error("unavailable"));
    render(<Messages />, { contextOverrides: { currentWallet, messages, setSendTo } });
    fireEvent.click(screen.getByRole("button", { name: "Verify / Reply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify");
    expect(setSendTo).not.toHaveBeenCalled();
  });

  it("only looks up sent messages and never treats an outgoing tag as the sender", async () => {
    const sent = makeVt({ type: ValueTransferKindEnum.sent, address: "u1dest", txid: "out", memos: ["sybyr:bob"] });
    (native.check_my_address as jest.Mock).mockResolvedValueOnce('{"is_wallet_address":false}');
    invoke.mockResolvedValueOnce({
      ok: true,
      results: {
        u1dest: { names: [{ name: "tom" }], route: "nym", rttMs: 400 },
      },
    });
    render(<Messages />, {
      contextOverrides: {
        currentWallet,
        messages: [...messages, sent],
        addressesUnified: [new UnifiedAddressClass(0, 0, "u1own", true, true, false)],
      },
    });
    expect(screen.getAllByRole("button", { name: "Verify / Reply" })).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Resolve names via Nym" }));
    expect(await screen.findByText("tom.zcash · via Nym · 0.4s")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("zns:reverse", ["u1dest"], "main");
  });

  it("masks resolved ZNS names in Messages while Discreet Mode is active", async () => {
    const sent = makeVt({ type: ValueTransferKindEnum.sent, address: "u1dest", txid: "out-discreet", memos: ["hi"] });
    (native.check_my_address as jest.Mock).mockResolvedValueOnce('{"is_wallet_address":false}');
    invoke.mockResolvedValueOnce({
      ok: true,
      results: {
        u1dest: { names: [{ name: "tom" }], route: "nym", rttMs: 400 },
      },
    });
    render(<Messages />, {
      contextOverrides: {
        currentWallet,
        discreet: true,
        messages: [sent],
        addressesUnified: [new UnifiedAddressClass(0, 0, "u1own", true, true, false)],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Resolve names via Nym" }));
    await screen.findAllByText("••••");
    expect(screen.queryByText(/tom\.zcash/)).not.toBeInTheDocument();
  });

  it("masks Reply-To handle in not-found alert while Discreet Mode is active", async () => {
    const incoming = Object.assign(
      new ValueTransferClass(
        ValueTransferKindEnum.received,
        1,
        10,
        ValueTransferStatusEnum.confirmed,
        "tx-replyto-404",
        1_700_000_000,
        1,
        "u1incoming",
      ),
      { memos: ["sybyr:secretalice\nHello"] },
    );
    invoke
      .mockResolvedValueOnce({ chain: "main" })
      .mockResolvedValueOnce({ ok: false, reason: "not-found", route: "nym" });
    render(<Messages />, {
      contextOverrides: {
        currentWallet,
        discreet: true,
        messages: [incoming],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify / Reply" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("••••");
    expect(alert).not.toHaveTextContent(/secretalice/i);
  });

  it("discards an in-flight Verify / Reply resolution if the ZNS resolver changes mid-flight", async () => {
    clearZnsReverseCache();
    clearZnsRendererCache();
    const incoming = makeVt({
      txid: "tx-reply-resolver-race",
      type: ValueTransferKindEnum.received,
      memos: ["sybyr:alice\nhello"],
    });
    let resolveLate!: (value: unknown) => void;
    (ipcRenderer.invoke as jest.Mock).mockImplementation((channel: string) => {
      if (channel === "zns:getResolverConfig") return Promise.resolve({ chain: "main" });
      if (channel === "zns:resolve") {
        return new Promise((resolve) => {
          resolveLate = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    const setSendTo = jest.fn();
    render(<Messages />, {
      contextOverrides: {
        currentWallet,
        messages: [incoming],
        setSendTo,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify / Reply" }));
    await waitFor(() =>
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:resolve", "alice", ServerChainNameEnum.mainChainName, {
        fresh: true,
      }),
    );
    const switchResolver = () => {
      clearZnsRendererCache();
      clearZnsReverseCache();
    };
    await act(async () => {
      switchResolver();
      resolveLate({ ok: true, address: "u1revokedresolver", route: "nym" });
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Verify / Reply" })).toBeEnabled();
    expect(setSendTo).not.toHaveBeenCalled();
  });
});
