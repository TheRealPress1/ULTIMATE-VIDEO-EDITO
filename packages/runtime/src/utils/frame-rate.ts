/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DEFAULT_FRAME_RATE, exactFrameRate, frameRateValue } from '@diffusionstudio/jsx';

import { CONONICAL_TIME_BASE } from '../constants';
import { FrameRate } from '../traits/world';

import type { Rational } from '@diffusionstudio/jsx';
import type { World } from 'koota';

// The rate as a fraction, how it is read and written, is the composition
// language's (see @diffusionstudio/jsx), so the app's main process, which has
// no world, reads a project's rate the same way; what a world plays at is here.
export {
	DEFAULT_FRAME_RATE,
	STANDARD_FRAME_RATES,
	exactFrameRate,
	frameRateLabel,
	frameRateSetting,
	frameRateValue,
	parseFrameRate,
	reducedFrameRate,
	sameFrameRate,
	snapFrameRate,
} from '@diffusionstudio/jsx';
export type { Rational } from '@diffusionstudio/jsx';

/** `frames` frames at `rate` in seconds, snapped to the microsecond as the file spells times. */
export function framesToSecondsAt(frames: number, rate: Rational): number {
	return Math.round(((frames * rate.den) / rate.num) * CONONICAL_TIME_BASE) / CONONICAL_TIME_BASE;
}

/** The frame at `rate` that `seconds` falls nearest to. */
export function secondsToFramesAt(seconds: number, rate: Rational): number {
	return Math.round((seconds * rate.num) / rate.den);
}

/**
 * The world's rate as a fraction. A world whose `value` was set on its own
 * (`world.set(FrameRate, { value })`, as tests and older callers do) still
 * carries the default fraction; its value is what it plays at, so that wins.
 */
export function frameRateOf(world: World): Rational {
	const trait = world.get(FrameRate);
	if (!trait) return DEFAULT_FRAME_RATE;
	if (trait.num > 0 && trait.den > 0 && trait.num / trait.den === trait.value) return { num: trait.num, den: trait.den };
	return exactFrameRate(trait.value);
}

/**
 * Sets the world's rate. Before a mount, not after: the document turns every
 * authored second into frames of the world's rate as it sets the prop, so a
 * mounted project keeps the frames of the rate it was mounted at.
 */
export function setFrameRate(world: World, rate: Rational): void {
	world.set(FrameRate, { value: frameRateValue(rate), num: rate.num, den: rate.den });
}
