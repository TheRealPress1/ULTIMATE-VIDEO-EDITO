/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from "vitest";
import { NonNegativeTime, Time, countToolFramesAt } from "./time";
import { grab } from "./tools/grab";

describe("Time", () => {
  it.each([
    [1.5, 1.5],
    ["1.5", 1.5],
    ["45f", 1.5],
    ["-30f", -1],
    ["1:30", 90],
    ["01:02:03", 3723],
    ["-1", -1],
    [" 2 ", 2],
  ])("parses %j to %d seconds", (input, seconds) => {
    expect(Time.parse(input)).toBe(seconds);
  });

  it.each(["", "abc", "1:2:3:4", "1:x"])(
    "rejects %j with a message that names the accepted forms",
    (input) => {
      const result = Time.safeParse(input);
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error.issues[0]!.message).toMatch(/seconds \("1.5"\), frames at the project's rate \("45f"\), or "MM:SS"/);
    },
  );

  it("rejects other JSON types before trying to parse them", () => {
    expect(Time.safeParse(null).success).toBe(false);
    expect(Time.safeParse({ seconds: 1 }).success).toBe(false);
    expect(Time.safeParse(Number.NaN).success).toBe(false);
    expect(Time.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
  });
});

describe("NonNegativeTime", () => {
  it("accepts zero and positive times", () => {
    expect(NonNegativeTime.parse(0)).toBe(0);
    expect(NonNegativeTime.parse("0:10")).toBe(10);
  });

  it("rejects negative times after parsing them", () => {
    const result = NonNegativeTime.safeParse("-1f");
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues[0]!.message).toMatch(/non-negative/);
  });
});

describe("frames in a tool call", () => {
  afterEach(() => countToolFramesAt(() => undefined));

  it("count at the rate the parsing process names, the open project's", () => {
    countToolFramesAt(() => 24);
    expect(Time.parse("48f")).toBe(2);
    expect(Time.parse("-24f")).toBe(-1);
    countToolFramesAt(() => 30000 / 1001);
    expect(Time.parse("30000f")).toBeCloseTo(1001, 9);
    // Seconds and clocks keep their length at any rate.
    expect(Time.parse(1.5)).toBe(1.5);
    expect(Time.parse("1:30")).toBe(90);
  });

  it("count at 30 with no project, or with a source that has no rate to give", () => {
    expect(Time.parse("45f")).toBe(1.5);
    for (const none of [undefined, 0, -24, Number.NaN, Infinity]) {
      countToolFramesAt(() => none);
      expect(Time.parse("45f"), String(none)).toBe(1.5);
    }
  });

  it("are read at the rate of the moment the call is parsed", () => {
    let fps = 25;
    countToolFramesAt(() => fps);
    expect(grab.input.parse({ path: "/clip.mp4", times: ["50f", "-1f"] }).times).toEqual([2, -1 / 25]);
    fps = 60;
    expect(grab.input.parse({ path: "/clip.mp4", times: ["50f"] }).times).toEqual([50 / 60]);
  });
});
