import {
  clearZnsReverseCache,
  displaySybyrMemo,
  extractExternalSentUAs,
  isClearnetRoute,
  localizeRouteLabel,
  lookupNames,
  lookupVerifiedAddressName,
  matchesChain,
  onZnsReverseCacheClear,
  parseSybyrReplyTo,
  resolvePrivateName,
} from "./znsReverse";
import { ipcRenderer } from "../electronBridge";

jest.mock("../electronBridge");

const sent = (address: string) => ({ type: "sent", address });

it("only includes distinct external sent UAs, never own, transparent, malformed or incoming addresses", () => {
  const transfers = [
    sent("u1external"),
    sent("u1external"),
    sent("utest1second"),
    sent("utest1mine"),
    sent("u1owner"),
    sent("t1secret"),
    sent("tmine"),
    sent("zs1private"),
    sent("u1"),
    sent("u1bad name"),
    sent("u1a\n"),
    { type: "received", address: "u1incoming" },
    { type: "send-to-self", address: "u1self" },
    { type: "sent" },
  ];
  expect(extractExternalSentUAs(transfers, new Set(["utest1mine", "U1OWNER"]))).toEqual(["u1external", "utest1second"]);
});

it("rejects other networks", () => {
  expect(matchesChain("utest1abcd", "main")).toBe(false);
  expect(matchesChain("u1abcd", "test")).toBe(false);
  expect(matchesChain("u1abcd", "regtest")).toBe(false);
});

it("ignores unsolicited results and spoofed names, and never labels cache or clearnet as Nym", async () => {
  (ipcRenderer.invoke as jest.Mock).mockResolvedValueOnce({
    ok: true,
    results: {
      u1a: { names: [{ name: "alice" }, { name: "аlice" }], route: "cache", rttMs: 0 },
      u1b: { names: [{ name: "bob" }], route: "clearnet", rttMs: 200 },
      u1c: { names: [{ name: "carol" }], route: "nym", rttMs: 200 },
    },
  });
  expect(await lookupNames(["u1a", "u1b"], "main")).toEqual(
    new Map([
      ["u1a", "alice.zcash · cache"],
      ["u1b", "bob.zcash · clearnet"],
    ]),
  );
});

it("parses only an exact first line and never normalizes an ambiguous name", () => {
  expect(parseSybyrReplyTo("sybyr:alice1\r\nhello")).toBe("alice1");
  expect(parseSybyrReplyTo("sybyr:a")).toBe("a");
  expect(parseSybyrReplyTo("sybyr:" + "a".repeat(63) + "\ntext")).toBe("a".repeat(63));
  for (const memo of [
    "sybyr:",
    "sybyr:" + "a".repeat(64),
    "x\nsybyr:alice",
    "sybyr:Alice",
    "sybyr:аlice",
    " sybyr:alice",
    "sybyr:alice-1",
    "sybyr:alice.zcash",
    "sybyr:alice ",
    "sybyr:b\u2028other",
  ]) {
    expect(parseSybyrReplyTo(memo)).toBeNull();
  }
});

it("never passes a name to an older resolver without Nym support", async () => {
  const invoke = (ipcRenderer.invoke as jest.Mock).mockReset().mockRejectedValueOnce(new Error("unsupported"));
  await expect(resolvePrivateName("alice", "main")).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("zns:getResolverConfig", "main");
});

it.each([{ route: "clearnet" }, { address: "utest1wrong" }, { proofVerified: false }, { ok: false }])(
  "rejects unexpected destinations and routes: %j",
  async (override) => {
    (ipcRenderer.invoke as jest.Mock)
      .mockResolvedValueOnce({ chain: "main" })
      .mockResolvedValueOnce({ ok: true, route: "nym", address: "u1dest", ...override });
    await expect(resolvePrivateName("alice", "main")).rejects.toThrow();
  },
);

