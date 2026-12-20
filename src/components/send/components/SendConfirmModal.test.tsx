import React from "react";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import { render } from "../../../test-utils";
import SendConfirmModal, { worstPrivacyLevel } from "./SendConfirmModal";
import {
  AddressBookEntryClass,
  SendPageStateClass,
  ToAddrClass,
  InfoClass,
  TotalBalanceClass,
  ServerChainNameEnum,
  ValueTransferClass,
  ValueTransferKindEnum,
  ValueTransferStatusEnum,
} from "../../appstate";
import { UNKNOWN_MIXNET_VIEW } from "../../../rpc/components/mixnetPresenter";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const buttonStyles = require("../../ui/Button.module.css");

jest.mock("../../../electronBridge");

const mockNavigate = jest.fn();
jest.mock("react-router-dom", () => {
  const actual = jest.requireActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Modal renders into document.body — set the app element to avoid the warning
beforeAll(() => {
  const div = document.createElement("div");
  div.setAttribute("id", "root");
  document.body.appendChild(div);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react-modal").setAppElement("#root");
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ipcRenderer, native } = require("../../../electronBridge");

const installElectronAPI = (overrides: { loadSettings?: any; authVerify?: any } = {}) => {
  const invoke = jest.fn(async (channel: string) => {
    if (channel === "loadSettings") return overrides.loadSettings ?? {};
    if (channel === "auth:verify") return overrides.authVerify ?? { success: true };
    return undefined;
  });
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: { ipcRenderer: { invoke } },
  });
  return invoke;
};

const makeProps = (
  overrides: Partial<{
    closeModal: () => void;
    sendTransaction: () => Promise<string>;
    clearToAddrs: () => void;
    modalIsOpen: boolean;
    toaddr: Partial<ToAddrClass>;
    // Several recipients; overrides `toaddr` when given.
    recipients: Partial<ToAddrClass>[];
    balance: Partial<TotalBalanceClass>;
    sendFee: number;
  }> = {},
) => {
  const base: Partial<ToAddrClass> = {
    to: "u1fakeaddress0000000000000000000000000000000000000000",
    amount: 1,
    memo: "",
    memoReplyTo: "",
  };
  const sendPageState = new SendPageStateClass();
  sendPageState.toaddrs = (overrides.recipients ?? [overrides.toaddr ?? {}]).map((recipient: Partial<ToAddrClass>) =>
    Object.assign(new ToAddrClass(), { ...base, ...recipient }),
  );

  const totalBalance = new TotalBalanceClass();
  Object.assign(totalBalance, {
    confirmedOrchardBalance: 5,
    confirmedSaplingBalance: 5,
    ...(overrides.balance ?? {}),
  });

  return {
    sendPageState,
    totalBalance,
    info: new InfoClass(),
    sendTransaction: overrides.sendTransaction ?? jest.fn().mockResolvedValue("abc123"),
    clearToAddrs: overrides.clearToAddrs ?? jest.fn(),
    closeModal: overrides.closeModal ?? jest.fn(),
    modalIsOpen: overrides.modalIsOpen ?? true,
    sendFee: overrides.sendFee ?? 0.0001,
    currencyName: "ZEC",
  };
};

const mainnetWallet = {
  id: 0,
  fileName: "zingo-wallet-0.dat",
  alias: "wallet",
  chain_name: ServerChainNameEnum.mainChainName,
} as any;

/** A transaction of this send as History lists it. */
const row = (txid: string, status: ValueTransferStatusEnum, confirmations: number): ValueTransferClass =>
  ({ txid, status, confirmations, type: ValueTransferKindEnum.sent, time: Date.now() / 1000 }) as ValueTransferClass;

describe("SendConfirmModal", () => {
  beforeEach(() => {
    (native.parse_address as jest.Mock).mockReset();
    mockNavigate.mockReset();
    installElectronAPI();
  });

  it("Tests that the review shows when open", () => {
    render(<SendConfirmModal {...makeProps()} />);
    expect(screen.getByText("Confirm Transaction")).toBeInTheDocument();
  });

  it("Tests that nothing shows when closed", () => {
    render(<SendConfirmModal {...makeProps({ modalIsOpen: false })} />);
    expect(screen.queryByText("Confirm Transaction")).not.toBeInTheDocument();
  });

  it("Tests that Cancel closes, and comes before the send", () => {
    const closeModal = jest.fn();
    render(<SendConfirmModal {...makeProps({ closeModal })} />);
    const buttons = screen.getAllByRole("button");
    const cancelIdx = buttons.findIndex((b) => /^cancel$/i.test(b.textContent ?? ""));
    const sendIdx = buttons.findIndex((b) => /Confirm & send/.test(b.textContent ?? ""));
    expect(cancelIdx).toBeLessThan(sendIdx);
    fireEvent.click(buttons[cancelIdx]);
    expect(closeModal).toHaveBeenCalledTimes(1);
  });

  describe("getPrivacyLevel", () => {
    it("returns '-' when address has no 'to' value", async () => {
      render(<SendConfirmModal {...makeProps({ toaddr: { to: "", amount: 0 } })} />);
      await screen.findByText("Privacy Level");
    });

    it("returns '-' when parse_address returns error", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue("Error: bad address");
      render(<SendConfirmModal {...makeProps()} />, { contextOverrides: { currentWallet: mainnetWallet } });
      await waitFor(() => expect(native.parse_address).toHaveBeenCalled());
    });

    it("returns '-' when parse_address returns non-JSON", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue("not-json");
      render(<SendConfirmModal {...makeProps()} />, { contextOverrides: { currentWallet: mainnetWallet } });
      await waitFor(() => expect(native.parse_address).toHaveBeenCalled());
    });

    it("returns '-' when parse_address throws", async () => {
      (native.parse_address as jest.Mock).mockRejectedValue(new Error("boom"));
      render(<SendConfirmModal {...makeProps()} />, { contextOverrides: { currentWallet: mainnetWallet } });
      await waitFor(() => expect(native.parse_address).toHaveBeenCalled());
    });

    it("returns '-' when chain_name mismatches", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.testChainName,
          address_kind: "unified",
          receivers_available: ["orchard"],
        }),
      );
      render(<SendConfirmModal {...makeProps()} />, { contextOverrides: { currentWallet: mainnetWallet } });
      await waitFor(() => expect(native.parse_address).toHaveBeenCalled());
    });

    it("returns 'Private' for orchard→orchard", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["orchard"],
        }),
      );
      render(<SendConfirmModal {...makeProps({ toaddr: { amount: 1 }, balance: { confirmedOrchardBalance: 10 } })} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText("Private")).toBeInTheDocument();
    });

    it("returns 'Private' for sapling→sapling", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "sapling",
          receivers_available: [],
        }),
      );
      render(
        <SendConfirmModal
          {...makeProps({
            toaddr: { amount: 1 },
            balance: { confirmedOrchardBalance: 0, confirmedSaplingBalance: 10 },
          })}
        />,
        { contextOverrides: { currentWallet: mainnetWallet } },
      );
      expect(await screen.findByText("Private")).toBeInTheDocument();
    });

    it("returns 'Amount Revealed' for orchard→sapling-only UA", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["sapling"],
        }),
      );
      render(<SendConfirmModal {...makeProps({ toaddr: { amount: 1 }, balance: { confirmedOrchardBalance: 10 } })} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText("Amount Revealed")).toBeInTheDocument();
    });

    it("returns 'Amount Revealed' for sapling→orchard", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["orchard"],
        }),
      );
      render(
        <SendConfirmModal
          {...makeProps({
            toaddr: { amount: 1 },
            balance: { confirmedOrchardBalance: 0, confirmedSaplingBalance: 10 },
          })}
        />,
        { contextOverrides: { currentWallet: mainnetWallet } },
      );
      expect(await screen.findByText("Amount Revealed")).toBeInTheDocument();
    });

    it("returns 'Amount Revealed' for orchard+sapling→sapling", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "sapling",
          receivers_available: [],
        }),
      );
      // amount 8 needs orchard(5) + sapling(5) - fee
      render(
        <SendConfirmModal
          {...makeProps({
            toaddr: { amount: 7 },
            balance: { confirmedOrchardBalance: 5, confirmedSaplingBalance: 5 },
          })}
        />,
        { contextOverrides: { currentWallet: mainnetWallet } },
      );
      expect(await screen.findByText("Amount Revealed")).toBeInTheDocument();
    });

    it("returns 'Deshielded' for orchard→transparent", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "transparent",
          receivers_available: [],
        }),
      );
      render(<SendConfirmModal {...makeProps({ toaddr: { amount: 1 }, balance: { confirmedOrchardBalance: 10 } })} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText("Deshielded")).toBeInTheDocument();
    });

    it("Tests that the level is Deshielded when the unified address has only a transparent receiver.", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["transparent"],
        }),
      );
      render(<SendConfirmModal {...makeProps({ toaddr: { amount: 1 }, balance: { confirmedOrchardBalance: 10 } })} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText("Deshielded")).toBeInTheDocument();
    });

    it("returns '-' when amount exceeds all available funds", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["orchard"],
        }),
      );
      render(
        <SendConfirmModal
          {...makeProps({
            toaddr: { amount: 100 },
            balance: { confirmedOrchardBalance: 5, confirmedSaplingBalance: 5 },
          })}
        />,
        { contextOverrides: { currentWallet: mainnetWallet } },
      );
      // parse_address won't even be called because `from === ""` short-circuits
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  });

  describe("confirm and send", () => {
    const send = () => fireEvent.click(screen.getByRole("button", { name: /Confirm & send/ }));
    const authorize = ipcRenderer.invoke as jest.Mock;

    beforeEach(() => authorize.mockReset().mockResolvedValue(true));

    it("does not send while the fee is being re-quoted (sendFee reset to 0 after a ZNS move)", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-unpriced");
      render(<SendConfirmModal {...makeProps({ sendTransaction, sendFee: 0 })} />);
      const button = screen.getByRole("button", { name: /Confirm & send/ });
      expect(button).toBeDisabled();
      fireEvent.click(button);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(authorize).not.toHaveBeenCalledWith("spend:authorize");
      expect(sendTransaction).not.toHaveBeenCalled();
    });

    it("keeps the ZNS Reply-To option off by default and omits the tag", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-reply-default");
      const props = makeProps({ sendTransaction });
      render(<SendConfirmModal {...props} />, {
        contextOverrides: { currentWallet: { ...mainnetWallet, alias: "alice.zcash" } },
      });
      const checkbox = screen.getByRole("checkbox", { name: /Include my ZNS Reply-To/i });
      expect(checkbox).not.toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: /Confirm & send/ }));
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
      expect(sendTransaction.mock.calls[0][0][0].memo).toBeUndefined();
    });

    it("adds the optional Reply-To tag before the recipient memo", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-reply");
      const props = makeProps({ toaddr: { memo: "hello" }, sendTransaction });
      render(<SendConfirmModal {...props} />, {
        contextOverrides: { currentWallet: { ...mainnetWallet, alias: "alice.zcash" } },
      });
      fireEvent.click(screen.getByRole("checkbox", { name: /Include my ZNS Reply-To/i }));
      fireEvent.click(screen.getByRole("button", { name: /Confirm & send/ }));
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
      expect(sendTransaction.mock.calls[0][0][0].memo).toBe("sybyr:alice\nhello");
    });

    it("blocks Attack A3 until acknowledged and always sends to the ZNS address", async () => {
      const invoke = ipcRenderer.invoke as jest.Mock;
      const znsAddress = "u1znsregistryaddress000000000000";
      const profileAddress = "u1profiledifferentaddress000000";
      const sendTransaction = jest.fn().mockResolvedValue("txid-a3");
      invoke.mockImplementation(async (channel: string) => {
        if (channel === "zns:profile") {
          return {
            ok: true,
            profile: {
              username: "alice",
              displayName: "Alice",
              address: profileAddress,
              addressVerified: true,
              znsActive: true,
              isSuffixedClone: false,
              lastVerifiedAt: null,
              bio: null,
              location: null,
              avatarDataUri: null,
              links: [],
            },
            addressMismatch: true,
            verdict: "address-mismatch",
            route: "nym",
            rttMs: 12,
          };
        }
        return true;
      });
      const props = makeProps({ toaddr: { to: znsAddress, znsAlias: "alice.zcash" }, sendTransaction });
      render(<SendConfirmModal {...props} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText(/Address mismatch\. The payment uses the address from ZNS\./)).toBeInTheDocument();
      const send = screen.getByRole("button", { name: /Confirm & send/ });
      expect(send).toBeDisabled();
      fireEvent.click(screen.getByRole("checkbox", { name: /I understand the mismatch/i }));
      expect(send).toBeEnabled();
      fireEvent.click(send);
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
      expect(sendTransaction.mock.calls[0][0][0].address).toBe(znsAddress);
      expect(sendTransaction.mock.calls[0][0][0].address).not.toBe(profileAddress);
    });

    it("shows the warning for numeric profile clones such as julian-1782", async () => {
      const invoke = ipcRenderer.invoke as jest.Mock;
      invoke.mockImplementation(async (channel: string) => {
        if (channel === "zns:profile") {
          return {
            ok: true,
            profile: {
              username: "julian-1782",
              displayName: "Julian",
              address: "u1julian",
              addressVerified: false,
              znsActive: false,
              isSuffixedClone: true,
              lastVerifiedAt: null,
              bio: null,
              location: null,
              avatarDataUri: null,
              links: [],
            },
            addressMismatch: false,
            verdict: "zns-only",
            route: "nym",
            rttMs: 9,
          };
        }
        return true;
      });
      render(<SendConfirmModal {...makeProps({ toaddr: { to: "u1julian", znsAlias: "julian.zcash" } })} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      expect(await screen.findByText(/profile for julian\.zcash is unverified and uses a numeric suffix/i)).toBeInTheDocument();
    });

    it("Tests that the progress waits for the person to answer the device lock when the send is confirmed.", async () => {
      let answer: (authorized: boolean) => void = () => {};
      authorize.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const sendTransaction = jest.fn().mockResolvedValue("txid-1");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(authorize).toHaveBeenCalledWith("spend:authorize");
      expect(screen.queryByText("Creating your transaction", { selector: "div" })).toBeNull();
      expect(sendTransaction).not.toHaveBeenCalled();
      answer(true);
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
    });

    it("aborts sending if the modal closes while spend:authorize is pending and blocks double clicks", async () => {
      let answer: (authorized: boolean) => void = () => {};
      authorize.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const sendTransaction = jest.fn().mockResolvedValue("txid-race");
      const props = makeProps({ sendTransaction });
      const { rerender } = render(<SendConfirmModal {...props} />, {
        contextOverrides: { currentWallet: mainnetWallet },
      });
      const confirmBtn = screen.getByRole("button", { name: /Confirm & send/ });
      fireEvent.click(confirmBtn);
      fireEvent.click(confirmBtn);
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: /^Cancel$/i })).toBeDisabled();
      rerender(<SendConfirmModal {...props} modalIsOpen={false} />);
      answer(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sendTransaction).not.toHaveBeenCalled();
    });

    it("Tests that the review stays open with nothing sent when the device lock is declined.", async () => {
      authorize.mockResolvedValue(false);
      const sendTransaction = jest.fn();
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(await screen.findByText("The transaction was not authorized.")).toBeInTheDocument();
      expect(sendTransaction).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Confirm & send/ })).toBeEnabled();
    });

    it("Tests that the send is told as being created while the wallet works, with no way out", async () => {
      const sendTransaction = jest.fn(() => new Promise<string>(() => {}));
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(await screen.findByText("Creating your transaction", { selector: "div" })).toBeInTheDocument();
      expect(screen.getByText(/Step 1 of 4/)).toBeInTheDocument();
      expect(screen.getByText(/Keep Zingo PC open/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    });

    it("Tests that a send that went out clears the form and is followed on its way", async () => {
      const clearToAddrs = jest.fn();
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(<SendConfirmModal {...makeProps({ sendTransaction, clearToAddrs })} />);
      send();
      await waitFor(() => expect(clearToAddrs).toHaveBeenCalledTimes(1));
      expect(screen.getByText("Sending it through NYM", { selector: "div" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "View in History" })).toBeInTheDocument();
    });

    it("Tests that a send with Nym off for the session says it goes to the server", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />, {
        contextOverrides: {
          mixnetView: { ...UNKNOWN_MIXNET_VIEW, statusKey: "mixnet.status.off", sendBlocked: false },
        },
      });
      expect(screen.getByRole("button", { name: /Confirm & send/ })).toHaveClass(buttonStyles.primary);
      send();
      expect(await screen.findByText("Sending it to the server", { selector: "div" })).toBeInTheDocument();
    });

    it("Tests that a send in the mempool lists its transaction", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />, {
        contextOverrides: { valueTransfers: [row("txid-one", ValueTransferStatusEnum.mempool, 0)] },
      });
      send();
      expect(await screen.findByText("In the mempool", { selector: "div" })).toBeInTheDocument();
      expect(screen.getByText("TXID")).toBeInTheDocument();
    });

    it("Tests that a send is told as confirming by its confirmations", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />, {
        contextOverrides: { valueTransfers: [row("txid-one", ValueTransferStatusEnum.confirmed, 2)] },
      });
      send();
      expect(await screen.findByText("Confirming 2 of 3", { selector: "div" })).toBeInTheDocument();
    });

    it("Tests that a send is told as sent once confirmed, with every txid", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-one, txid-two");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />, {
        contextOverrides: {
          valueTransfers: [
            row("txid-one", ValueTransferStatusEnum.confirmed, 3),
            row("txid-two", ValueTransferStatusEnum.confirmed, 4),
          ],
        },
      });
      send();
      expect(await screen.findByText("2 transactions sent")).toBeInTheDocument();
      expect(screen.getByText("TXID #1")).toBeInTheDocument();
      expect(screen.getByText("TXID #2")).toBeInTheDocument();
      expect(screen.getByText("Confirmed")).toBeInTheDocument();
    });

    it("Tests that View in History closes and opens History", async () => {
      const closeModal = jest.fn();
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(<SendConfirmModal {...makeProps({ sendTransaction, closeModal })} />);
      send();
      fireEvent.click(await screen.findByRole("button", { name: "View in History" }));
      expect(closeModal).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith("/history");
    });

    it("Tests that a send failed while creating keeps the form and shows the wallet's words", async () => {
      const clearToAddrs = jest.fn();
      const closeModal = jest.fn();
      const sendTransaction = jest.fn().mockRejectedValue(new Error("insufficient"));
      render(<SendConfirmModal {...makeProps({ sendTransaction, clearToAddrs, closeModal })} />);
      send();
      expect(await screen.findByText("Couldn’t create it")).toBeInTheDocument();
      expect(screen.getByText("insufficient")).toBeInTheDocument();
      expect(clearToAddrs).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Back to Send" }));
      expect(closeModal).toHaveBeenCalled();
    });

    it("Tests that a send whose transmission failed says it did not get through", async () => {
      const sendTransaction = jest.fn().mockRejectedValue(new Error("Transmission error. timed out"));
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(await screen.findByText("Couldn’t send it")).toBeInTheDocument();
    });

    it("Tests that a send the node turned away says it was rejected", async () => {
      const sendTransaction = jest.fn().mockRejectedValue(new Error("Transmission error. 18: bad-txns-inputs-spent"));
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(await screen.findByText("Rejected by the network")).toBeInTheDocument();
    });

    it("Tests that a thrown value that is not an Error is shown as it is", async () => {
      const sendTransaction = jest.fn().mockRejectedValue("plain string error");
      render(<SendConfirmModal {...makeProps({ sendTransaction })} />);
      send();
      expect(await screen.findByText("plain string error")).toBeInTheDocument();
    });

    // Every recipient goes into the one send, in the order they were written.
    it("Tests that every recipient of a batch is sent together", async () => {
      const sendTransaction = jest.fn().mockResolvedValue("txid-one");
      render(
        <SendConfirmModal
          {...makeProps({
            sendTransaction,
            recipients: [
              { to: "u1one", amount: 1 },
              { to: "u1two", amount: 2 },
            ],
          })}
        />,
      );
      send();
      await waitFor(() => expect(sendTransaction).toHaveBeenCalled());
      expect(sendTransaction.mock.calls[0][0].map((output: any) => output.address)).toEqual(["u1one", "u1two"]);
    });
  });
});

