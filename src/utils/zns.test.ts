import {
  isSameZnsAlias,
  isZnsAlias,
  extractZnsName,
  labelWithZnsAlias,
  znsAliasInLabel,
  resolveZnsAlias,
  clearZnsRendererCache,
  _clearZnsCacheForTests,
  _clearZnsProfileCacheForTests,
  detectSpoofRisk,
  lookupZcashMeProfile,
} from "./zns";
import { ServerChainNameEnum } from "../components/appstate";

jest.mock("../electronBridge");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ipcRenderer } = require("../electronBridge");

describe("zns utility", () => {
  describe("isZnsAlias", () => {
    it.each([
      ["alice.zcash", true],
      [`${"a".repeat(63)}.zcash`, true],
      [`${"a".repeat(64)}.zcash`, false],
      ["bob123.zcash", true],
      ["Alice.zcash", true],
      // Edge hands out names in this form, against the same registry.
      ["alice.zec", true],
      ["bob123.zec", true],
      ["ALICE.ZEC", true],
      ["alice", false],
      ["alice.zcash.zcash", false],
      ["", false],
      ["u1qq...fff", false],
      ["alice space.zcash", false],
      ["alice@.zcash", false],
      // The list is closed on purpose: a suffix nobody issues is a mistyped
      // address, and resolving it would hand back someone else's.
      ["alice.zzzzzzzzzzz", false],
      ["alice.com", false],
      ["alice.zcash.zec", false],
    ])("isZnsAlias(%j) === %s", (input, expected) => {
      expect(isZnsAlias(input)).toBe(expected);
    });
  });

  describe("extractZnsName", () => {
    it("strips the suffix and lowercases", () => {
      expect(extractZnsName("Alice.zcash")).toBe("alice");
      expect(extractZnsName("BOB123.ZCASH")).toBe("bob123");
    });

    // Both suffixes name the same registration: the registry stores the bare
    // label and never sees either one.
    it("reaches the same name through either suffix", () => {
      expect(extractZnsName("alice.zec")).toBe("alice");
      expect(extractZnsName("Alice.ZEC")).toBe(extractZnsName("Alice.zcash"));
    });
    it("returns null for non-aliases", () => {
      expect(extractZnsName("alice")).toBeNull();
      expect(extractZnsName("")).toBeNull();
      expect(extractZnsName("u1qq...fff")).toBeNull();
    });
  });

  describe("labelWithZnsAlias", () => {
    it("puts the alias at the end of the label, in parentheses", () => {
      expect(labelWithZnsAlias("Pepe", "pepe.zec")).toBe("Pepe (pepe.zec)");
    });

    it("writes the alias in lower case, and trims both", () => {
      expect(labelWithZnsAlias(" Pepe ", " Pepe.ZEC ")).toBe("Pepe (pepe.zec)");
    });

    // The migration runs at every start until it succeeds.
    it("adds nothing when the label already ends with the alias", () => {
      expect(labelWithZnsAlias("Pepe (pepe.zec)", "pepe.zec")).toBe("Pepe (pepe.zec)");
    });
  });

  describe("znsAliasInLabel", () => {
    it("reads back the one alias a label ends with", () => {
      expect(znsAliasInLabel("Pepe (Pepe.ZEC)")).toBe("pepe.zec");
      expect(znsAliasInLabel(labelWithZnsAlias("Alice", "alice.zcash"))).toBe("alice.zcash");
    });

    it("reads nothing from two aliases, one in the middle, or none", () => {
      expect(znsAliasInLabel("Pepe (a.zec) (b.zec)")).toBeNull();
      expect(znsAliasInLabel("Pepe (a.zec) old")).toBeNull();
      expect(znsAliasInLabel("Pepe (work)")).toBeNull();
    });
  });

  describe("isSameZnsAlias", () => {
    // One registration, two ways of writing it. Filing them as separate
    // contacts would show the user two entries resolving to one address.
    it("sees through the suffix", () => {
      expect(isSameZnsAlias("pepe.zcash", "pepe.zec")).toBe(true);
    });

    it("sees through the case", () => {
      expect(isSameZnsAlias("Pepe.ZCASH", "pepe.zcash")).toBe(true);
    });

    it("keeps different names apart", () => {
      expect(isSameZnsAlias("pepe.zcash", "juan.zec")).toBe(false);
    });

    // Two addresses are not "the same name" just because neither is one.
    it("is false when either side is not an alias", () => {
      expect(isSameZnsAlias("u1qq...fff", "u1qq...fff")).toBe(false);
      expect(isSameZnsAlias("pepe.zcash", "")).toBe(false);
      expect(isSameZnsAlias("", "")).toBe(false);
    });
  });


  describe("spoof risk and Zcash.me profile", () => {
    beforeEach(() => {
      _clearZnsProfileCacheForTests();
      ipcRenderer.invoke.mockReset();
    });

    it("flags Cyrillic homoglyphs and invisible characters", () => {
      expect(detectSpoofRisk("аlmatymeetup.zcash")).toBe(true);
      expect(detectSpoofRisk("alice\u200B.zcash")).toBe(true);
      expect(detectSpoofRisk("alice.zcash")).toBe(false);
      expect(isZnsAlias("\uFEFFalice.zcash")).toBe(false);
      expect(extractZnsName("\uFEFFalice.zcash")).toBeNull();
      expect(extractZnsName("\u212A.zcash")).toBeNull();
    });

    it("rejects spoofed aliases before sending an IPC request", async () => {
      const result = await lookupZcashMeProfile("аlmatymeetup.zcash", ServerChainNameEnum.mainChainName);
      expect(result).toEqual({ ok: false, reason: "invalid-name", route: "nym" });
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    });

    it("looks up a profile by bare name through zns:profile IPC", async () => {
      const profile = {
        username: "alice",
        displayName: "Alice",
        address: "u1alice",
        addressVerified: true,
        znsActive: true,
        isSuffixedClone: false,
        lastVerifiedAt: null,
        bio: null,
        location: null,
        avatarDataUri: null,
        links: [],
      };
      const answer = { ok: true, profile, addressMismatch: false, verdict: "verified-match", route: "nym", rttMs: 8 };
      ipcRenderer.invoke.mockResolvedValue(answer);
      expect(await lookupZcashMeProfile("Alice.zcash", ServerChainNameEnum.mainChainName, { znsAddress: "u1alice" }))
        .toEqual(answer);
      expect(await lookupZcashMeProfile("Alice.zcash", ServerChainNameEnum.mainChainName, { znsAddress: "u1alice" }))
        .toEqual({ ...answer, route: "cache", rttMs: 0 });
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:profile", "alice", ServerChainNameEnum.mainChainName, {
        znsAddress: "u1alice",
      });
    });
  });

  describe("resolveZnsAlias", () => {
    beforeEach(() => {
      _clearZnsCacheForTests();
      _clearZnsProfileCacheForTests();
      ipcRenderer.invoke.mockReset();
    });

    it("returns the address when ZNS resolves the name (IPC ok)", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, address: "u1qq...mainnet" });
      const result = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(result).toEqual({ ok: true, address: "u1qq...mainnet" });
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:resolve", "alice", ServerChainNameEnum.mainChainName);
    });

    it("passes the bare name to IPC (strips .zcash)", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, address: "u1qq...xxx" });
      await resolveZnsAlias("Bob123.ZCASH", ServerChainNameEnum.testChainName);
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:resolve", "bob123", ServerChainNameEnum.testChainName);
    });


    it("passes allowClearnet only when the caller explicitly opts in", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, address: "u1qq...route", route: "clearnet" });
      const result = await resolveZnsAlias("alice", ServerChainNameEnum.mainChainName, { allowClearnet: true });
      expect(ipcRenderer.invoke).toHaveBeenCalledWith("zns:resolve", "alice", ServerChainNameEnum.mainChainName, {
        allowClearnet: true,
      });
      expect(result).toEqual({ ok: true, address: "u1qq...route", route: "clearnet" });
    });

    it("does not reuse a clearnet-enabled cache entry without that opt-in", async () => {
      ipcRenderer.invoke
        .mockResolvedValueOnce({ ok: true, address: "u1clearnet", route: "clearnet" })
        .mockResolvedValueOnce({ ok: true, address: "u1nym", route: "nym" });
      await resolveZnsAlias("alice", ServerChainNameEnum.mainChainName, { allowClearnet: true });
      expect(await resolveZnsAlias("alice", ServerChainNameEnum.mainChainName)).toEqual({
        ok: true,
        address: "u1nym",
        route: "nym",
      });
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(2);
    });

    it("returns not-found when IPC reports not-found", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: false, reason: "not-found" });
      const result = await resolveZnsAlias("ghost.zcash", ServerChainNameEnum.mainChainName);
      expect(result).toEqual({ ok: false, reason: "not-found" });
    });

    it("returns invalid-name for disallowed characters without calling IPC", async () => {
      const result = await resolveZnsAlias("ALICE!.zcash", ServerChainNameEnum.mainChainName);
      expect(result).toEqual({ ok: false, reason: "invalid-name" });
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    });

    it("rejects leading BOM/invisible spoof characters before calling IPC and catches IPC rejections", async () => {
      expect(await resolveZnsAlias("\uFEFFalice.zcash", ServerChainNameEnum.mainChainName)).toEqual({
        ok: false,
        reason: "invalid-name",
      });
      expect(ipcRenderer.invoke).not.toHaveBeenCalled();

      ipcRenderer.invoke.mockRejectedValueOnce(new Error("ipc offline"));
      expect(await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName)).toEqual({
        ok: false,
        reason: "network",
      });
    });

    it("forwards unsupported-chain from main", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: false, reason: "unsupported-chain" });
      const result = await resolveZnsAlias("alice.zcash", "" as ServerChainNameEnum | "");
      expect(result).toEqual({ ok: false, reason: "unsupported-chain" });
    });

    it("asks again with fresh, past a cached answer", async () => {
      ipcRenderer.invoke
        .mockResolvedValueOnce({ ok: true, address: "u1old" })
        .mockResolvedValueOnce({ ok: true, address: "u1new" });
      await resolveZnsAlias("pepe.zec", ServerChainNameEnum.mainChainName);
      expect(await resolveZnsAlias("pepe.zec", ServerChainNameEnum.mainChainName)).toEqual({
        ok: true,
        address: "u1old",
        route: "cache",
      });
      expect(await resolveZnsAlias("pepe.zec", ServerChainNameEnum.mainChainName, { fresh: true })).toEqual({
        ok: true,
        address: "u1new",
      });
      expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("zns:resolve", "pepe", ServerChainNameEnum.mainChainName, {
        fresh: true,
      });
      expect(await resolveZnsAlias("pepe.zec", ServerChainNameEnum.mainChainName)).toEqual({
        ok: true,
        address: "u1new",
        route: "cache",
      });
    });

    it("rejects failed Merkle proofs without caching them", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, address: "u1bad", route: "nym", proofVerified: false });
      const first = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(first).toEqual({ ok: false, reason: "network", route: "nym" });
      await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(2);
    });

    it("never caches clearnet resolutions in renderer memory and clears caches on resolver reset", async () => {
      ipcRenderer.invoke
        .mockResolvedValueOnce({ ok: true, address: "u1clear", route: "clearnet" })
        .mockResolvedValueOnce({ ok: true, address: "u1clear2", route: "clearnet" });
      await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName, { allowClearnet: true });
      const second = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName, { allowClearnet: true });
      expect(second).toEqual({ ok: true, address: "u1clear2", route: "clearnet" });
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(2);

      ipcRenderer.invoke
        .mockResolvedValueOnce({ ok: true, address: "u1nym1", route: "nym" })
        .mockResolvedValueOnce({ ok: true, address: "u1nym2", route: "nym" });
      await resolveZnsAlias("bob.zcash", ServerChainNameEnum.mainChainName);
      clearZnsRendererCache();
      const afterClear = await resolveZnsAlias("bob.zcash", ServerChainNameEnum.mainChainName);
      expect(afterClear).toEqual({ ok: true, address: "u1nym2", route: "nym" });
    });

    it("drops an in-flight answer that returns after the resolver cache was cleared", async () => {
      let finish: (v: unknown) => void = () => {};
      ipcRenderer.invoke.mockReturnValueOnce(new Promise((r) => (finish = r)));
      const pending = resolveZnsAlias("carol.zcash", ServerChainNameEnum.mainChainName);
      clearZnsRendererCache();
      finish({ ok: true, address: "u1oldresolver", route: "nym" });
      expect(await pending).toEqual({ ok: true, address: "u1oldresolver", route: "nym" });
      ipcRenderer.invoke.mockResolvedValueOnce({ ok: true, address: "u1newresolver", route: "nym" });
      const next = await resolveZnsAlias("carol.zcash", ServerChainNameEnum.mainChainName);
      expect(next).toEqual({ ok: true, address: "u1newresolver", route: "nym" });
    });

    it("forwards network errors from main", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: false, reason: "network" });
      const result = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(result).toEqual({ ok: false, reason: "network" });
    });

    it("caches successful resolutions and does not call IPC twice", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: true, address: "u1qq...cached" });
      const a = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      const b = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(a).toEqual({ ok: true, address: "u1qq...cached" });
      expect(b).toEqual({ ok: true, address: "u1qq...cached", route: "cache" });
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    });

    it("caches not-found responses (negative caching)", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: false, reason: "not-found" });
      await resolveZnsAlias("ghost.zcash", ServerChainNameEnum.mainChainName);
      await resolveZnsAlias("ghost.zcash", ServerChainNameEnum.mainChainName);
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(1);
    });

    it("does NOT cache network errors (retries on next call)", async () => {
      ipcRenderer.invoke.mockResolvedValue({ ok: false, reason: "network" });
      await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(2);
    });

    it("separates cache by chain (mainnet vs testnet are different keys)", async () => {
      ipcRenderer.invoke
        .mockResolvedValueOnce({ ok: true, address: "u1qq...main" })
        .mockResolvedValueOnce({ ok: true, address: "utest1qq...test" });
      const main = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.mainChainName);
      const test = await resolveZnsAlias("alice.zcash", ServerChainNameEnum.testChainName);
      expect(main).toEqual({ ok: true, address: "u1qq...main" });
      expect(test).toEqual({ ok: true, address: "utest1qq...test" });
      expect(ipcRenderer.invoke).toHaveBeenCalledTimes(2);
    });
  });

  it("catches Variation Selectors Supplement and Mongolian invisible chars in looksLikeZnsLabel", () => {
    const { looksLikeZnsLabel } = require("./zns");
    expect(looksLikeZnsLabel("alice.z\u{E0100}cash")).toBe(true);
    expect(looksLikeZnsLabel("alice.z\u180Bec")).toBe(true);
    expect(looksLikeZnsLabel("ZNS claim · alice")).toBe(false);
  });

  it("catches narrow/hair Unicode spaces splitting a .zcash/.zec suffix before NFKC in looksLikeZnsLabel", () => {
    const { looksLikeZnsLabel } = require("./zns");
    expect(looksLikeZnsLabel("alice.z\u200Aec")).toBe(true);
    expect(looksLikeZnsLabel("alice.z\u2009cash")).toBe(true);
    expect(looksLikeZnsLabel("alice.\u202Fzec")).toBe(true);
    expect(looksLikeZnsLabel("alice.z\u2006cash")).toBe(true);
    expect(looksLikeZnsLabel("alice.z\u2004ec")).toBe(true);
    expect(looksLikeZnsLabel("alice.zc\u0301ash")).toBe(true);
    expect(looksLikeZnsLabel("alice\u00B7zcash")).toBe(true);
    expect(looksLikeZnsLabel("alice\u2219zcash")).toBe(true);
    expect(looksLikeZnsLabel("ZNS claim · alice")).toBe(false);
  });

  it("passes skipAvatar to zns:profile without overwriting cached full profiles", async () => {
    _clearZnsProfileCacheForTests();
    ipcRenderer.invoke.mockReset();
    ipcRenderer.invoke
      .mockResolvedValueOnce({
        ok: true,
        verdict: "verified-match",
        addressMismatch: false,
        route: "nym",
        profile: { username: "alice", avatarDataUri: "data:image/png;base64,AAA", links: [] },
      })
      .mockResolvedValueOnce({
        ok: true,
        verdict: "verified-match",
        addressMismatch: false,
        route: "nym",
        profile: { username: "alice", avatarDataUri: null, links: [] },
      });
    const full = await lookupZcashMeProfile("alice.zcash", ServerChainNameEnum.mainChainName, {
      znsAddress: "u1alice",
    });
    expect(full.ok && full.profile.avatarDataUri).toBe("data:image/png;base64,AAA");
    const fast = await lookupZcashMeProfile("alice.zcash", ServerChainNameEnum.mainChainName, {
      znsAddress: "u1alice",
      fresh: true,
      skipAvatar: true,
    });
    expect(fast.ok && fast.profile.avatarDataUri).toBeNull();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("zns:profile", "alice", ServerChainNameEnum.mainChainName, {
      znsAddress: "u1alice",
      skipAvatar: true,
    });
    const stillCached = await lookupZcashMeProfile("alice.zcash", ServerChainNameEnum.mainChainName, {
      znsAddress: "u1alice",
    });
    expect(stillCached.ok && stillCached.profile.avatarDataUri).toBe("data:image/png;base64,AAA");
  });
});
