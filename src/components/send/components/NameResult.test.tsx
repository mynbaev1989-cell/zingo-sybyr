import React from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { render } from "../../../test-utils";
import { StaticI18n } from "../../../i18n/i18n";
import { ipcRenderer } from "../../../electronBridge";
import { clearZnsRendererCache } from "../../../utils/zns";
import { ServerChainNameEnum } from "../../appstate";
import NameResult, { NAME_LOOKUP_MS, nameQueryOf, useNameLookup } from "./NameResult";

jest.mock("../../../electronBridge");

describe("NameResult route labels", () => {
  const onPick = jest.fn();

  it("shows the Nym route and lookup duration", () => {
    render(
      <NameResult
        lookup={{ kind: "found", name: "alice.zec", address: "u1alice", route: "nym", rttMs: 2450 }}
        onPick={onPick}
      />
    );
    expect(screen.getByText(/via Nym · 2\.5s/)).toBeInTheDocument();
  });

  it.each(["cache", "clearnet"] as const)("shows the %s route", (route) => {
    render(
      <NameResult
        lookup={{ kind: "found", name: "alice.zec", address: "u1alice", route }}
        onPick={onPick}
      />
    );
    expect(screen.getByText("Not in your contacts · u1alice · " + (route === "cache" ? "via cache" : route))).toBeInTheDocument();
  });

  it("rejects BOM/invisible spoof characters in nameQueryOf and avoids NaNs on non-finite rttMs", () => {
    expect(nameQueryOf("\uFEFFalice.zcash")).toBe("");
    expect(nameQueryOf("аlice.zcash")).toBe("");
    expect(nameQueryOf(" alice.zcash ")).toBe("alice.zcash");
    render(
      <NameResult
        lookup={{ kind: "found", name: "alice.zec", address: "u1alice", route: "nym", rttMs: Number.NaN }}
        onPick={onPick}
      />,
    );
    expect(screen.getByText("Not in your contacts · u1alice · via Nym")).toBeInTheDocument();
  });

  it("marks non-built-in custom resolver answers clearly while keeping built-in resolvers clean", () => {
    const { rerender } = render(
      <NameResult
        lookup={{
          kind: "found",
          name: "alice.zcash",
          address: "u1alice",
          route: "nym",
          rttMs: 1200,
          endpoint: "https://custom.example.org/zns",
        }}
        onPick={onPick}
      />,
    );
    expect(screen.getByText(/via Nym · 1\.2s · custom resolver/)).toBeInTheDocument();

    rerender(
      <NameResult
        lookup={{
          kind: "found",
          name: "alice.zcash",
          address: "u1alice",
          route: "nym",
          rttMs: 1200,
          endpoint: "https://main.zcashnames.com",
        }}
        onPick={onPick}
      />,
    );
    expect(screen.queryByText(/custom resolver/)).not.toBeInTheDocument();
  });

  it("localizes accessible button label and Nym route in Russian", () => {
    render(
      <StaticI18n language="ru">
        <NameResult
          lookup={{ kind: "found", name: "alice.zec", address: "u1alice", route: "nym", rttMs: 1800 }}
          onPick={onPick}
        />
      </StaticI18n>,
    );
    expect(screen.getByRole("button", { name: "Оплатить alice.zec" })).toBeInTheDocument();
    expect(screen.getByText(/через Nym · 1\.8 с/)).toBeInTheDocument();
  });

  it("treats Testnet P2SH t2... addresses as addresses, never passive ZNS queries", () => {
    expect(nameQueryOf("t2HifwjUj9uyxr9bKNRRWxvuQonWpUBGDKL")).toBe("");
  });

  it("masks saved contact labels in Discreet Mode", () => {
    render(
      <NameResult
        lookup={{ kind: "found", name: "zechariah.zcash", address: "u1zechariah", route: "nym", rttMs: 1200 }}
        contact="Private Landlord"
        onPick={onPick}
      />,
      { contextOverrides: { discreet: true } },
    );
    expect(screen.queryByText(/Private Landlord/)).not.toBeInTheDocument();
    expect(screen.getByText(/Your contact ••••/)).toBeInTheDocument();
  });

  it("discards a stale in-flight ZNS resolution if the resolver cache is cleared mid-flight", async () => {
    let resolveIpc!: (v: unknown) => void;
    (ipcRenderer.invoke as jest.Mock).mockReturnValueOnce(new Promise((r) => (resolveIpc = r)));
    const Harness = () => {
      const lookup = useNameLookup("alice.zcash", ServerChainNameEnum.mainChainName);
      return <div data-testid="lookup-state">{lookup.kind === "found" ? lookup.address : lookup.kind}</div>;
    };
    render(<Harness />);
    await new Promise((r) => setTimeout(r, NAME_LOOKUP_MS + 40));
    clearZnsRendererCache();
    await act(async () => {
      resolveIpc({ ok: true, address: "u1fromoldresolver", route: "nym", rttMs: 100 });
    });
    await waitFor(() => expect(screen.getByTestId("lookup-state")).toHaveTextContent("failed"));
  });
});
