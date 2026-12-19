import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { render } from "../../../test-utils";
import VerifyAddressModal from "./VerifyAddressModal";

jest.mock("../../../electronBridge");

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { native, ipcRenderer } = require("../../../electronBridge");

const typeAndVerify = (value: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Address" }), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: /verify(?: via nym)?/i }));
};

beforeEach(() => {
  (native.check_my_address as jest.Mock).mockReset();
});

describe("VerifyAddressModal", () => {
  it("Tests that Verify waits for an address when the field is empty", () => {
    render(<VerifyAddressModal onClose={jest.fn()} />);
    expect(screen.getByRole("button", { name: "Verify" })).toBeDisabled();
  });

  it("Tests that it says the address is this wallet's when zingolib derived it", async () => {
    native.check_my_address.mockResolvedValue(JSON.stringify({ is_wallet_address: true }));
    render(<VerifyAddressModal onClose={jest.fn()} />);
    typeAndVerify(" u1mine ");
    expect(await screen.findByText(/belongs to this wallet/)).toBeInTheDocument();
    expect(native.check_my_address).toHaveBeenCalledWith("u1mine");
  });

  it("Tests that it warns when the address is not this wallet's", async () => {
    native.check_my_address.mockResolvedValue(JSON.stringify({ is_wallet_address: false }));
    render(<VerifyAddressModal onClose={jest.fn()} />);
    typeAndVerify("zcash:u1other?amount=1");
    expect(await screen.findByText(/isn’t from this wallet/)).toBeInTheDocument();
    expect(native.check_my_address).toHaveBeenCalledWith("u1other");
  });

  it("Tests that a check zingolib refuses shows its error when the address does not decode", async () => {
    native.check_my_address.mockRejectedValue(new Error("Error: read: not a Zcash address"));
    render(<VerifyAddressModal onClose={jest.fn()} />);
    typeAndVerify("nonsense");
    expect(await screen.findByText("Error: read: not a Zcash address")).toBeInTheDocument();
  });
});

const showNameCheck = () =>
  render(<VerifyAddressModal onClose={jest.fn()} />, {
    contextOverrides: { currentWallet: { id: 1, chain_name: "test" } as never },
  });

it("checks a resolved name against the native wallet keys", async () => {
  ipcRenderer.invoke
    .mockReset()
    .mockResolvedValueOnce({ chain: "test" })
    .mockResolvedValueOnce({ ok: true, address: "utest1mine", route: "nym", rttMs: 1100 });
  native.check_my_address.mockResolvedValue('{"is_wallet_address":true}');
  showNameCheck();
  expect(ipcRenderer.invoke).not.toHaveBeenCalled();
  typeAndVerify("alma.zcash");
  expect(screen.getByRole("button", { name: "Verify via Nym" })).toBeInTheDocument();
  expect(await screen.findByText(/^This address belongs to this wallet/)).toBeInTheDocument();
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("zns:resolve", "alma", "test", { fresh: true });
  expect(native.check_my_address).toHaveBeenCalledWith("utest1mine");
  expect(screen.getByText("via Nym · 1.1s")).toBeInTheDocument();
});

it("rejects a Cyrillic lookalike before sending a query", async () => {
  ipcRenderer.invoke.mockReset();
  showNameCheck();
  typeAndVerify("аlma.zcash");
  expect(await screen.findByText(/Could not verify/)).toBeInTheDocument();
  expect(ipcRenderer.invoke).not.toHaveBeenCalled();
  expect(native.check_my_address).not.toHaveBeenCalled();
});

it("accepts mixed-case .zcash and .zec aliases", async () => {
  ipcRenderer.invoke
    .mockReset()
    .mockResolvedValueOnce({ chain: "test" })
    .mockResolvedValueOnce({ ok: true, address: "utest1mine", route: "nym", rttMs: 900 });
  native.check_my_address.mockResolvedValue('{"is_wallet_address":true}');
  showNameCheck();
  typeAndVerify("ZingoSybyr.ZEC");
  expect(await screen.findByText(/^This address belongs to this wallet/)).toBeInTheDocument();
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("zns:resolve", "zingosybyr", "test", { fresh: true });
  expect(native.check_my_address).toHaveBeenCalledWith("utest1mine");
});
