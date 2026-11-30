/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one timecode: what the clock, the ruler, the inspector, the Canvas and
// the agents' contact sheets all label a frame with, so no two of them read a
// frame differently. SMPTE: non-drop `HH:MM:SS:FF` counts whole frames at the
// rate rounded (24 a second at 23.976), and drop-frame `HH:MM:SS;FF` at
// 30000/1001 and 60000/1001 skips labels (2 or 4 at the start of every minute
// but each tenth) so the clock keeps up with the wall. The agents' stamps at
// 23.976 are the one exception: they count the wall's seconds (utils/time.ts).

import { snapFrameRate } from './frame-rate';

import type { Rational } from './frame-rate';

export type Timecode = {
	negative: boolean;
	hours: number;
	minutes: number;
	seconds: number;
	frames: number;
	/** Written with `;` before the frames, and some labels never occur. */
	dropFrame: boolean;
};

/** How many frames a second of timecode counts: the rate rounded, 30 at 29.97. */
export function timecodeBase(rate: Rational): number {
	return Math.max(1, Math.round(rate.num / rate.den));
}

/** Whether `rate` counts in drop-frame timecode: 29.97 and 59.94, the NTSC rates broadcast uses it at. */
export function isDropFrame(rate: Rational): boolean {
	return rate.num * 1001 === rate.den * 30000 || rate.num * 1001 === rate.den * 60000;
}

/** The labels drop-frame skips at the start of a minute: 2 at 29.97, 4 at 59.94. */
function droppedPerMinute(rate: Rational): number {
	return isDropFrame(rate) ? timecodeBase(rate) / 15 : 0;
}

/**
 * The label `frame` is given, as a count of labels from 00:00:00:00: the
 * frame itself in non-drop, the frame plus every label skipped before it in
 * drop-frame.
 */
export function timecodeNumber(frame: number, rate: Rational): number {
	const whole = Math.round(frame);
	if (whole < 0) return -timecodeNumber(-whole, rate);

	const drop = droppedPerMinute(rate);
	if (drop === 0) return whole;

	const base = timecodeBase(rate);
	const perMinute = base * 60 - drop;
	const perTenMinutes = base * 600 - drop * 9;
	const tens = Math.floor(whole / perTenMinutes);
	const rest = whole % perTenMinutes;
	const minutes = rest > drop ? Math.floor((rest - drop) / perMinute) : 0;
	return whole + drop * 9 * tens + drop * minutes;
}

/**
 * The frame a label count names: the inverse of `timecodeNumber`. A label
 * drop-frame skips names the first frame after it, the one the clock shows
 * where the skipped label would be.
 */
export function frameOfTimecodeNumber(number: number, rate: Rational): number {
	const whole = Math.round(number);
	if (whole < 0) return -frameOfTimecodeNumber(-whole, rate);

	const drop = droppedPerMinute(rate);
	if (drop === 0) return whole;

	const base = timecodeBase(rate);
	const totalMinutes = Math.floor(whole / (base * 60));
	const intoMinute = whole % (base * 60);
	const skipped = totalMinutes % 10 !== 0 && intoMinute < drop ? drop - intoMinute : 0;
	return whole + skipped - drop * (totalMinutes - Math.floor(totalMinutes / 10));
}

/** The timecode of `frame` at `rate`. */
export function timecodeOf(frame: number, rate: Rational): Timecode {
	const number = timecodeNumber(frame, rate);
	const base = timecodeBase(rate);
	const count = Math.abs(number);
	const totalSeconds = Math.floor(count / base);
	return {
		negative: number < 0,
		hours: Math.floor(totalSeconds / 3600),
		minutes: Math.floor(totalSeconds / 60) % 60,
		seconds: totalSeconds % 60,
		frames: count % base,
		dropFrame: isDropFrame(rate),
	};
}

/** The frame a timecode names at `rate`; a label drop-frame skips names the frame after it. */
export function frameOfTimecode(timecode: Omit<Timecode, 'dropFrame'>, rate: Rational): number {
	const base = timecodeBase(rate);
	const number = ((timecode.hours * 60 + timecode.minutes) * 60 + timecode.seconds) * base + timecode.frames;
	const frame = frameOfTimecodeNumber(number, rate);
	return timecode.negative ? -frame : frame;
}

const pad = (value: number, width: number) => String(value).padStart(width, '0');

/** How many digits the frames take: two, three at 120. */
function frameDigits(rate: Rational): number {
	return Math.max(2, String(timecodeBase(rate) - 1).length);
}

/**
 * `frame` as an editor writes it: `HH:MM:SS:FF`, or `HH:MM:SS;FF` in
 * drop-frame. `omitZeroHours` leaves the hours off under an hour, for a
 * badge with little room (`00:12:05`).
 */
export function formatFrameTimecode(frame: number, rate: Rational, options: { omitZeroHours?: boolean } = {}): string {
	const timecode = timecodeOf(frame, rate);
	const body = `${pad(timecode.minutes, 2)}:${pad(timecode.seconds, 2)}${timecode.dropFrame ? ';' : ':'}${pad(timecode.frames, frameDigits(rate))}`;
	const hours = options.omitZeroHours && timecode.hours === 0 ? '' : `${pad(timecode.hours, 2)}:`;
	return `${timecode.negative ? '-' : ''}${hours}${body}`;
}

/**
 * The frame a typed `HH:MM:SS:FF` names at `rate`, undefined for anything
 * else. `:` and `;` are read alike: the rate, not the separator, says whether
 * the count drops, as in other editors. Minutes and seconds stay under 60 and
 * frames under the timecode's base; a label drop-frame skips (`00:01:00;00`
 * at 29.97) names the frame after it.
 */
export function parseFrameTimecode(text: string, rate: Rational): number | undefined {
	const match = /^\s*(-)?(\d+)[:;](\d{1,2})[:;](\d{1,2})[:;](\d+)\s*$/.exec(text);
	if (!match) return undefined;

	const [hours, minutes, seconds, frames] = match.slice(2).map(Number) as [number, number, number, number];
	if (minutes >= 60 || seconds >= 60 || frames >= timecodeBase(rate)) return undefined;
	return frameOfTimecode({ negative: match[1] === '-', hours, minutes, seconds, frames }, rate);
}

/**
 * The rate a media file's timecode counts at, from the rate it was measured
 * at: an NTSC rate as the fraction it is, so 29.97 footage reads in
 * drop-frame like everywhere else, and any other rate rounded to whole frames
 * a second. A clip's rate is a packet count averaged over it, and for
 * variable-rate footage (29.83 from a phone) counting at the average would
 * let its labels drift off the clock.
 */
export function mediaTimecodeRate(frameRate: number): Rational {
	const rate = snapFrameRate(frameRate);
	if (rate.den !== 1) return rate;
	return { num: Math.max(1, Math.round(frameRate)) || 1, den: 1 };
}
