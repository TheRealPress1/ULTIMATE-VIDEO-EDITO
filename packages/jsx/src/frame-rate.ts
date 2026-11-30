/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A frame rate as the project writes it (`diffusion.frameRate` in its
// package.json) and as everything that counts frames reads it: the editor,
// the export, and the agents' tools in the app's main process, which has no
// world to ask. Pure, so all of them read a rate the same way.

/**
 * A frame rate as the fraction it is. Cameras record NTSC at 30000/1001, not
 * 29.97: the decimal drifts 3.6 ms an hour away from it, and only the fraction
 * says a timecode is drop-frame.
 */
export type Rational = { num: number; den: number };

/** The rate of a project that sets none, and of a world nothing has set: every project's before there were others. */
export const DEFAULT_FRAME_RATE: Rational = { num: 30, den: 1 };

/** The slowest and fastest rates a project may set. */
const MIN_PROJECT_FRAME_RATE = 1;
const MAX_PROJECT_FRAME_RATE = 1000;

/** The rates an editor works at: 23.976, 24, 25, 29.97, 30, 50, 59.94 and 60. */
export const STANDARD_FRAME_RATES: readonly Rational[] = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];

/**
 * How far a measured or typed rate may sit from the one it means, relative to
 * it. Wide enough for 29.97 and 23.976 typed as decimals and for a packet
 * count averaged over a clip; narrow enough that 29.97 and 30 stay apart
 * (they are 0.1% apart).
 */
const SNAP_TOLERANCE = 5e-4;

/** The whole rates that have an NTSC twin, n x 1000/1001 (23.976 for 24). */
const NTSC_BASES = [24, 30, 48, 60, 120];

/** The rate as a number of frames a second. */
export function frameRateValue(rate: Rational): number {
  return rate.num / rate.den;
}

/** Whether two rates are the same fraction, however it is written. */
export function sameFrameRate(a: Rational, b: Rational): boolean {
  return a.num * b.den === b.num * a.den;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** `num/den` in lowest terms; both whole and positive. */
export function reducedFrameRate(num: number, den: number): Rational {
  const divisor = gcd(num, den);
  return { num: num / divisor, den: den / divisor };
}

/**
 * The fraction `value` is the double of: a whole rate, or an NTSC fraction
 * computed as `30000 / 1001`. Anything else stays the number it is, over 1, so
 * `frameRateValue` gives back the same double: a rate a project saved as 29.97
 * exports at 29.97, as it did.
 */
export function exactFrameRate(value: number): Rational {
  if (Number.isInteger(value)) return { num: value, den: 1 };
  for (const base of NTSC_BASES) {
    if ((base * 1000) / 1001 === value) return { num: base * 1000, den: 1001 };
  }
  return { num: value, den: 1 };
}

/**
 * The rate `value` means: an NTSC fraction for 23.976, 29.97, 59.94 (or a
 * clip's averaged 29.9700x), a whole rate for what is within a hair of one,
 * else the number as it is.
 */
export function snapFrameRate(value: number): Rational {
  for (const base of NTSC_BASES) {
    const ntsc = (base * 1000) / 1001;
    if (Math.abs(value - ntsc) <= ntsc * SNAP_TOLERANCE) return { num: base * 1000, den: 1001 };
  }
  const whole = Math.round(value);
  if (whole > 0 && Math.abs(value - whole) <= whole * SNAP_TOLERANCE) return { num: whole, den: 1 };
  return { num: value, den: 1 };
}

/**
 * A rate as a project writes it: a fraction (`"24000/1001"`), a number
 * (`24`, `23.976`) or a numeric string (`"25"`). Decimals are snapped to the
 * rate they mean. Undefined for anything else, and for a rate under 1 frame a
 * second or above 1000: a fraction written upside down (`"1001/30000"`) would
 * otherwise play the project at a frame every 30 s and empty its timeline.
 */
export function parseFrameRate(value: unknown): Rational | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= MIN_PROJECT_FRAME_RATE && value <= MAX_PROJECT_FRAME_RATE ? snapFrameRate(value) : undefined;
  }
  if (typeof value !== "string") return undefined;

  const fraction = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value);
  if (fraction) {
    const num = Number(fraction[1]);
    const den = Number(fraction[2]);
    if (!(den > 0 && num / den >= MIN_PROJECT_FRAME_RATE && num / den <= MAX_PROJECT_FRAME_RATE)) return undefined;
    return reducedFrameRate(num, den);
  }

  const trimmed = value.trim();
  return /^\d+(?:\.\d+)?$/.test(trimmed) ? parseFrameRate(Number(trimmed)) : undefined;
}

/**
 * A rate as `diffusion.frameRate` spells it: a whole rate as the number
 * (`24`), any other as its fraction (`"24000/1001"`), which `parseFrameRate`
 * reads back to the same rate.
 */
export function frameRateSetting(rate: Rational): number | string {
  return rate.den === 1 ? rate.num : `${rate.num}/${rate.den}`;
}

/** A rate the way editors name it: `23.976`, `29.97`, `24`. */
export function frameRateLabel(rate: Rational): string {
  return String(Number(frameRateValue(rate).toFixed(3)));
}
