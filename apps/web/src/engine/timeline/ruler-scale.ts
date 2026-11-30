/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The time ruler's scale at the project's rate: which stretches it labels at
// a zoom, where its ticks fall, and what they read. It counts in timecode, so
// its seconds are the clock's: 24 frames at 23.976, and at 29.97 drop-frame
// the first second of a minute starts on the frame the clock calls ;02.

import { frameOfTimecodeNumber, timecodeBase, timecodeNumber } from '@diffusionstudio/runtime/timecode';

import type { Rational } from '@diffusionstudio/runtime/frame-rate';

/**
 * A stretch the ruler labels, `numerator` frames of timecode long, split into
 * `denominator` ticks. The ticks divide it evenly, so the labelled ones are
 * among them.
 */
export type RulerInterval = { numerator: number; denominator: number };

/** The labelled stretches of whole seconds, longest first, and how many ticks each splits into. */
const SECOND_INTERVALS: [seconds: number, ticks: number][] = [
	[600, 10],
	[300, 5],
	[120, 4],
	[60, 6],
	[30, 10],
	[10, 10],
	[5, 10],
	[3, 10],
	[2, 10],
	[1, 10],
];

/** The stretches under a second, as shares of it: half, a third, a sixth (15, 10 and 5 frames at 30). */
const SUBSECOND_SHARES = [2, 3, 6];

/** Below this many frames a stretch under a second is ticked at every frame. */
const FRAME_TICKS_UNDER = 10;

/** How many ticks a stretch under a second splits into above `FRAME_TICKS_UNDER` frames: 15 frames in 5 of 3. */
const SUBSECOND_TICKS = 5;

/** The divisor of `whole` nearest `target`, nearest by ratio, so 2 and 8 are as far from 4. */
function nearestDivisor(whole: number, target: number): number {
	let best = 1;
	for (let divisor = 1; divisor <= whole; divisor++) {
		if (whole % divisor !== 0) continue;
		if (Math.abs(Math.log(divisor / target)) < Math.abs(Math.log(best / target))) best = divisor;
	}
	return best;
}

/** A stretch of `frames`, ticked about every `frames / ticks`, at a step that divides it. */
function interval(frames: number, ticks: number): RulerInterval {
	return { numerator: frames, denominator: frames / nearestDivisor(frames, frames / ticks) };
}

const cache = new Map<number, RulerInterval[]>();

/**
 * The stretches the ruler may label at `rate`, longest first, in frames of
 * timecode: whole seconds of it, then the shares of a second its base divides
 * into. At 30 these are the ruler's stretches from before there were other
 * rates.
 */
export function rulerIntervals(rate: Rational): RulerInterval[] {
	const base = timecodeBase(rate);
	const known = cache.get(base);
	if (known) return known;

	const seconds = SECOND_INTERVALS.map(([length, ticks]) => interval(length * base, ticks));
	const shares = [...new Set(SUBSECOND_SHARES.map((share) => nearestDivisor(base, base / share)))]
		.filter((frames) => frames < base)
		.sort((a, b) => b - a)
		.map((frames) => frames <= FRAME_TICKS_UNDER ? { numerator: frames, denominator: frames } : interval(frames, SUBSECOND_TICKS));

	const intervals = [...seconds, ...shares];
	cache.set(base, intervals);
	return intervals;
}

/** One tick of the ruler: the frame it stands on, and its label if it is a labelled one. */
export type RulerTick = { frame: number; label: string | null };

/**
 * The label of a labelled tick at timecode count `number`: a whole second of
 * timecode as a clock (`01:05`), anything finer as the frame it stands on
 * (`45f`), and the start as `0`.
 */
export function rulerLabel(number: number, rate: Rational): string {
	const frame = frameOfTimecodeNumber(number, rate);
	if (frame === 0) return '0';
	const base = timecodeBase(rate);
	if (number % base !== 0) return `${frame}f`;

	const total = number / base;
	const minutes = Math.floor(total / 60).toString().padStart(2, '0');
	const seconds = Math.floor(total % 60).toString().padStart(2, '0');
	return `${minutes}:${seconds}`;
}

/**
 * The ticks of `interval` between frames `first` and `last`. They are laid
 * out in timecode, a tick per step of it; in drop-frame a step whose label
 * the clock skips has no frame of its own, so a plain tick there is left out
 * and a labelled one goes on the frame after, the one the clock gives that
 * second, where it is the only tick.
 */
export function rulerTicks(first: number, last: number, interval: RulerInterval, rate: Rational): RulerTick[] {
	const step = Math.max(1, Math.round(interval.numerator / interval.denominator));
	const from = timecodeNumber(first, rate);
	const to = timecodeNumber(last, rate);
	const ticks: RulerTick[] = [];

	for (let number = Math.floor(from / step) * step; number <= to; number += step) {
		const frame = frameOfTimecodeNumber(number, rate);
		const labelled = number % interval.numerator === 0;
		if (!labelled && timecodeNumber(frame, rate) !== number) continue;
		if (ticks.at(-1)?.frame === frame) continue;
		ticks.push({ frame, label: labelled ? rulerLabel(number, rate) : null });
	}

	return ticks;
}
