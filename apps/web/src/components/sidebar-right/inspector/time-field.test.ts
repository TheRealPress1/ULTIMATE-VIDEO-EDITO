import { describe, expect, it } from "vitest";
import { STANDARD_FRAME_RATES } from "@diffusionstudio/runtime/frame-rate";
import { formatTimeField, parseTimeField } from "./time-field";

import type { Rational } from "@diffusionstudio/runtime/frame-rate";

const rate = (num: number, den = 1): Rational => ({ num, den });
const name = (r: Rational) => (r.den === 1 ? `${r.num}` : `${r.num}/${r.den}`);

describe("the inspector's time fields", () => {
  it.each(STANDARD_FRAME_RATES.map((r) => [name(r), r] as const))("give back the frame they show at %s", (_, r) => {
    const moved: string[] = [];
    for (let frame = 0; frame < 40_000; frame += 1) {
      const shown = formatTimeField(frame, r);
      if (parseTimeField(shown, r) !== frame) moved.push(`${frame} → ${shown} → ${parseTimeField(shown, r)}`);
    }
    expect(moved).toEqual([]);
  });

  it("show a frame the old whole seconds hid", () => {
    expect(formatTimeField(45, rate(30))).toBe("00:00:01:15");
    expect(formatTimeField(1800, rate(30000, 1001))).toBe("00:01:00;02");
    expect(formatTimeField(-3, rate(30))).toBe("00:00:00:00");
  });

  it("read seconds, clocks and frame counts as before, and a frame count at the project's rate", () => {
    const r = rate(24000, 1001);
    expect(parseTimeField("2", rate(30))).toBe(60);
    expect(parseTimeField("1.5", rate(30))).toBe(45);
    expect(parseTimeField("01:30", rate(30))).toBe(2700);
    expect(parseTimeField("00:01:30", rate(30))).toBe(2700);
    expect(parseTimeField("36f", r)).toBe(36);
    expect(parseTimeField("2", r)).toBe(48);
    expect(parseTimeField("00:00:02:00", r)).toBe(48);
    expect(parseTimeField("00:00:02;00", rate(30))).toBe(60);
  });

  it("read nothing from what is not a time", () => {
    for (const value of ["", "  ", "-1", "abc", "00:00:00:30", "-00:00:01:00", "1::2", "00;01;02", "1:2:3:4:5"]) {
      expect(parseTimeField(value, rate(30)), value).toBeNull();
    }
  });
});
