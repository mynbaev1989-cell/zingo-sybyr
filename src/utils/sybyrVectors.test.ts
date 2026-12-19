import vectors from "../../vectors/sybyr-vectors.json";
import { detectSpoofRisk, isZnsAlias } from "./zns";
import { extractExternalSentUAs, parseSybyrReplyTo } from "./znsReverse";

jest.mock("../electronBridge");

describe("deterministic vectors conformance (vectors/sybyr-vectors.json)", () => {
  it("matches every spoof_shield homoglyph and alias vector against production zns.ts", () => {
    for (const c of vectors.spoof_shield.cases) {
      if (typeof c.expected_homoglyph === "boolean") {
        expect(detectSpoofRisk(c.input)).toBe(c.expected_homoglyph);
        if (c.expected_homoglyph) {
          expect(isZnsAlias(c.input)).toBe(false);
        } else {
          expect(isZnsAlias(c.input)).toBe(true);
        }
      }
    }
  });

  it("matches every reply_to_memo vector against production parseSybyrReplyTo", () => {
    for (const c of vectors.reply_to_memo.cases) {
      expect(parseSybyrReplyTo(c.memo)).toBe(c.expected_handle);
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
