/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { CONONICAL_TIME_BASE, DEFAULT_DURATION_SECONDS, PaintType } from '../constants';
import {
	Audio, AssetId, Cache, Computed, Geometry, Paint, Trim, Library, FrameRate,
	Delay, PlaybackRate, SourceFrameRate,
} from '../traits';
import { getParentNode } from '../queries/hierarchy';
import { getSourceDuration } from '../actions/assets';
import { secondsToFramesAt } from './frame-rate';
import { formatFrameTimecode, isDropFrame, mediaTimecodeRate, timecodeBase, timecodeOf } from './timecode';

import type { Entity, World } from 'koota';
import type { Asset } from '@diffusionstudio/assets';
import type { Rational } from './frame-rate';

export function snapToMs(seconds: number) {
	return Math.round(seconds * CONONICAL_TIME_BASE) / CONONICAL_TIME_BASE;
}

export function snapToFps(seconds: number, fps: number = 30) {
	return Math.round(seconds * fps) / fps;
}

export function secondsToFrames(seconds: number = 0, fps: number = 30) {
	return Math.round(seconds * fps);
}

export function framesToSeconds(frames: number = 0, fps: number = 30) {
	return snapToMs(frames / fps);
}

/**
 * The default length in `world`'s frames. A count of frames at 30 would last
 * 20 s in a world at 24 and 8 s in one at 60, and an export remounts the
 * project at its own rate.
 */
export function defaultDurationFrames(world: World): number {
	return secondsToFrames(DEFAULT_DURATION_SECONDS, world.get(FrameRate)?.value ?? 30);
}

/**
 * The rate the stamps below count at. Agents read a stamp as seconds and
 * frames and pass the seconds back to tools, but non-drop timecode at 23.976
 * runs 0.1% behind the clock (59m56s10f an hour in), so at an NTSC rate
 * without drop-frame the stamps count the clock's seconds, in 24ths at
 * 23.976. Drop-frame keeps up with the clock by itself.
 */
function stampRate(frameRate: number): Rational {
	const rate = mediaTimecodeRate(frameRate);
	return rate.den === 1 || isDropFrame(rate) ? rate : { num: timecodeBase(rate), den: 1 };
}

/** `HH:MM:SS:FF` (`HH:MM:SS;FF` in drop-frame), fixed width so ruler ticks line up. */
export function formatTimestamp(seconds: number, frameRate: number): string {
	const rate = stampRate(frameRate);
	return formatFrameTimecode(secondsToFramesAt(seconds, rate), rate);
}

/**
 * The same timecode with its zero segments dropped, for labels and filenames:
 * `08s10f`, `01m05s`, `0f`. Each segment carries its unit, so nothing is
 * ambiguous once the empty ones are gone.
 */
export function formatTimecode(seconds: number, frameRate: number): string {
	const rate = stampRate(frameRate);
	const { hours, minutes, seconds: wholeSeconds, frames } = timecodeOf(secondsToFramesAt(seconds, rate), rate);
	const units = ['h', 'm', 's', 'f'];
	const stamp = [hours, minutes, wholeSeconds, frames]
		.map((value, i) => (value === 0 ? '' : `${String(value).padStart(2, '0')}${units[i]}`))
		.join('');
	return stamp || '0f';
}

/**
 * The scene frame that local time 0 means for `entity`, its parent's
 * origin. Converts between the absolute frames Computed works in and the
 * parent-relative frames Delay is expressed in.
 */
export function getTimelineOrigin(entity: Entity): number {
	const parent = getParentNode(entity);
	return parent === null ? 0 : (parent.get(Computed)?.origin ?? 0);
}

/** The source frame `entity` is playing at scene frame `frame`. */
export function getSourceFrameAt(entity: Entity, frame: number): number {
	const computed = entity.get(Computed);
	const origin = computed?.origin ?? 0;
	const playbackRate = computed?.playbackRate || 1;

	return Math.round((frame - origin) * playbackRate);
}

/**
 * The node's resolved source window, in source frames: where its in point is
 * and how far its timeline span actually reaches into the source. Derived from
 * the resolved duration rather than read off Trim's end, so a window the node
 * never gets to play (a source the trim outruns) is not reported as playing.
 */
export function getSourceWindow(entity: Entity): { in: number; out: number } {
	const sourceIn = entity.get(Trim)?.start ?? 0;
	const computed = entity.get(Computed);
	const duration = computed?.duration ?? 0;
	const playbackRate = computed?.playbackRate || 1;

	return { in: sourceIn, out: sourceIn + Math.round(duration * playbackRate) };
}

