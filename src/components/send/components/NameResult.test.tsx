import React from "react";
import { screen } from "@testing-library/react";
import { render } from "../../../test-utils";
import NameResult, { nameQueryOf } from "./NameResult";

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
});
