/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Time section's In, Out and Length fields show and read, apart from
// the component so it is tested without rendering. They show the project's
// timecode, to the frame, so a value read off a field and typed back lands
// on the frame it was read from.

import { secondsToFramesAt } from "@diffusionstudio/runtime/frame-rate";
import { formatFrameTimecode, parseFrameTimecode } from "@diffusionstudio/runtime/timecode";

import type { Rational } from "@diffusionstudio/runtime/frame-rate";

/** A position or a length, `frames` of the project, as its timecode. */
export function formatTimeField(frames: number, rate: Rational): string {
  return formatFrameTimecode(Number.isFinite(frames) ? Math.max(0, frames) : 0, rate);
}

/**
 * What a typed time says, in frames of the project, or null when it says
 * nothing that can be one: a timecode (`00:00:01:12`, `00:00:01;12` in
 * drop-frame), a frame count (`36f`), seconds (`1.5`), or a clock (`01:30`,
 * `00:01:30`). Never negative.
 */
export function parseTimeField(value: string, rate: Rational): number | null {
  const input = value.trim();
  if (!input) return null;

  if (/^\d+(?:\.\d+)?f$/i.test(input)) return Math.round(Number.parseFloat(input));

  const parts = input.split(/[:;]/).map((part) => part.trim());
  if (parts.length === 4) {
    const frame = parseFrameTimecode(input, rate);
    return frame === undefined || frame < 0 ? null : frame;
  }

  // `;` only ever separates a drop-frame timecode's frames.
  if (input.includes(";")) return null;

  if (!input.includes(":")) {
    const seconds = Number.parseFloat(input);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return secondsToFramesAt(seconds, rate);
  }

  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts.some((part) => part.length === 0)) return null;

  const numbers = parts.map((part) => Number.parseFloat(part));
  if (numbers.some((part) => !Number.isFinite(part) || part < 0)) return null;

  const seconds = numbers.length === 2
    ? numbers[0]! * 60 + numbers[1]!
    : numbers[0]! * 3600 + numbers[1]! * 60 + numbers[2]!;
  return secondsToFramesAt(seconds, rate);
}