/**
 * The node's playing span in its own local frames — the space `localTime`
 * advances in. For a clip with a source this is its trim window, same as
 * `getSourceWindow`. It differs for a container that spans its children
 * (see `recomputeEntityTimeRange`): its origin stays at its parent's, so its
 * span does not begin at local 0 but at where its first child does. Anything
 * anchored to a node's head or tail in local time — preset animation windows —
 * must use this, not the source window.
 */
export function getLocalWindow(entity: Entity): { in: number; out: number } {
	const computed = entity.get(Computed);
	const origin = computed?.origin ?? 0;
	const playbackRate = computed?.playbackRate || 1;

	return {
		in: Math.round(((computed?.start ?? 0) - origin) * playbackRate),
		out: Math.round(((computed?.end ?? 0) - origin) * playbackRate),
	};
}

/**
 * The paint a geometry is intrinsically made of: its own Paint trait, when it
 * carries one. Like its own Color, an intrinsic paint is drawn (and played) by
 * the geometry itself, from its own AssetId, beneath any paint children — a
 * paint child is a sub-entity carrying Paint and an asset of its own. Only a
 * geometry can have an intrinsic paint; a paint sub-entity has no Geometry.
 */
export function getIntrinsicPaint(entity: Entity): PaintType | undefined {
	if (!entity.has(Geometry)) return undefined;
	return entity.get(Paint)?.value;
}

/** Whether `entity` is a paint sub-entity (as opposed to a geometry with an intrinsic paint). */
export function isPaintEntity(entity: Entity): boolean {
	return entity.has(Paint) && !entity.has(Geometry);
}

/**
 * The element a geometry shows its media through: itself when its own paint is
 * the media, else the first fill that is. This is the element the source props
 * belong to — a `<video>` carries its own `src`, a `<rect><videoPaint>` carries
 * it on the paint — so an editor writing one has to write it here.
 */
export function findGeometryAssetSource(world: World, entity: Entity): Entity | null {
	const assets = world.get(Library);
	if (!assets) return null;

	const ownId = entity.get(AssetId)?.value;
	if (ownId && assets.get(ownId)) return entity;

	for (const fill of entity.get(Cache)?.fills ?? []) {
		const fillId = fill.get(AssetId)?.value;
		if (fillId && assets.get(fillId)) return fill;
	}

	return null;
}

/** The asset backing a geometry: its own AssetId, or the first fill's. */
export function findGeometryAsset(world: World, entity: Entity): Asset | null {
	const source = findGeometryAssetSource(world, entity);
	if (source === null) return null;

	return world.get(Library)?.get(source.get(AssetId)?.value ?? '') ?? null;
}

/**
 * A single-value time trait: Delay, PlaybackRate, SourceFrameRate. Each
 * carries one frame count (or rate).
 */
export type TimeTrait = typeof Delay | typeof PlaybackRate | typeof SourceFrameRate;

/**
 * A trait a recompute may read as absent: one of the time traits, or the
 * node's own AssetId (its intrinsic media, another source of a length).
 * koota fires onRemove before it clears the trait, so a removal handler has to
 * ask for the length the node will have once it is gone.
 */
export type Ignorable = TimeTrait | typeof Trim | typeof AssetId;

/**
 * Intrinsic duration (in project frames) of the media asset attached to an
 * entity: its own asset when the entity is an audio clip or its intrinsic
 * paint is a video, else the first video fill. Null when nothing time-based is
 * attached.
 *
 * The duration is asked of the holder rather than read off the asset, because
 * a frames directory only lasts as long as the rate it is played at says (see
 * `getSourceDuration`).
 */
export function findAssetDuration(world: World, entity: Entity, ignore?: Ignorable): number | null {
	const assets = world.get(Library);
	if (!assets) return null;
	const frameRate = world.get(FrameRate)?.value ?? 30;
	const ignoreAuthoredRate = ignore === SourceFrameRate;

	const paint = getIntrinsicPaint(entity);
	if (ignore !== AssetId && (entity.has(Audio) || paint === PaintType.VIDEO)) {
		const asset = assets.get(entity.get(AssetId)?.value ?? '');
		const duration = asset ? getSourceDuration(entity, asset, ignoreAuthoredRate) : null;
		if (duration !== null) return secondsToFrames(duration, frameRate);
	}

	for (const fill of entity.get(Cache)?.fills ?? []) {
		if (fill.get(Paint)?.value !== PaintType.VIDEO) continue;

		const asset = assets.get(fill.get(AssetId)?.value ?? '');
		const duration = asset ? getSourceDuration(fill, asset, ignoreAuthoredRate) : null;
		if (duration !== null) return secondsToFrames(duration, frameRate);
	}

	return null;
}
