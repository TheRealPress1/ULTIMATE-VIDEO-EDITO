/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The project's frame rate: what its timeline counts frames in, its timecode
// reads in and an export is timed at unless it names another. Set in the
// project's package.json, `diffusion.frameRate`, as a fraction
// ("24000/1001") or a number (24, 23.976). The file keeps its times in
// seconds whatever the rate, so the rate says which frame each lands on; with
// no setting it is 30, the rate every project had before there was one, and
// they open as they did.

import { Computed, DEFAULT_FRAME_RATE, Playback, Source, frameRateOf, parseFrameRate, sameFrameRate, setFrameRate, setPlayhead } from '@diffusionstudio/runtime';
import { mount } from '@diffusionstudio/reconciler';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Rational } from '@diffusionstudio/runtime';
import type { World } from 'koota';

/**
 * The rate `diffusion.frameRate` sets, read from the field as the file has
 * it. 30 when the project sets none, and when what it sets is not a rate: a
 * typo must not retime the project.
 */
export function parseProjectFrameRate(value: unknown): Rational {
	if (value === undefined || value === null) return DEFAULT_FRAME_RATE;
	const rate = parseFrameRate(value);
	if (!rate) console.warn(`[projects] diffusion.frameRate ${JSON.stringify(value)} is not a frame rate; the project plays at 30.`);
	return rate ?? DEFAULT_FRAME_RATE;
}

/**
 * Whether putting the project up at `rate` takes the stage down first. The
 * document turns each authored second into frames of the world's rate as it
 * sets the prop, so a project mounted at another rate keeps that rate's
 * frames until it is mounted again; an edit in place would not redo them.
 */
export function frameRateChanges(world: World, rate: Rational): boolean {
	return !sameFrameRate(frameRateOf(world), rate);
}

/** Mounts `code` into `world` at `rate`: the rate first, so every time lands on its frames. */
export function mountAtFrameRate(code: string, world: World, rate: Rational): Mount {
	setFrameRate(world, rate);
	return mount(code, world);
}

/**
 * Where each playhead stands, in seconds, by the element that holds it (a
 * scene, or a video played on the stage): the instant of the frame on screen
 * at the rate the world is at. What `restorePlayheads` puts back once the
 * project is up again at another rate.
 */
export function playheadTimes(world: World): Map<string, number> {
	const { num, den } = frameRateOf(world);
	const times = new Map<string, number>();
	for (const entity of world.query(Playback, Source)) {
		const source = entity.get(Source)?.value;
		if (source) times.set(source, ((entity.get(Computed)?.localTime ?? 0) * den) / num);
	}
	return times;
}

/**
 * Puts each playhead `times` names back on the same instant, on the nearest
 * frame of the rate the world is at now. A new stage starts every playhead at
 * 0, and a change of timebase is no reason to lose the place being looked at.
 */
export function restorePlayheads(world: World, times: ReadonlyMap<string, number>): void {
	const { num, den } = frameRateOf(world);
	for (const entity of world.query(Playback, Source)) {
		const seconds = times.get(entity.get(Source)?.value ?? '');
		if (seconds !== undefined) setPlayhead(world, entity, (seconds * num) / den);
	}
}
