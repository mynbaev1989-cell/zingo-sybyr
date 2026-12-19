import React from "react";
import { screen } from "@testing-library/react";
import { render } from "../../../test-utils";
import ZnsProfileCard from "./ZnsProfileCard";
import * as zns from "../../../utils/zns";
import { ServerChainNameEnum } from "../../appstate";

jest.mock("../../../electronBridge");

const baseProfile: zns.ZcashMeProfile = {
  username: "alice",
  displayName: "Alice",
  address: "u1alice",
  addressVerified: true,
  znsActive: true,
  isSuffixedClone: false,
  lastVerifiedAt: null,
  bio: "Hello",
  location: null,
  avatarDataUri: null,
  links: [],
};

describe("ZnsProfileCard", () => {
  afterEach(() => jest.restoreAllMocks());

  it("shows the verified profile and keeps the ZNS recipient visible", async () => {
    const avatarDataUri = "data:image/png;base64,iVBORw0KGgo=";
    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValue({
      ok: true,
      profile: { ...baseProfile, avatarDataUri },
      addressMismatch: false,
      verdict: "verified-match",
      route: "nym",
      rttMs: 12,
    });
    render(<ZnsProfileCard name="alice.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />);
    expect(await screen.findByText("Verified profile")).toBeInTheDocument();
    expect(screen.getByAltText("")).toHaveAttribute("src", avatarDataUri);
    expect(screen.getByText("ZNS recipient")).toBeInTheDocument();
    expect(screen.getByText("Hello")).toBeInTheDocument();
  });

  it("shows address mismatches as an alert and identifies the retained ZNS destination", async () => {
    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValue({
      ok: true,
      profile: { ...baseProfile, address: "u1different" },
      addressMismatch: true,
      verdict: "address-mismatch",
      route: "nym",
      rttMs: 10,
    });
    render(
      <ZnsProfileCard name="alice.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />,
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/payment destination remains the ZNS address/i)).toBeInTheDocument();
  });

  it("warns about a numeric suffix clone such as julian-1782", async () => {
    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValue({
      ok: true,
      profile: { ...baseProfile, username: "julian-1782", isSuffixedClone: true, addressVerified: false },
      addressMismatch: false,
      verdict: "zns-only",
      route: "nym",
      rttMs: 8,
    });
    render(
      <ZnsProfileCard name="julian.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />,
    );
    expect(await screen.findByText(/numeric suffix; its name differs from julian\.zcash/i)).toBeInTheDocument();
    expect(screen.getByText("julian-1782.zcash")).toBeInTheDocument();
    expect(screen.getByText("ZNS name · profile not verified").className).not.toContain("verified");
  });

  it("warns on mixed-script homoglyphs in displayName without flagging pure Cyrillic names", async () => {
    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
      ok: true,
      profile: { ...baseProfile, displayName: "Z\u0435chariah" },
      addressMismatch: false,
      verdict: "verified-match",
      route: "nym",
      rttMs: 11,
    });
    const { unmount } = render(
      <ZnsProfileCard name="zechariah.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />,
    );
    expect(await screen.findByText(/mixed-script or invisible characters/i)).toBeInTheDocument();
    unmount();

    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
      ok: true,
      profile: { ...baseProfile, displayName: "Ерасыл" },
      addressMismatch: false,
      verdict: "verified-match",
      route: "nym",
      rttMs: 11,
    });
    render(<ZnsProfileCard name="erasyl.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />);
    expect(await screen.findByText("Ерасыл")).toBeInTheDocument();
    expect(screen.queryByText(/mixed-script or invisible characters/i)).not.toBeInTheDocument();
  });

  it("warns on bidi isolate characters, Greek homoglyphs, and spoofed usernames", async () => {
    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
      ok: true,
      profile: { ...baseProfile, displayName: "Alice\u2067Bob" },
      addressMismatch: false,
      verdict: "verified-match",
      route: "nym",
      rttMs: 11,
    });
    const { unmount } = render(
      <ZnsProfileCard name="alice.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />,
    );
    expect(await screen.findByText(/mixed-script or invisible characters/i)).toBeInTheDocument();
    unmount();

    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
      ok: true,
      profile: { ...baseProfile, displayName: "Normal", username: "al\u03B9ce" },
      addressMismatch: false,
      verdict: "zns-only",
      route: "nym",
      rttMs: 11,
    });
    render(<ZnsProfileCard name="alice.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />);
    expect(await screen.findByText(/mixed-script or invisible characters/i)).toBeInTheDocument();
  });

  it("warns on Hangul Filler, Roman numeral, and Kelvin sign spoofs while allowing pure Kazakh", async () => {
    for (const bad of ["Alice\u3164", "A\u217C\u2170\u217De", "\u212Aen"]) {
      jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
        ok: true,
        profile: { ...baseProfile, displayName: bad },
        addressMismatch: false,
        verdict: "verified-match",
        route: "nym",
        rttMs: 11,
      });
      const { unmount } = render(
        <ZnsProfileCard name="alice.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />,
      );
      expect(await screen.findByText(/mixed-script or invisible characters/i)).toBeInTheDocument();
      unmount();
    }

    jest.spyOn(zns, "lookupZcashMeProfile").mockResolvedValueOnce({
      ok: true,
      profile: { ...baseProfile, displayName: "Қазақстан" },
      addressMismatch: false,
      verdict: "verified-match",
      route: "nym",
      rttMs: 11,
    });
    render(<ZnsProfileCard name="kz.zcash" chain={ServerChainNameEnum.mainChainName} znsAddress="u1alice" />);
    expect(await screen.findByText("Қазақстан")).toBeInTheDocument();
    expect(screen.queryByText(/mixed-script or invisible characters/i)).not.toBeInTheDocument();
  });
});
