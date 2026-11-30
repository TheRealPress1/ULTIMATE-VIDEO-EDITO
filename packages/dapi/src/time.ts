/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { parseTime, TIME_FPS } from "@diffusionstudio/jsx";

export const TIME_FORMS = `seconds ("1.5"), frames at the project's rate ("45f"), or "MM:SS"`;

let frameRate: () => number = () => TIME_FPS;

/**
 * Where "45f" in a tool call gets its rate: the process that parses the calls
 * names it, the app's main process the open project's (`diffusion.frameRate`),
 * so a frame count means what it means in that project's JSX. Until then, and
 * whenever the source has no number to give, it is 30, the rate of a project
 * that sets none.
 */
export function countToolFramesAt(rate: () => number | undefined): void {
  frameRate = () => {
    const fps = rate();
    return fps !== undefined && Number.isFinite(fps) && fps > 0 ? fps : TIME_FPS;
  };
}

/**
 * A point in time as agents and the CLI write it — a number of seconds, a
 * frame count like "45f" at the project's rate, or a clock string like
 * "1:30" — parsed to seconds. Negative values are allowed; wrap with
 * `nonNegative` where they are not.
 */
export const Time = z
  .union([z.number(), z.string()])
  .transform((value, ctx) => {
    const seconds = parseTime(value, frameRate());
    if (seconds === undefined) {
      ctx.addIssue({ code: "custom", message: `expected a time — ${TIME_FORMS} (got "${value}")` });
      return z.NEVER;
    }
    return seconds;
  });

export const NonNegativeTime = Time.refine((seconds) => seconds >= 0, {
  error: `expected a non-negative time — ${TIME_FORMS}`,
});

export type TimeInput = z.input<typeof Time>;
