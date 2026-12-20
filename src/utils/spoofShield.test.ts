import {
  AddressBookEntryClass,
  ServerChainNameEnum,
  ValueTransferClass,
  ValueTransferKindEnum,
  ValueTransferStatusEnum,
} from "../components/appstate";
import { detectAddressPoisoning, detectNameTyposquat, summarizePriorPayments } from "./spoofShield";

const MAIN = ServerChainNameEnum.mainChainName;
const TEST = ServerChainNameEnum.testChainName;

const sent = (address: string, txid: string, time: number, status = ValueTransferStatusEnum.confirmed) =>
  new ValueTransferClass(ValueTransferKindEnum.sent, 1, 100, status, txid, time, 0.5, address);

describe("Sybyr Spoof Shield Layer 3 (local prior-payment memory & address poisoning)", () => {
  const aliceUa = "u1abcde1111111111111111111111111111111111111111vwxyz";
  const poisonedAliceUa = "u1abcde9999999999999999999999999999999999999999vwxyz";
  const differentAliceUa = "u1zzzzz9999999999999999999999999999999999999999qqqqq";
  const testUaA = "utest1abcde111111111111111111111111111111111111vwxyz";
  const testUaPoison = "utest1abcde888888888888888888888888888888888888vwxyz";
  const testUaNormal = "utest1fffff222222222222222222222222222222222222ggggg";

  it("counts distinct non-failed outgoing payments and returns the latest timestamp", () => {
    const transfers = [
      sent(aliceUa, "tx-1", 1_700_000_000),
      sent(aliceUa, "tx-1", 1_700_000_000),
      sent(aliceUa, "tx-2", 1_700_100_000, ValueTransferStatusEnum.mempool),
      sent(aliceUa, "tx-failed", 1_700_200_000, ValueTransferStatusEnum.failed),
      new ValueTransferClass(
        ValueTransferKindEnum.received,
        1,
        100,
        ValueTransferStatusEnum.confirmed,
        "tx-in",
        1_700_300_000,
        1,
        aliceUa,
      ),
    ];
    expect(summarizePriorPayments(aliceUa, transfers)).toEqual({ count: 2, lastTime: 1_700_100_000 });
    expect(summarizePriorPayments(differentAliceUa, transfers)).toEqual({ count: 0, lastTime: 0 });
  });

  it("flags a mainnet lookalike matching a saved contact's first 5 and last 5 payload chars", () => {
    const contact = new AddressBookEntryClass("Alice", aliceUa, MAIN, "ZEC", "alice.zcash");
    expect(detectAddressPoisoning(poisonedAliceUa, [contact], [], MAIN)).toEqual({
      address: aliceUa,
      label: "Alice",
      source: "contact",
    });
    expect(detectAddressPoisoning(aliceUa, [contact], [], MAIN)).toBeNull();
    expect(detectAddressPoisoning(differentAliceUa, [contact], [], MAIN)).toBeNull();
  });

  it("flags a lookalike matching a previously paid history address when not in contacts", () => {
    const transfers = [sent(aliceUa, "tx-1", 1_700_000_000)];
    expect(detectAddressPoisoning(poisonedAliceUa, [], transfers, MAIN)).toEqual({
      address: aliceUa,
      source: "history",
    });
  });

  it("strips the utest1 HRP so random testnet UAs never false-positive, while catching real testnet lookalikes", () => {
    const contact = new AddressBookEntryClass("Almaty", testUaA, TEST, "ZEC");
    expect(detectAddressPoisoning(testUaNormal, [contact], [], TEST)).toBeNull();
    expect(detectAddressPoisoning(testUaPoison, [contact], [], TEST)).toEqual({
      address: testUaA,
      label: "Almaty",
      source: "contact",
    });
  });

  it("ignores failed sends, wrong-chain contacts, and short mock addresses", () => {
    const wrongChain = new AddressBookEntryClass("Alice", aliceUa, TEST, "ZEC");
    const failedHistory = [sent(aliceUa, "tx-fail", 1_700_000_000, ValueTransferStatusEnum.failed)];
    expect(detectAddressPoisoning(poisonedAliceUa, [wrongChain], failedHistory, MAIN)).toBeNull();
    expect(detectAddressPoisoning("u1short", [new AddressBookEntryClass("S", "u1shor2", MAIN, "ZEC")], [], MAIN)).toBeNull();
  });

  it("catches uppercase Bech32m lookalikes while treating exact uppercase Bech32m contacts as trusted", () => {
    const contact = new AddressBookEntryClass("Alice", aliceUa, MAIN, "ZEC", "alice.zcash");
    expect(detectAddressPoisoning(poisonedAliceUa.toUpperCase(), [contact], [], MAIN)).toEqual({
      address: aliceUa,
      label: "Alice",
      source: "contact",
    });
    expect(detectAddressPoisoning(aliceUa.toUpperCase(), [contact], [], MAIN)).toBeNull();
    expect(summarizePriorPayments(aliceUa.toUpperCase(), [sent(aliceUa, "tx-upper", 1_700_000_000)])).toEqual({
      count: 1,
      lastTime: 1_700_000_000,
    });
  });

  it("catches Testnet P2SH (t2...) address-poisoning lookalikes", () => {
    const legitT2 = "t2HifwjUj9uyxr9bKNRRWxvuQonWpUBGDKL";
    const poisonedT2 = "t2HifwjZZZZZZZZZZZZZZZZZZZZZZUBGDKL";
    const contact = new AddressBookEntryClass("Vault", legitT2, TEST, "ZEC");
    expect(detectAddressPoisoning(poisonedT2, [contact], [], TEST)).toEqual({
      address: legitT2,
      label: "Vault",
      source: "contact",
    });
  });

  it("detects 1-edit ZNS typosquatting (substitution, deletion, insertion, transposition) locally without false positives", () => {
    const saved = new AddressBookEntryClass("Almaty Meetup", aliceUa, MAIN, "ZEC", "almatymeetup.zcash");
    const shortContact = new AddressBookEntryClass("Bob", testUaA, MAIN, "ZEC", "bob.zcash");
    const otherAddr = "u1different00000000000000000000000000000000000000";

    // Substitution, deletion, insertion, adjacent swap -> all caught
    expect(detectNameTyposquat("almatymeetvp.zcash", otherAddr, [saved], MAIN)).toEqual({
      typedAlias: "almatymeetvp.zcash",
      knownAlias: "almatymeetup.zcash",
      label: "Almaty Meetup",
    });
    expect(detectNameTyposquat("almatymeetp.zcash", otherAddr, [saved], MAIN)?.knownAlias).toBe("almatymeetup.zcash");
    expect(detectNameTyposquat("almatymeetupp.zcash", otherAddr, [saved], MAIN)?.knownAlias).toBe("almatymeetup.zcash");
    expect(detectNameTyposquat("almatymeeutp.zcash", otherAddr, [saved], MAIN)?.knownAlias).toBe("almatymeetup.zcash");

    // Exact match, same destination address, short names (<4 chars), or 2+ edits -> no false alarm
    expect(detectNameTyposquat("almatymeetup.zcash", otherAddr, [saved], MAIN)).toBeNull();
    expect(detectNameTyposquat("almatymeetvp.zcash", aliceUa, [saved], MAIN)).toBeNull();
    expect(detectNameTyposquat("rob.zcash", otherAddr, [shortContact], MAIN)).toBeNull();
    expect(detectNameTyposquat("almatyxxxxxx.zcash", otherAddr, [saved], MAIN)).toBeNull();
  });

  it("matches legacy address-stored and label-embedded ZNS contacts while ignoring non-ZEC swap contacts", () => {
    const legacy = new AddressBookEntryClass("Zechariah", "zechariah.zcash", MAIN, "ZEC");
    const embedded = new AddressBookEntryClass("Pepe (pepewallet.zec)", aliceUa, MAIN, "ZEC");
    const ethSwap = new AddressBookEntryClass("maria.zec", "0x1234567890abcdef1234567890abcdef12345678", MAIN, "ETH");
    const otherAddr = "u1different00000000000000000000000000000000000000";

    expect(detectNameTyposquat("zecharia.zcash", otherAddr, [legacy], MAIN)?.knownAlias).toBe("zechariah.zcash");
    expect(detectNameTyposquat("pepewalet.zcash", otherAddr, [embedded], MAIN)?.knownAlias).toBe("pepewallet.zcash");
    expect(detectNameTyposquat("mar1a.zcash", otherAddr, [ethSwap], MAIN)).toBeNull();
  });
});