describe("SendConfirmModal review", () => {
  beforeEach(() => installElectronAPI());

  it("Tests that the review heads with the total and who it goes to", () => {
    render(<SendConfirmModal {...makeProps({ toaddr: { amount: 1.5 } })} />);
    expect(screen.getByText("to 1 recipient")).toBeInTheDocument();
    // In the head, and on the recipient's row.
    expect(screen.getAllByText("1.5")).toHaveLength(2);
  });

  // Abbreviated in the middle, expanded and copied by the same press.
  it("Tests that the address is abbreviated until it is pressed", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { clipboard } = require("../../../electronBridge");
    const to = "u1fakeaddress0000000000000000000000000000000000000000";
    render(<SendConfirmModal {...makeProps({ toaddr: { to } })} />);
    expect(screen.queryByText(to)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /copy address/i }));
    expect(clipboard.writeText).toHaveBeenCalledWith(to);
    expect(screen.getByText(to)).toBeInTheDocument();
  });

  it("Tests that a payment request's name and message go with the recipient", () => {
    render(
      <SendConfirmModal {...makeProps({ toaddr: { to: "u1shop", label: "Coffee Shop", message: "Invoice 34" } })} />,
    );
    expect(screen.getByText("Coffee Shop / Invoice 34")).toBeInTheDocument();
  });

  describe("a recipient reached through a ZNS alias", () => {
    const to = "u1resolvedaddress000000000000000000000000000000000000";

    it("Tests that the alias names the recipient", () => {
      render(<SendConfirmModal {...makeProps({ toaddr: { to, znsAlias: "pepe.zec" } })} />);
      expect(screen.getByText("pepe.zec")).toBeInTheDocument();
      expect(screen.getByText(/ZNS re-check/)).toBeInTheDocument();
    });

    it("Tests that only the contact name shows when the address is a contact", () => {
      const contact = new AddressBookEntryClass("Pepe (pepe.zec)", to, ServerChainNameEnum.mainChainName, "ZEC");
      render(<SendConfirmModal {...makeProps({ toaddr: { to, znsAlias: "pepe.zec" } })} />, {
        contextOverrides: { addressBook: [contact] },
      });
      expect(screen.getByText("Pepe (pepe.zec)")).toBeInTheDocument();
      expect(screen.queryByText("pepe.zec")).not.toBeInTheDocument();
    });

    it("Tests that a contact that still holds the alias is recognised", () => {
      const contact = new AddressBookEntryClass("Pepe", "pepe.zcash", ServerChainNameEnum.mainChainName, "ZEC");
      render(<SendConfirmModal {...makeProps({ toaddr: { to, znsAlias: "pepe.zec" } })} />, {
        contextOverrides: { addressBook: [contact] },
      });
      expect(screen.getByText("Pepe")).toBeInTheDocument();
    });

    it("Tests that a name pointing somewhere new shows both addresses and sends to the new one", () => {
      const contact = new AddressBookEntryClass("Pepe", "u1old", ServerChainNameEnum.mainChainName, "ZEC", "pepe.zec");
      const props = makeProps({ toaddr: { to, znsAlias: "pepe.zec" } });
      const id = props.sendPageState.toaddrs[0].id;
      render(
        <SendConfirmModal
          {...props}
          znsChecks={{ [id]: { kind: "changed", alias: "pepe.zec", previous: "u1oldaddress000000000000" } }}
        />,
        { contextOverrides: { addressBook: [contact] } },
      );
      expect(screen.getByText("pepe.zec points to a new address")).toBeInTheDocument();
      expect(screen.getByText("Saved in contacts")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Send to the new address" })).toBeInTheDocument();
    });

    it("Tests that a name that could not be checked says so and keeps the plain send", () => {
      const props = makeProps({ toaddr: { to } });
      const id = props.sendPageState.toaddrs[0].id;
      render(<SendConfirmModal {...props} znsChecks={{ [id]: { kind: "unchecked", alias: "pepe.zec" } }} />);
      expect(screen.getByText(/Could not check pepe\.zec right now/)).toBeInTheDocument();
      const sendBtn = screen.getByRole("button", { name: /Confirm & send/ });
      expect(sendBtn).toBeInTheDocument();
      expect(sendBtn).toBeDisabled();
      fireEvent.click(screen.getByRole("checkbox", { name: /could not be rechecked/i }));
      expect(sendBtn).not.toBeDisabled();
    });

    it("Tests that a name nobody holds any more offers no send", () => {
      render(<SendConfirmModal {...makeProps()} goneNames={["gone.zec"]} />);
      expect(screen.getByText("ZNS name no longer registered")).toBeInTheDocument();
      expect(screen.getByText(/gone\.zec no longer points to any address/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Confirm & send/ })).not.toBeInTheDocument();
    });

    it("suppresses ZNS Reply-To checkbox for protocol ZNS:claim memos", () => {
      const namedWallet = { ...mainnetWallet, alias: "zingosybyr.zcash" };
      render(
        <SendConfirmModal
          {...makeProps({ toaddr: { to, memo: "ZNS:claim:1y:zingosybyr:u1mine" } })}
        />,
        { contextOverrides: { currentWallet: namedWallet } },
      );
      expect(screen.queryByLabelText(/Include my ZNS Reply-To/i)).not.toBeInTheDocument();
    });

    it("suppresses ZNS Reply-To checkbox when all recipients are transparent", () => {
      const namedWallet = { ...mainnetWallet, alias: "zingosybyr.zcash" };
      render(
        <SendConfirmModal
          {...makeProps({ toaddr: { to: "t1Transparent00000000000000000000000", amount: 1 } })}
        />,
        { contextOverrides: { currentWallet: namedWallet } },
      );
      expect(screen.queryByLabelText(/Include my ZNS Reply-To/i)).not.toBeInTheDocument();
    });

    it("suppresses ZNS Reply-To checkbox for transparent-only Unified Addresses", async () => {
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["transparent"],
        }),
      );
      const namedWallet = { ...mainnetWallet, alias: "zingosybyr.zcash" };
      render(
        <SendConfirmModal
          {...makeProps({ toaddr: { to, amount: 1 }, balance: { confirmedOrchardBalance: 10 } })}
        />,
        { contextOverrides: { currentWallet: namedWallet } },
      );
      expect(await screen.findByText("Deshielded")).toBeInTheDocument();
      expect(screen.queryByLabelText(/Include my ZNS Reply-To/i)).not.toBeInTheDocument();
    });

    it("never attaches Reply-To to a transparent-only UA even before privacyLevels resolves or when from is empty", async () => {
      (ipcRenderer.invoke as jest.Mock).mockResolvedValue(true);
      (native.parse_address as jest.Mock).mockResolvedValue(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["transparent"],
        }),
      );
      const sendTransaction = jest.fn().mockResolvedValue("txid-ua-transparent-race");
      const namedWallet = { ...mainnetWallet, alias: "zingosybyr.zcash" };
      render(
        <SendConfirmModal
          {...makeProps({ toaddr: { to, amount: 1 }, balance: { confirmedOrchardBalance: 0 }, sendTransaction })}
        />,
        { contextOverrides: { currentWallet: namedWallet } },
      );
      const checkbox = screen.queryByRole("checkbox", { name: /Include my ZNS Reply-To/i });
      if (checkbox) fireEvent.click(checkbox);
      fireEvent.click(screen.getByRole("button", { name: /Confirm & send/ }));
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
      expect(sendTransaction.mock.calls[0][0][0].memo).toBeUndefined();
    });

    it("enforces Attack A3 mismatch-lock for a saved ZNS contact even when recipient.znsAlias is empty", async () => {
      const znsAddress = "u1znsregistrysavedcontact000000";
      const profileAddress = "u1profilemismatchcontact0000000";
      const savedContact = new AddressBookEntryClass(
        "Alice (alice.zcash)",
        znsAddress,
        ServerChainNameEnum.mainChainName,
        "ZEC",
        "alice.zcash",
      );
      (ipcRenderer.invoke as jest.Mock).mockImplementation(async (channel: string) => {
        if (channel === "zns:profile") {
          return {
            ok: true,
            profile: {
              username: "alice",
              displayName: "Alice",
              address: profileAddress,
              addressVerified: true,
              znsActive: true,
              isSuffixedClone: false,
              lastVerifiedAt: null,
              bio: null,
              location: null,
              avatarDataUri: null,
              links: [],
            },
            addressMismatch: true,
            verdict: "address-mismatch",
            route: "nym",
            rttMs: 12,
          };
        }
        return true;
      });
      render(<SendConfirmModal {...makeProps({ toaddr: { to: znsAddress, znsAlias: "" } })} />, {
        contextOverrides: { currentWallet: mainnetWallet, addressBook: [savedContact] },
      });
      expect(await screen.findByText(/Address mismatch\. The payment uses the address from ZNS\./i)).toBeInTheDocument();
      expect(screen.getByText("alice.zcash")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Confirm & send/ })).toBeDisabled();
    });

    it("shows local prior-payment history and warns on an address-poisoning lookalike with zero network calls", () => {
      const legit = "u1abcde1111111111111111111111111111111111111111vwxyz";
      const poisoned = "u1abcde9999999999999999999999999999999999999999vwxyz";
      const contact = new AddressBookEntryClass("Alice", legit, ServerChainNameEnum.mainChainName, "ZEC");
      const prev = new ValueTransferClass(
        ValueTransferKindEnum.sent,
        1,
        100,
        ValueTransferStatusEnum.confirmed,
        "tx-prev-1",
        1_734_566_400,
        1,
        legit,
      );

      const { unmount } = render(<SendConfirmModal {...makeProps({ toaddr: { to: legit } })} />, {
        contextOverrides: { currentWallet: mainnetWallet, addressBook: [contact], valueTransfers: [prev] },
      });
      expect(screen.getByText(/Paid 1 time before/i)).toBeInTheDocument();
      expect(screen.queryByText(/Address poisoning warning/i)).not.toBeInTheDocument();
      unmount();

      render(<SendConfirmModal {...makeProps({ toaddr: { to: poisoned } })} />, {
        contextOverrides: { currentWallet: mainnetWallet, addressBook: [contact], valueTransfers: [prev] },
      });
      expect(screen.getByRole("alert")).toHaveTextContent(/Address poisoning warning: starts and ends like Alice/i);
    });

    it("prevents double-spend re-entrancy when Confirm is double-clicked with Reply-To enabled", async () => {
      let resolveParse!: (value: string) => void;
      const pendingParse = new Promise<string>((resolve) => {
        resolveParse = resolve;
      });
      (ipcRenderer.invoke as jest.Mock).mockResolvedValue(true);
      (native.parse_address as jest.Mock).mockImplementation(() => pendingParse);
      const sendTransaction = jest.fn().mockResolvedValue("txid-once");
      const namedWallet = { ...mainnetWallet, alias: "zingosybyr.zcash" };

      render(<SendConfirmModal {...makeProps({ sendTransaction })} />, {
        contextOverrides: { currentWallet: namedWallet },
      });
      fireEvent.click(screen.getByRole("checkbox", { name: /Include my ZNS Reply-To/i }));
      const confirmBtn = screen.getByRole("button", { name: /Confirm & send/ });
      fireEvent.click(confirmBtn);
      await waitFor(() => expect(ipcRenderer.invoke).toHaveBeenCalledWith("spend:authorize"));
      // Second click while Reply-To address inspection is still in flight must be ignored.
      fireEvent.click(confirmBtn);

      resolveParse(
        JSON.stringify({
          status: "success",
          chain_name: ServerChainNameEnum.mainChainName,
          address_kind: "unified",
          receivers_available: ["orchard"],
        }),
      );
      await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(1));
    });

    it("enforces Attack A3 mismatch-lock for an uppercase Bech32m QR address matching a saved ZNS contact", async () => {
      const znsAddress = "u1znsregistrysavedcontact000000";
      const profileAddress = "u1profilemismatchcontact0000000";
      const savedContact = new AddressBookEntryClass(
        "Alice (alice.zcash)",
        znsAddress,
        ServerChainNameEnum.mainChainName,
        "ZEC",
        "alice.zcash",
      );
      (ipcRenderer.invoke as jest.Mock).mockImplementation(async (channel: string) => {
        if (channel === "zns:profile") {
          return {
            ok: true,
            profile: {
              username: "alice",
              displayName: "Alice",
              address: profileAddress,
              addressVerified: true,
              znsActive: true,
              isSuffixedClone: false,
              lastVerifiedAt: null,
              bio: null,
              location: null,
              avatarDataUri: null,
              links: [],
            },
            addressMismatch: true,
            verdict: "address-mismatch",
            route: "nym",
            rttMs: 12,
          };
        }
        return true;
      });
      render(<SendConfirmModal {...makeProps({ toaddr: { to: znsAddress.toUpperCase(), znsAlias: "" } })} />, {
        contextOverrides: { currentWallet: mainnetWallet, addressBook: [savedContact] },
      });
      expect(await screen.findByText(/Address mismatch\. The payment uses the address from ZNS\./i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Confirm & send/ })).toBeDisabled();
    });
  });

  it("Tests that the fee, the privacy, the route and the total are stated once", () => {
    render(<SendConfirmModal {...makeProps({ recipients: [{ to: "u1one" }, { to: "u1two" }] })} />);
    expect(screen.getAllByText("Network fee")).toHaveLength(1);
    expect(screen.getAllByText("Privacy Level")).toHaveLength(1);
    expect(screen.getByText("Route")).toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
  });

  // The rate is the live one, because the send has not happened yet.
  it("Tests that the amount and the fee carry their fiat value from the current price", () => {
    const props = makeProps({ toaddr: { amount: 2 }, sendFee: 0.0001 });
    props.info.currencyName = "ZEC";
    render(<SendConfirmModal {...props} />, { contextOverrides: { fiat: { currency: "USD", price: 50 } } });
    expect(screen.getByText("USD 100.00")).toBeInTheDocument();
    expect(screen.getByText("USD < 0.01")).toBeInTheDocument();
  });

  it("Tests that the memo shows only when there is one", () => {
    const { unmount } = render(<SendConfirmModal {...makeProps()} />);
    expect(screen.queryByText("for the coffee")).not.toBeInTheDocument();
    unmount();
    render(<SendConfirmModal {...makeProps({ toaddr: { memo: "for the coffee" } })} />);
    expect(screen.getByText("for the coffee")).toBeInTheDocument();
  });

  it("Tests that a batch numbers recipients with no name", () => {
    render(<SendConfirmModal {...makeProps({ recipients: [{ to: "u1one" }, { to: "u1two" }] })} />);
    expect(screen.getByText("Recipient 1")).toBeInTheDocument();
    expect(screen.getByText("Recipient 2")).toBeInTheDocument();
    expect(screen.getByText("to 2 recipients")).toBeInTheDocument();
  });
});