describe("lookupVerifiedAddressName", () => {
  it("verifies reverse + forward match over Nym, rejects clearnet/mismatch/bad-proof, and classifies mixnet outages", async () => {
    const invoke = ipcRenderer.invoke as jest.Mock;
    const ua = "u1zechariah0000000000000000000000000000000000";

    // Happy path (accepts uppercase Bech32m input by canonicalizing).
    invoke
      .mockReset()
      .mockResolvedValueOnce({
        ok: true,
        results: { [ua]: { names: [{ name: "аlice" }, { name: "zechariah" }], route: "nym", rttMs: 2200 } },
      })
      .mockResolvedValueOnce({ ok: true, address: ua, route: "nym", rttMs: 2100, proofVerified: true });
    expect(await lookupVerifiedAddressName(ua.toUpperCase(), "main")).toEqual({
      ok: true,
      alias: "zechariah.zcash",
      route: "nym",
    });

    // Rejects clearnet reverse response (fail-closed Nym).
    invoke.mockReset().mockResolvedValueOnce({
      ok: true,
      results: { [ua]: { names: [{ name: "zechariah" }], route: "clearnet", rttMs: 120 } },
    });
    expect(await lookupVerifiedAddressName(ua, "main")).toEqual({ ok: false, reason: "network" });

    // Rejects reverse-index poisoning where forward resolution points to a different address.
    invoke
      .mockReset()
      .mockResolvedValueOnce({
        ok: true,
        results: { [ua]: { names: [{ name: "victim" }], route: "nym", rttMs: 1000 } },
      })
      .mockResolvedValueOnce({ ok: true, address: "u1different0000000000000000000000000000000000", route: "nym", rttMs: 1000 });
    expect(await lookupVerifiedAddressName(ua, "main")).toEqual({ ok: false, reason: "network" });

    // Rejects failed Merkle proof on forward check.
    invoke
      .mockReset()
      .mockResolvedValueOnce({
        ok: true,
        results: { [ua]: { names: [{ name: "zechariah" }], route: "nym", rttMs: 1000 } },
      })
      .mockResolvedValueOnce({ ok: true, address: ua, route: "nym", rttMs: 1000, proofVerified: false });
    expect(await lookupVerifiedAddressName(ua, "main")).toEqual({ ok: false, reason: "network" });

    // Propagates mixnet-unavailable cleanly and returns not-found on empty list or wrong chain.
    invoke.mockReset().mockResolvedValueOnce({ ok: false, reason: "mixnet-unavailable" });
    expect(await lookupVerifiedAddressName(ua, "main")).toEqual({ ok: false, reason: "mixnet-unavailable" });
    expect(await lookupVerifiedAddressName(ua, "test")).toEqual({ ok: false, reason: "not-found" });
  });

  it("masks sybyr Reply-To and ZNS:claim memos under Discreet Mode and notifies reverse-cache clear listeners", () => {
    const mask = () => "••••";
    const passthrough = (s: string) => s;
    expect(displaySybyrMemo("sybyr:alice\nhello\nsybyr:bob", mask)).toBe("••••\nhello\n••••");
    expect(displaySybyrMemo("sybyr:alice\nhello", passthrough)).toBe("sybyr:alice\nhello");
    expect(displaySybyrMemo("ZNS:claim:1y:alice:utest1abc", mask)).toBe("••••");
    expect(displaySybyrMemo("plain memo", mask)).toBe("plain memo");

    const ruT = (key: string) =>
      ({ "sybyr.route-nym": "через Nym", "sybyr.route-cache": "кэш", "sybyr.route-clearnet": "без Nym" })[key] ?? key;
    expect(localizeRouteLabel("cache.zcash · cache", ruT)).toBe("cache.zcash · кэш");
    expect(localizeRouteLabel("clearnet.zcash · clearnet", ruT)).toBe("clearnet.zcash · без Nym");
    expect(isClearnetRoute("clearnet.zcash · via Nym · 2.1s")).toBe(false);
    expect(isClearnetRoute("clearnet.zcash · clearnet")).toBe(true);

    const spy = jest.fn();
    const unsub = onZnsReverseCacheClear(spy);
    clearZnsReverseCache();
    expect(spy).toHaveBeenCalledTimes(1);
    unsub();
    clearZnsReverseCache();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
