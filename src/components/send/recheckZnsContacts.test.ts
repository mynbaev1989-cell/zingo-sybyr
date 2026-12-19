import { recheckZnsContacts } from "./recheckZnsContacts";
import { AddressBookEntryClass, ServerChainNameEnum, ToAddrClass, ZEC_SWAP_CHAIN } from "../appstate";

jest.mock("../../electronBridge");

const MAIN = ServerChainNameEnum.mainChainName;

const row = (to: string, znsAlias = ""): ToAddrClass => {
  const toaddr = new ToAddrClass();
  toaddr.to = to;
  toaddr.znsAlias = znsAlias;
  return toaddr;
};

const pepe = new AddressBookEntryClass("Pepe", "u1old", MAIN, ZEC_SWAP_CHAIN, "pepe.zec");
const bob = new AddressBookEntryClass("Bob", "u1bob", MAIN, ZEC_SWAP_CHAIN);

describe("recheckZnsContacts", () => {
  it("moves a payment to where the name points now, and says it changed", async () => {
    const toaddr = row("u1old");
    const resolve = jest.fn(async () => ({ ok: true as const, address: "u1new" }));

    const result = await recheckZnsContacts([toaddr], [pepe], MAIN, resolve);

    expect(resolve).toHaveBeenCalledWith("pepe.zec", MAIN);
    expect(result.checks[toaddr.id]).toEqual({ kind: "changed", alias: "pepe.zec", previous: "u1old" });
    expect(result.moved).toEqual([{ id: toaddr.id, alias: "pepe.zec", address: "u1new" }]);
    expect(result.gone).toEqual([]);
  });

  it("says nothing when the name still points to the saved address", async () => {
    const toaddr = row("u1old");
    const result = await recheckZnsContacts([toaddr], [pepe], MAIN, async () => ({ ok: true, address: "u1old" }));
    expect(result).toEqual({ checks: {}, moved: [], gone: [] });
  });

  it("finds the contact by its name once an earlier check moved the payment", async () => {
    const toaddr = row("u1new", "pepe.zec");
    const result = await recheckZnsContacts([toaddr], [pepe], MAIN, async () => ({ ok: true, address: "u1new" }));
    expect(result.checks[toaddr.id]).toEqual({ kind: "changed", alias: "pepe.zec", previous: "u1old" });
    expect(result.moved).toEqual([]);
  });

  it("stops the payment when nobody holds the name any more", async () => {
    const result = await recheckZnsContacts([row("u1old")], [pepe], MAIN, async () => ({
      ok: false,
      reason: "not-found",
    }));
    expect(result.gone).toEqual(["pepe.zec"]);
  });

  it("pays the saved address, and says so, when the resolver does not answer", async () => {
    const toaddr = row("u1old");
    const slow = () => new Promise<never>(() => undefined);
    const result = await recheckZnsContacts([toaddr], [pepe], MAIN, slow, 10);
    expect(result.checks[toaddr.id]).toEqual({ kind: "unchecked", alias: "pepe.zec" });
    expect(result.moved).toEqual([]);
  });

  it("asks nothing for recipients that are not contacts saved from a name", async () => {
    const resolve = jest.fn();
    await recheckZnsContacts(
      [row("u1bob"), row("u1stranger")],
      [bob, pepe],
      ServerChainNameEnum.testChainName,
      resolve,
    );
    await recheckZnsContacts([row("u1bob"), row("u1stranger")], [bob, pepe], MAIN, resolve);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("asks each name once however many recipients pay it", async () => {
    const resolve = jest.fn(async () => ({ ok: true as const, address: "u1old" }));
    await recheckZnsContacts([row("u1old"), row("u1old")], [pepe], MAIN, resolve);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("treats clearnet or wrong-chain recheck responses as unchecked instead of moving the recipient", async () => {
    const toaddr = row("u1old");
    const clearnet = await recheckZnsContacts([toaddr], [pepe], MAIN, async () => ({
      ok: true,
      address: "u1new",
      route: "clearnet",
    }));
    expect(clearnet.moved).toEqual([]);
    expect(clearnet.checks[toaddr.id]).toEqual({ kind: "unchecked", alias: "pepe.zec" });

    const wrongChain = await recheckZnsContacts([toaddr], [pepe], MAIN, async () => ({
      ok: true,
      address: "utest1wrong",
      route: "nym",
    }));
    expect(wrongChain.moved).toEqual([]);
    expect(wrongChain.checks[toaddr.id]).toEqual({ kind: "unchecked", alias: "pepe.zec" });
  });

  it("prioritizes the explicitly chosen recipient znsAlias when another saved contact shares the same address", async () => {
    const shared = "u1sharedaddress00000000000000000000000000000000000";
    const bobSaved = new AddressBookEntryClass("Bob", shared, MAIN, ZEC_SWAP_CHAIN, "bob.zcash");
    const alicePayment = row(shared, "alice.zcash");
    const resolve = jest.fn(async (alias: string) =>
      alias === "bob.zcash"
        ? { ok: true as const, address: "u1bobnew0000000000000000000000000000000000000000", route: "nym" as const }
        : { ok: true as const, address: shared, route: "nym" as const },
    );

    const result = await recheckZnsContacts([alicePayment], [bobSaved], MAIN, resolve);

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("alice.zcash", MAIN);
    expect(result).toEqual({ checks: {}, moved: [], gone: [] });
  });

  it("rechecks an unsaved recipient typed via znsAlias instead of skipping it", async () => {
    const carolPayment = row("u1carolold", "carol.zcash");
    const resolve = jest.fn(async () => ({
      ok: true as const,
      address: "u1carolnew",
      route: "nym" as const,
    }));

    const result = await recheckZnsContacts([carolPayment], [pepe], MAIN, resolve);

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("carol.zcash", MAIN);
    expect(result.checks[carolPayment.id]).toEqual({
      kind: "changed",
      alias: "carol.zcash",
      previous: "u1carolold",
    });
    expect(result.moved).toEqual([{ id: carolPayment.id, alias: "carol.zcash", address: "u1carolnew" }]);
    expect(result.gone).toEqual([]);
  });

  it("matches a saved ZNS contact when an uppercase Bech32m QR address is entered", async () => {
    const upperRow = row("U1OLD");
    const resolve = jest.fn(async () => ({ ok: true as const, address: "u1new", route: "nym" as const }));

    const result = await recheckZnsContacts([upperRow], [pepe], MAIN, resolve);

    expect(resolve).toHaveBeenCalledWith("pepe.zec", MAIN);
    expect(result.checks[upperRow.id]).toEqual({ kind: "changed", alias: "pepe.zec", previous: "u1old" });
    expect(result.moved).toEqual([{ id: upperRow.id, alias: "pepe.zec", address: "u1new" }]);
  });

  it("applies jitter between distinct ZNS aliases in multi-recipient batches and zero jitter for a single alias", async () => {
    const delays: number[] = [];
    const sleep = jest.fn(async (ms: number) => {
      delays.push(ms);
    });
    const jitterMs = jest.fn(() => 250);
    const seen: string[] = [];
    const resolve = jest.fn(async (alias: string) => {
      seen.push(alias);
      return { ok: true as const, address: `u1${alias.split(".")[0]}`, route: "nym" as const };
    });

    await recheckZnsContacts([row("u1pepe", "pepe.zec")], [], MAIN, resolve, 8000, { jitterMs, sleep });
    expect(sleep).not.toHaveBeenCalled();

    seen.length = 0;
    await recheckZnsContacts(
      [row("u1alice", "alice.zcash"), row("u1bob", "bob.zcash"), row("u1carol", "carol.zcash")],
      [],
      MAIN,
      resolve,
      8000,
      { jitterMs, sleep },
    );
    expect(seen.sort()).toEqual(["alice.zcash", "bob.zcash", "carol.zcash"]);
    expect(delays).toEqual([250, 250]);
  });

  it("launches jittered batch lookups concurrently instead of serializing timeouts, and cancels cleanly on abort", async () => {
    // 1. Concurrent launch: even while earlier lookups are still pending, later lookups start after jitter.
    const resolvers: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const slowResolve = jest.fn(
      (alias: string) =>
        new Promise<{ ok: true; address: string; route: "nym" }>((done) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          resolvers.push(() => {
            active -= 1;
            done({ ok: true, address: `u1${alias.split(".")[0]}`, route: "nym" });
          });
        }),
    );

    const run = recheckZnsContacts(
      [row("u1alice", "alice.zcash"), row("u1bob", "bob.zcash"), row("u1carol", "carol.zcash")],
      [],
      MAIN,
      slowResolve,
      5000,
      { jitterMs: () => 5, sleep: () => Promise.resolve() },
    );

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(maxActive).toBe(3);
    resolvers.forEach((finish) => finish());
    const batch = await run;
    expect(batch).toEqual({ checks: {}, moved: [], gone: [] });

    // 2. Abort cancellation: stops launching remaining jittered lookups after wallet switch/unmount.
    const controller = new AbortController();
    const called: string[] = [];
    const resolveWithAbort = jest.fn(async (alias: string) => {
      called.push(alias);
      return new Promise<never>(() => undefined);
    });
    const aborted = await recheckZnsContacts(
      [row("u1alice", "alice.zcash"), row("u1bob", "bob.zcash"), row("u1carol", "carol.zcash")],
      [],
      MAIN,
      resolveWithAbort,
      5000,
      {
        jitterMs: () => 50,
        sleep: async () => {
          controller.abort();
        },
        signal: controller.signal,
      },
    );
    expect(called).toHaveLength(1);
    expect(Object.keys(aborted.checks)).toHaveLength(3);
  });
});
