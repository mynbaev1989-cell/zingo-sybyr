import vectors from "../../vectors/sybyr-vectors.json";
import { detectSpoofRisk, isZnsAlias } from "./zns";
import { extractExternalSentUAs, parseSybyrReplyTo, stripSybyrReplyTo } from "./znsReverse";

jest.mock("../electronBridge");

describe("deterministic vectors conformance (vectors/sybyr-vectors.json)", () => {
  it("matches every spoof_shield homoglyph and alias vector against production zns.ts", () => {
    const homoglyphCases = vectors.spoof_shield.cases.filter(
      (c): c is (typeof vectors.spoof_shield.cases)[number] & { input: string; expected_homoglyph: boolean } =>
        typeof c.input === "string" && typeof c.expected_homoglyph === "boolean",
    );
    expect(homoglyphCases.length).toBeGreaterThan(0);
    for (const c of homoglyphCases) {
      expect(detectSpoofRisk(c.input)).toBe(c.expected_homoglyph);
      expect(isZnsAlias(c.input)).toBe(!c.expected_homoglyph);
    }
  });

  it("matches every reply_to_memo handle and stripped body vector against production znsReverse.ts", () => {
    for (const c of vectors.reply_to_memo.cases) {
      expect(parseSybyrReplyTo(c.memo)).toBe(c.expected_handle);
      expect(stripSybyrReplyTo(c.memo)).toBe(c.expected_body);
    }
  });

  it("matches reverse_lookup_filter against production extractExternalSentUAs", () => {
    const eligible = extractExternalSentUAs(
      vectors.reverse_lookup_filter.transfers,
      vectors.reverse_lookup_filter.own_addresses,
    );
    expect(eligible).toEqual(vectors.reverse_lookup_filter.expected_eligible_uas);
  });
});
