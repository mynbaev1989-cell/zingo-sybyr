import getSendManyJSON, { recipientsToSendManyJSON } from "./getSendManyJSON";
import { SendPageStateClass, ToAddrClass } from "../../appstate";

// utils.ts (imported by getSendManyJSON) reads electronBridge at module load time
jest.mock("../../../electronBridge");

const makePageState = (overrides: Partial<ToAddrClass> = {}) =>
  ({
    toaddrs: [
      {
        to: "u1fakeaddress0000000000000000000000000000000000000000",
        amount: 1,
        memo: "",
        memoReplyTo: "",
        ...overrides,
      } as ToAddrClass,
    ],
  }) as SendPageStateClass;

const pageStateOf = (...rows: Partial<ToAddrClass>[]) =>
  ({
    toaddrs: rows.map((row: Partial<ToAddrClass>) => ({ to: "", amount: 0, memo: "", memoReplyTo: "", ...row })),
  }) as SendPageStateClass;

// ---------------------------------------------------------------------------
// Amount conversion
// ---------------------------------------------------------------------------
describe("amount conversion", () => {
  it("converts 1 ZEC to 100000000 zatoshi", () => {
    const [tx] = getSendManyJSON(makePageState({ amount: 1 }));
    expect(tx.amount).toBe(100_000_000);
  });

  it("converts 0.001 ZEC to 100000 zatoshi", () => {
    const [tx] = getSendManyJSON(makePageState({ amount: 0.001 }));
    expect(tx.amount).toBe(100_000);
  });

  it("converts 0.00000001 ZEC (1 zatoshi) correctly", () => {
    const [tx] = getSendManyJSON(makePageState({ amount: 0.00000001 }));
    expect(tx.amount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// No memo
// ---------------------------------------------------------------------------
describe("transaction without memo", () => {
  it("produces a single output with undefined memo", () => {
    const result = getSendManyJSON(makePageState({ memo: "", memoReplyTo: "" }));
    expect(result).toHaveLength(1);
    expect(result[0].memo).toBeUndefined();
  });

  it("carries the destination address through", () => {
    const to = "u1fakeaddress0000000000000000000000000000000000000000";
    const [tx] = getSendManyJSON(makePageState({ to }));
    expect(tx.address).toBe(to);
  });
});

// ---------------------------------------------------------------------------
// Short memo (≤ 512 bytes)
// ---------------------------------------------------------------------------
describe("transaction with short memo", () => {
  it("includes the memo as-is in a single output", () => {
    const result = getSendManyJSON(makePageState({ memo: "Hello Zcash!" }));
    expect(result).toHaveLength(1);
    expect(result[0].memo).toBe("Hello Zcash!");
  });

  it("concatenates memo and memoReplyTo", () => {
    const result = getSendManyJSON(makePageState({ memo: "Hi", memoReplyTo: " there" }));
    expect(result).toHaveLength(1);
    expect(result[0].memo).toBe("Hi there");
  });


  it("prepends a ZNS Reply-To tag on its own line before a memo", () => {
    const [tx] = recipientsToSendManyJSON(
      [{ to: "u1", amount: 1, memo: "hello", memoReplyTo: "" } as ToAddrClass],
      "sybyr:alice",
    );
    expect(tx.memo).toBe("sybyr:alice\nhello");
  });

  it("uses only the tag when the recipient has no memo", () => {
    const [tx] = getSendManyJSON(makePageState(), "sybyr:alice");
    expect(tx.memo).toBe("sybyr:alice");
  });

  it("never prepends a Reply-To tag onto protocol ZNS: memos", () => {
    const claimMemo = "ZNS:claim:1y:zingosybyr:utest1mine";
    const [tx] = getSendManyJSON(makePageState({ memo: claimMemo }), "sybyr:alice");
    expect(tx.memo).toBe(claimMemo);
  });

  it("never attaches Reply-To memos to transparent or TEX recipients in single or mixed batches", () => {
    const result = recipientsToSendManyJSON(
      [
        { to: "t1Transparent00000000000000000000000", amount: 1, memo: "", memoReplyTo: "" } as ToAddrClass,
        { to: "tex1transparentonly00000000000000000", amount: 1, memo: "", memoReplyTo: "" } as ToAddrClass,
        { to: "u1shielded0000000000000000000000000", amount: 1, memo: "hi", memoReplyTo: "" } as ToAddrClass,
      ],
      "sybyr:alice",
    );
    expect(result[0].memo).toBeUndefined();
    expect(result[1].memo).toBeUndefined();
    expect(result[2].memo).toBe("sybyr:alice\nhi");
  });

  it("drops stale memos on transparent or TEX recipients so zingolib never rejects the send", () => {
    const result = recipientsToSendManyJSON([
      { to: "t1Transparent00000000000000000000000", amount: 1, memo: "stale", memoReplyTo: "" } as ToAddrClass,
      { to: "tex1transparentonly00000000000000000", amount: 1, memo: "stale2", memoReplyTo: "" } as ToAddrClass,
    ]);
    expect(result[0].memo).toBeUndefined();
    expect(result[1].memo).toBeUndefined();
  });

  it("handles memo at exactly 512 bytes without splitting", () => {
    const memo = "a".repeat(512);
    const result = getSendManyJSON(makePageState({ memo }));
    expect(result).toHaveLength(1);
    expect(result[0].memo).toBe(memo);
  });

  it("splits non-ASCII Cyrillic memos that exceed 512 UTF-8 bytes even when UTF-16 length is <= 512", () => {
    const memo = "С".repeat(257); // 257 UTF-16 chars, 514 UTF-8 bytes
    const result = getSendManyJSON(makePageState({ memo }));
    expect(result.length).toBeGreaterThan(1);
    for (const tx of result) {
      expect(new TextEncoder().encode(tx.memo || "").length).toBeLessThanOrEqual(512);
    }
  });

  it("omits Reply-To tag rather than splitting when tagging would push a Cyrillic memo over 512 UTF-8 bytes", () => {
    const memo = "С".repeat(251); // 502 UTF-8 bytes; + "sybyr:alice\n" (12 bytes) = 514 bytes
    const [tx] = recipientsToSendManyJSON(
      [{ to: "u1shielded", amount: 1, memo, memoReplyTo: "" } as ToAddrClass],
      "sybyr:alice",
    );
    expect(tx.memo).toBe(memo);
  });
});

// ---------------------------------------------------------------------------
// Long memo (> 512 bytes) — split into multiple outputs
// ---------------------------------------------------------------------------
describe("transaction with long memo", () => {
  const longMemo = "x".repeat(600);

  it("produces more than one output", () => {
    const result = getSendManyJSON(makePageState({ memo: longMemo }));
    expect(result.length).toBeGreaterThan(1);
  });

  it("first output carries the full ZEC amount", () => {
    const result = getSendManyJSON(makePageState({ memo: longMemo }));
    expect(result[0].amount).toBe(100_000_000);
  });

  it("subsequent outputs have amount 0", () => {
    const result = getSendManyJSON(makePageState({ memo: longMemo }));
    for (let i = 1; i < result.length; i++) {
      expect(result[i].amount).toBe(0);
    }
  });

  it("all outputs share the same destination address", () => {
    const to = "u1fakeaddress0000000000000000000000000000000000000000";
    const result = getSendManyJSON(makePageState({ memo: longMemo, to }));
    for (const tx of result) {
      expect(tx.address).toBe(to);
    }
  });

  it("memo parts are prefixed with (x/y) sequence markers", () => {
    const result = getSendManyJSON(makePageState({ memo: longMemo }));
    const total = result.length;
    result.forEach((tx, i) => {
      expect(tx.memo).toMatch(new RegExp(`^\\(${i + 1}/${total}\\)`));
    });
  });

  it("reassembling stripped parts reconstructs the original memo", () => {
    const result = getSendManyJSON(makePageState({ memo: longMemo }));
    const reassembled = result.map((tx) => tx.memo!.replace(/^\(\d+\/\d+\)/, "")).join("");
    expect(reassembled).toBe(longMemo);
  });
});

// ---------------------------------------------------------------------------
// Several recipients — one transaction, their outputs in order
// ---------------------------------------------------------------------------
describe("several recipients", () => {
  it("produces one output per recipient, in the order they were written", () => {
    const result = getSendManyJSON(pageStateOf({ to: "u1one", amount: 1 }, { to: "u1two", amount: 0.5, memo: "hi" }));
    expect(result).toEqual([
      { address: "u1one", amount: 100_000_000, memo: undefined },
      { address: "u1two", amount: 50_000_000, memo: "hi" },
    ]);
  });

  it("splits only the recipient whose memo is too long for one note", () => {
    const result = getSendManyJSON(
      pageStateOf({ to: "u1long", amount: 1, memo: "x".repeat(600) }, { to: "u1short", amount: 2 }),
    );
    expect(result.filter((tx) => tx.address === "u1long").length).toBeGreaterThan(1);
    expect(result.filter((tx) => tx.address === "u1short")).toEqual([
      { address: "u1short", amount: 200_000_000, memo: undefined },
    ]);
    expect(result[result.length - 1].address).toBe("u1short");
  });

  it("gives the same outputs from the rows alone as from the page state", () => {
    const state = pageStateOf({ to: "u1one", amount: 1 }, { to: "u1two", amount: 2 });
    expect(recipientsToSendManyJSON(state.toaddrs)).toEqual(getSendManyJSON(state));
  });
});