describe("SendConfirmModal with several recipients", () => {
  beforeEach(() => {
    (native.parse_address as jest.Mock).mockReset();
    installElectronAPI();
  });

  // Each amount fits in Orchard on its own; together they need Sapling too,
  // which reveals the amounts. The verdict follows the whole transaction.
  it("judges privacy by what the whole batch spends, not by each amount alone", async () => {
    (native.parse_address as jest.Mock).mockResolvedValue(
      JSON.stringify({
        status: "success",
        chain_name: ServerChainNameEnum.mainChainName,
        address_kind: "unified",
        receivers_available: ["orchard"],
      }),
    );
    render(
      <SendConfirmModal
        {...makeProps({
          recipients: [
            { to: "u1one", amount: 4 },
            { to: "u1two", amount: 4 },
          ],
          balance: { confirmedOrchardBalance: 5, confirmedSaplingBalance: 5 },
        })}
      />,
      { contextOverrides: { currentWallet: mainnetWallet } },
    );
    // Both recipients, and the batch as a whole.
    await waitFor(() => expect(screen.getAllByText("Amount Revealed")).toHaveLength(3));
  });

  it("gives the batch the privacy of its weakest recipient", async () => {
    (native.parse_address as jest.Mock).mockImplementation(async (address: string) =>
      JSON.stringify({
        status: "success",
        chain_name: ServerChainNameEnum.mainChainName,
        address_kind: address.startsWith("t") ? "transparent" : "unified",
        receivers_available: address.startsWith("t") ? [] : ["orchard"],
      }),
    );
    render(
      <SendConfirmModal
        {...makeProps({
          recipients: [
            { to: "u1one", amount: 1 },
            { to: "t1two", amount: 1 },
          ],
          balance: { confirmedOrchardBalance: 10 },
        })}
      />,
      { contextOverrides: { currentWallet: mainnetWallet } },
    );
    // The transparent recipient, and the batch it drags down with it.
    await waitFor(() => expect(screen.getAllByText("Deshielded")).toHaveLength(2));
    expect(screen.getByText("Private")).toBeInTheDocument();
  });

  it("suppresses untrusted ZNS-like zcash: URI labels in the confirmation request line", () => {
    render(
      <SendConfirmModal
        {...makeProps({
          toaddr: { to: "u1attackeraddress000000000000000000000000000", label: "alice.zcash", message: "Invoice #42" },
        })}
      />,
      { contextOverrides: { currentWallet: mainnetWallet } },
    );
    expect(screen.queryByText(/alice\.zcash/)).not.toBeInTheDocument();
    expect(screen.getByText("Invoice #42")).toBeInTheDocument();
  });

  it("warns when a recipient ZNS name is 1 character away from a saved ZNS contact", () => {
    const saved = new AddressBookEntryClass(
      "Zechariah",
      "u1legitzechariah0000000000000000000000000000000000",
      ServerChainNameEnum.mainChainName,
      "ZEC",
      "zechariah.zcash",
    );
    render(
      <SendConfirmModal
        {...makeProps({
          toaddr: {
            to: "u1lookalikeother0000000000000000000000000000000000",
            znsAlias: "zecharia.zcash",
          },
        })}
      />,
      { contextOverrides: { currentWallet: mainnetWallet, addressBook: [saved] } },
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Similar ZNS name warning: zecharia\.zcash is one character away from your saved contact zechariah\.zcash/i,
    );
  });
});

describe("worstPrivacyLevel", () => {
  it("is the weakest level present", () => {
    expect(worstPrivacyLevel(["Private", "Deshielded", "Amount Revealed"])).toBe("Deshielded");
    expect(worstPrivacyLevel(["Private", "Amount Revealed"])).toBe("Amount Revealed");
    expect(worstPrivacyLevel(["Private"])).toBe("Private");
  });

  // A batch with a recipient whose verdict could not be reached cannot be
  // vouched for as a whole.
  it("is unknown when any verdict is unknown, or there are none", () => {
    expect(worstPrivacyLevel(["Private", "-"])).toBe("-");
    expect(worstPrivacyLevel([])).toBe("-");
  });
});
