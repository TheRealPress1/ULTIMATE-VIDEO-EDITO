import { describe, expect, it } from "vitest";
import { FRAME_RATE_OPTIONS, formatFrameRate } from "./export-templates";

describe("the export frame rates", () => {
  it("offer the exact NTSC rates, 23.976 among them", () => {
    expect(FRAME_RATE_OPTIONS).toEqual([24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60]);
    expect(FRAME_RATE_OPTIONS.map(formatFrameRate)).toEqual(["23.976", "24", "25", "29.97", "30", "48", "50", "59.94", "60"]);
  });

  it("read back from package.json as the option that was written", () => {
    // The panel's select finds the stored value among its options by equality.
    for (const rate of FRAME_RATE_OPTIONS) expect(JSON.parse(JSON.stringify({ fps: rate })).fps).toBe(rate);
  });

  it("name a rate written before by the decimals it was chosen as", () => {
    expect(formatFrameRate(29.97)).toBe("29.97");
    expect(formatFrameRate(59.94)).toBe("59.94");
  });
});
