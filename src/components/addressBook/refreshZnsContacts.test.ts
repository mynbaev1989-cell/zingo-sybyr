import { AddressBookEntryClass, ServerChainNameEnum } from "../appstate";
import { refreshZnsContacts } from "./refreshZnsContacts";

jest.mock("../../electronBridge");

describe("refreshZnsContacts", () => {
  const chain = ServerChainNameEnum.mainChainName;
  const make = (label: string, alias: string, address = "u1old", swapChain = "ZEC", entryChain = chain) =>
    new AddressBookEntryClass(label, address, entryChain, swapChain, alias);

  it("refreshes only saved Zcash ZNS contacts and returns a diff without persisting", async () => {
    const alice = make("Alice", "alice.zcash");
    const bob = make("Bob", "bob.zec", "u1same");
    const otherNetwork = make("Test", "test.zcash", "u1test", "ZEC", ServerChainNameEnum.testChainName);
    const nonZec = make("Swap", "swap.zcash", "x", "BTC");
    const resolve = jest.fn(async (alias: string) =>
      alias === "alice.zcash"
        ? { ok: true as const, address: "u1new" }
        : { ok: true as const, address: "u1same" },
    );
    const delay = jest.fn(async (_ms: number) => undefined);
    const result = await refreshZnsContacts([alice, bob, otherNetwork, nonZec], chain, {
      resolve: resolve as any,
      wait: delay,
      random: () => 0,
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenCalledWith(expect.any(String), chain, { fresh: true });
    expect(delay.mock.calls.map(([ms]) => ms)).toEqual([150, 150]);
    expect(result.updates).toEqual([{ entry: alice, previousAddress: "u1old", address: "u1new" }]);
    expect(result.unchanged).toBe(1);
    expect(alice.address).toBe("u1old");
  });

  it("rejects cross-chain or clearnet addresses during refresh instead of proposing updates", async () => {
    const entries = [make("A", "alice.zcash"), make("B", "bob.zcash")];
    const result = await refreshZnsContacts(entries, chain, {
      resolve: async (alias) =>
        alias === "alice.zcash"
          ? { ok: true, address: "utest1wrongchain", route: "nym" }
          : { ok: true, address: "u1clearnet", route: "clearnet" },
      wait: async () => undefined,
      random: () => 0,
    });
    expect(result.updates).toEqual([]);
    expect(result.failed).toBe(2);
  });

  it("shuffles entries and uses 150–450 ms jitter", async () => {
    const entries = [make("a", "a.zcash"), make("b", "b.zcash"), make("c", "c.zcash")];
    const seen: string[] = [];
    const delays: number[] = [];
    await refreshZnsContacts(entries, chain, {
      resolve: async (alias) => {
        seen.push(alias);
        return { ok: false, reason: "not-found" };
      },
      wait: async (ms) => {
        delays.push(ms);
      },
      random: (() => {
        const values = [0, 0, 0, 0.999, 0.5];
        return () => values.shift() ?? 0.5;
      })(),
    });
    expect(seen).not.toEqual(["a.zcash", "b.zcash", "c.zcash"]);
    expect(delays).toHaveLength(3);
    delays.forEach((delay) => expect(delay).toBeGreaterThanOrEqual(150));
    delays.forEach((delay) => expect(delay).toBeLessThanOrEqual(450));
  });

  it("counts missing names and failed lookups without proposing updates", async () => {
    const result = await refreshZnsContacts([make("missing", "missing.zcash"), make("broken", "broken.zcash")], chain, {
      resolve: async (alias) =>
        alias === "missing.zcash" ? { ok: false, reason: "not-found" } : { ok: false, reason: "network" },
      wait: async () => undefined,
      random: () => 0,
    });
    expect(result).toEqual({ updates: [], unchanged: 0, notFound: 1, failed: 1 });
  });
  it("stops before the next lookup once cancelled", async () => {
    let stop = false;
    const resolve = jest.fn(async () => {
      stop = true;
      return { ok: false as const, reason: "not-found" as const };
    });
    const result = await refreshZnsContacts([make("a", "a.zcash"), make("b", "b.zcash"), make("c", "c.zcash")], chain, {
      resolve: resolve as any,
      wait: async () => undefined,
      random: () => 0,
      cancelled: () => stop,
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(result.notFound).toBe(1);
  });

  it("short-circuits immediately on mixnet-unavailable instead of stalling across every contact", async () => {
    const resolve = jest.fn(async () => ({ ok: false as const, reason: "mixnet-unavailable" as const }));
    const result = await refreshZnsContacts([make("a", "a.zcash"), make("b", "b.zcash"), make("c", "c.zcash")], chain, {
      resolve: resolve as any,
      wait: async () => undefined,
      random: () => 0,
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ updates: [], unchanged: 0, notFound: 0, failed: 3, mixnetUnavailable: true });
  });

  it("bounds hung lookups with timeoutMs and cancels cleanly via AbortSignal", async () => {
    const slow = jest.fn(() => new Promise<never>(() => undefined));
    const timedOut = await refreshZnsContacts([make("a", "a.zcash")], chain, {
      resolve: slow as any,
      wait: async () => undefined,
      random: () => 0,
      timeoutMs: 15,
    });
    expect(timedOut).toEqual({ updates: [], unchanged: 0, notFound: 0, failed: 1 });

    const controller = new AbortController();
    const aborted = await refreshZnsContacts([make("a", "a.zcash"), make("b", "b.zcash")], chain, {
      resolve: jest.fn(() => {
        controller.abort();
        return new Promise<never>(() => undefined);
      }) as any,
      wait: async () => undefined,
      random: () => 0,
      signal: controller.signal,
      timeoutMs: 5000,
    });
    expect(aborted).toEqual({ updates: [], unchanged: 0, notFound: 0, failed: 0 });
  });
});
