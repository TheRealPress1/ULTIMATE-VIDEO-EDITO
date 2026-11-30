/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The project's timebase, as the user sets it: which rates the control
// offers, what a change would do to the clips already cut (each time stays
// the second it is and lands on the nearest frame of the new rate, so a clip
// shorter than a frame there would vanish), and the rate a new project takes
// from the first video put on it. The setting itself is the config's
// (project-config.ts), and the stage is put up again at it (editor.tsx).

import {
	AdjustmentLayer, Audio, Cache, Caption, Chars, Computed, Geometry, Group, Host, LoadRequest, Name, PendingSource, PlaybackRate,
	STANDARD_FRAME_RATES, Source, findGeometryAsset, frameRateLabel, frameRateOf, frameRateValue,
	getParentEntity, getSceneAncestor, isCaption, isScene, isText, parseFrameRate, sameFrameRate,
} from '@diffusionstudio/runtime';
import { assetName, basename } from '@diffusionstudio/assets';
import { parseSource, parseTime } from '@diffusionstudio/jsx';

import { stageSays } from './external-edit';
import { getEditHistory } from './history';
import { frameRateChanges } from './project-frame-rate';
import { getClipFallbackName } from './timeline/style';

import type { Asset, VideoAsset } from '@diffusionstudio/assets';
import type { Rational } from '@diffusionstudio/runtime';
import type { Time } from '@diffusionstudio/jsx';
import type { Entity, World } from 'koota';

/**
 * The rates the Timebase control offers: the eight an editor works at, and
 * the project's own when it is another (a 48 fps project, or one a 12.5 fps
 * clip set), so the control can show what the project is at.
 */
export function timebaseOptions(current: Rational): Rational[] {
	return STANDARD_FRAME_RATES.some((rate) => sameFrameRate(rate, current)) ? [...STANDARD_FRAME_RATES] : [...STANDARD_FRAME_RATES, current];
}

/** A rate as the control names it: `23.976 fps`. */
export function timebaseLabel(rate: Rational): string {
	return `${frameRateLabel(rate)} fps`;
}

/**
 * The project's clips: every shape, text, media, group and sequence under a
 * scene, the rows a timeline shows. A scene is not one, and neither are the
 * paints, keyframes and markers that belong to them.
 */
export function projectClips(world: World): Entity[] {
	const clips: Entity[] = [];
	for (const entity of world.query(Host)) {
		if (isScene(entity) || getSceneAncestor(entity) === null) continue;
		if (entity.has(Geometry) || entity.has(Group) || entity.has(AdjustmentLayer) || entity.has(Audio) || entity.has(Caption)) clips.push(entity);
	}
	return clips;
}

/** A time the element authors, in seconds at `fps` (a frame count, "12f", counts at the rate it is read at). */
function authoredSeconds(entity: Entity, name: 'start' | 'end' | 'sourceIn' | 'sourceOut', fps: number): number | undefined {
	const value = entity.get(Host)?.props[name];
	return typeof value === 'number' || typeof value === 'string' ? parseTime(value as Time | string, fps) : undefined;
}

/**
 * How many frames `clip` spans at `rate`, from the times it authors: the
 * document turns each second into the nearest frame of the rate as it sets
 * the prop, so a clip from `start` to `end` lasts `round(end x rate) -
 * round(start x rate)` frames wherever its parent puts it, and a source window
 * caps that the same way. A clip that authors neither keeps the length its
 * media or children give it, which a rate does not shorten by a frame;
 * undefined then.
 */
export function clipFramesAt(clip: Entity, rate: Rational): number | undefined {
	const fps = frameRateValue(rate);
	const frame = (seconds: number) => Math.round((seconds * rate.num) / rate.den);
	const playbackRate = clip.get(PlaybackRate)?.value || 1;

	const start = authoredSeconds(clip, 'start', fps) ?? 0;
	const end = authoredSeconds(clip, 'end', fps);
	const sourceIn = authoredSeconds(clip, 'sourceIn', fps) ?? 0;
	const sourceOut = authoredSeconds(clip, 'sourceOut', fps);

	const spans: number[] = [];
	if (end !== undefined) spans.push(frame(end) - frame(start));
	if (sourceOut !== undefined) spans.push(Math.round((frame(sourceOut) - frame(sourceIn)) / playbackRate));
	return spans.length ? Math.max(0, Math.min(...spans)) : undefined;
}

export type TimebasePlan = {
	/** The project's clips: with any, the change asks first. */
	clips: number;
	/** Clips a frame or more long now that would be none at the new rate. */
	collapsing: Entity[];
	/** Clips with a time written in frames, theirs or an animation's or keyframe's in them: those keep their count, so they move. */
	framed: Entity[];
};

/** The props that hold a time, which a frame count ("45f") can spell. */
const TIME_PROPS = ['start', 'end', 'sourceIn', 'sourceOut', 'duration', 'delay', 'time'] as const;
const FRAME_COUNT = /^\s*-?\d+(?:\.\d+)?f\s*$/i;

/** Whether `entity` writes one of its times as a frame count, a transition's length among them. */
function timedInFrames(entity: Entity): boolean {
	const props = entity.get(Host)?.props ?? {};
	const counted = (value: unknown) => typeof value === 'string' && FRAME_COUNT.test(value);
	const transition = props.transition as { duration?: unknown } | undefined;
	return TIME_PROPS.some((name) => counted(props[name])) || (typeof transition === 'object' && counted(transition?.duration));
}

/**
 * The clips whose timing a change of rate moves: the document counts a time
 * written in frames at the rate it is read at, so "45f" stays 45 frames and
 * is 1.875 s at 24 where it was 1.5 s at 30. Each named once, in the order
 * the stage holds them, for what in them is timed so (an animation, a
 * keyframe) as much as for their own in and out.
 */
export function clipsTimedInFrames(world: World, clips: readonly Entity[] = projectClips(world)): Entity[] {
	const owners = new Set(clips);
	const framed = new Set<Entity>();
	for (const entity of world.query(Host)) {
		if (!timedInFrames(entity)) continue;
		let owner: Entity | null = entity;
		while (owner !== null && !owners.has(owner)) owner = getParentEntity(owner);
		if (owner) framed.add(owner);
	}
	return clips.filter((clip) => framed.has(clip));
}

/**
 * What putting the project at `rate` would do. Each time written in seconds
 * is the second it is, and lands on the nearest frame of the new rate, so it
 * moves by no more than half a frame; one written in frames keeps its count,
 * and moves with the rate. A clip shorter than a frame there could land its
 * in and out on the same one and vanish, and the change is not made while
 * one would.
 */
export function planTimebaseChange(world: World, rate: Rational): TimebasePlan {
	const clips = projectClips(world);
	if (sameFrameRate(rate, frameRateOf(world))) return { clips: clips.length, collapsing: [], framed: [] };

	const collapsing = clips.filter((clip) => {
		const now = clip.get(Computed)?.duration ?? 0;
		const then = clipFramesAt(clip, rate);
		return now >= 1 && then !== undefined && then < 1;
	});
	return { clips: clips.length, collapsing, framed: clipsTimedInFrames(world, clips) };
}

/**
 * What picking `rate` in the Timebase control leads to: nothing when it is
 * the project's already; straight to it when nothing is cut yet; a question
 * first when clips will snap to the new frames; and a refusal, naming them,
 * when a clip would vanish.
 */
export type TimebaseStep =
	| { kind: 'none' }
	| { kind: 'apply' }
	| { kind: 'confirm'; clips: number; framed: Entity[] }
	| { kind: 'refuse'; collapsing: Entity[] };

export function timebaseStep(world: World, rate: Rational): TimebaseStep {
	if (sameFrameRate(rate, frameRateOf(world))) return { kind: 'none' };
	const plan = planTimebaseChange(world, rate);
	if (plan.collapsing.length) return { kind: 'refuse', collapsing: plan.collapsing };
	return plan.clips ? { kind: 'confirm', clips: plan.clips, framed: plan.framed } : { kind: 'apply' };
}

/** The id the element of `clip` was written with (`id="hero"`); undefined for one known only by its place in the file. */
function clipId(clip: Entity): string | undefined {
	const locator = parseSource(clip.get(Source)?.value ?? '')?.locator;
	return typeof locator === 'string' ? locator : undefined;
}

/** The file a clip shows, by name: its media's, or a fill's (a `<rect>` showing a `<videoPaint>`), found or still being found. */
function mediaFileName(world: World, clip: Entity): string | undefined {
	const asset = findGeometryAsset(world, clip);
	if (asset) return assetName(asset);
	for (const entity of [clip, ...(clip.get(Cache)?.fills ?? [])]) {
		const src = entity.get(Host)?.props.src;
		if (typeof src === 'string' && basename(src)) return basename(src);
	}
	return undefined;
}

/** A title's words, cut short, for a text clip that has no name. */
const MAX_TEXT_NAME = 32;

/**
 * What a clip is called in a message, by what tells it apart for a person:
 * its name, else the file it shows, else a title's words, else its id. Most
 * clips are never named, and what they are ("video") is what the message is
 * about already, so naming them by it says nothing.
 */
export function clipName(world: World, clip: Entity): string {
	const name = clip.get(Name)?.value;
	if (name) return name;
	const file = mediaFileName(world, clip);
	if (file) return file;
	// A caption's text is the word it is on, which changes as it plays.
	const text = isText(clip) && !isCaption(clip) ? clip.get(Chars)?.value.trim() : undefined;
	if (text) return `“${text.length > MAX_TEXT_NAME ? `${text.slice(0, MAX_TEXT_NAME - 1).trimEnd()}…` : text}”`;
	return clipId(clip) ?? getClipFallbackName(world, clip);
}

/**
 * Up to three names and how many more: `Flash, Title and 2 more`. Pieces of
 * one file read the same, as a razor's do, so those also say their ids.
 */
export function listClipNames(world: World, clips: readonly Entity[]): string {
	const shown = clips.slice(0, 3);
	const plain = shown.map((clip) => clipName(world, clip));
	const names = plain.map((name, index) => {
		const id = clipId(shown[index]!);
		const repeated = plain.indexOf(name) !== plain.lastIndexOf(name);
		return repeated && id && id !== name ? `${name} (${id})` : name;
	});
	const more = clips.length - names.length;
	if (more > 0) return `${names.join(', ')} and ${more} more`;
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/**
 * What the confirmation says a change of rate does to the cut: a time in
 * seconds keeps its place, and the clips timed in frames are named, since
 * they keep their count instead and so move.
 */
export function timebaseChangeNote(world: World, framed: readonly Entity[]): string {
	const seconds = 'Cuts snap to the nearest frame at the new rate. Times written in seconds keep their place, so changing back puts them where they were.';
	if (!framed.length) return seconds;
	const one = framed.length === 1;
	return `${seconds} ${listClipNames(world, framed)} ${one ? 'is' : 'are'} timed in frames ("45f"), which keep their count rather than their place, so ${one ? 'it moves' : 'they move'} with the rate.`;
}

/** How far a video's rate may sit from a standard one and still be taken for it: 0.1%. */
const ADOPT_TOLERANCE = 1e-3;

/** The standard rate nearest `value`, when it is within 0.1% of it. */
export function nearestStandardRate(value: number): Rational | undefined {
	let nearest: Rational | undefined;
	let distance = Infinity;
	for (const rate of STANDARD_FRAME_RATES) {
		const standard = frameRateValue(rate);
		const off = Math.abs(value - standard) / standard;
		if (off < distance) [nearest, distance] = [rate, off];
	}
	return distance <= ADOPT_TOLERANCE ? nearest : undefined;
}

/**
 * The timeline rate a video asks for: the standard rate its frames are timed
 * at (within 0.1%), else the exact fraction its container times them at
 * (a 48 or 12.5 fps clip). A clip probed before the fraction was recorded has
 * only its averaged rate, which says a standard rate or nothing: an average
 * is no grid to cut on.
 */
export function adoptionRateOf(asset: Asset): Rational | undefined {
	if (asset.type !== 'VIDEO') return undefined;
	const exact = parseFrameRate((asset as VideoAsset).frameRateFraction);
	return nearestStandardRate(exact ? frameRateValue(exact) : asset.frameRate) ?? exact;
}

export type Adoption = { rate: Rational; clip: Entity; name: string };

/**
 * The first video on the stage that asks for a rate other than `current`:
 * the earliest by its start, as the one a cut begins with. Undefined when no
 * video asks for one.
 */
export function videoAdoption(world: World, clips: readonly Entity[], current: Rational): Adoption | undefined {
	const videos = clips
		.map((clip) => ({ clip, asset: findGeometryAsset(world, clip) }))
		.filter((entry): entry is { clip: Entity; asset: Asset } => entry.asset?.type === 'VIDEO')
		.sort((a, b) => (a.clip.get(Computed)?.start ?? 0) - (b.clip.get(Computed)?.start ?? 0));
	const first = videos[0];
	const rate = first && adoptionRateOf(first.asset);
	if (!first || !rate || sameFrameRate(rate, current)) return undefined;
	return { rate, clip: first.clip, name: clipName(world, first.clip) };
}

/**
 * Whether the undo history outlives putting `code` up at `rate` in place of
 * the stage in `world`. A mount from the file usually starts the history
 * over, but a new rate alone, over a stage that says what `code` says, puts
 * the same elements up again under the same stamps, which are what the
 * history names them by: the drop that set a new project's rate can still be
 * undone at it.
 */
export function retimeKeepsHistory(world: World, code: string, rate: Rational): boolean {
	return frameRateChanges(world, rate) && stageSays(world, code);
}

/**
 * Whether the media `clip` shows is still being found: a src the library has
 * yet to resolve (a file still being imported, an absolute path being
 * probed), on the clip or on a fill (a `<rect>` shows its `<videoPaint>`'s).
 * Until it is found nothing says whether the clip is a video, or at what rate.
 */
export function awaitingMedia(world: World, clip: Entity): boolean {
	if (findGeometryAsset(world, clip)) return false;
	return [clip, ...(clip.get(Cache)?.fills ?? [])].some((entity) => entity.has(LoadRequest) || entity.has(PendingSource));
}

/**
 * Calls `listener` each time a src the library was resolving is found, or
 * fails to be: when a clip that was awaiting its media can say what it is.
 * Returns the unsubscribe.
 */
export function onMediaSettled(world: World, listener: () => void): () => void {
	return world.onRemove(PendingSource, () => listener());
}

/** What the adoption asks of the project whose rate it sets: the config, in the editor. */
export interface AdoptingProject {
	/** Whether the project names a frame rate, even one it cannot read. */
	rateSet(): boolean;
	/** The rate it plays at. */
	rate(): Rational;
	/** Sets the rate the first video asks for, and says so. */
	adopt(adoption: Adoption): void;
	/** Sets the rate without a word, or with null names none again: a redo or an undo of the adoption. */
	setRate(rate: Rational | null): Promise<void>;
}

/**
 * Sets a new project's rate from the first video put on it, once. Armed when
 * the project opens with no clips and no rate of its own. The first time the
 * stage then has clips, and each knows what it shows, the first video among
 * them (if any) says the rate, and it disarms, as it does once the project
 * names a rate: anything already cut is the user's to retime, with the
 * Timebase control. The rate goes in the undo step that put the video on, so
 * undoing the drop leaves the project as new as it was, rate and all.
 */
export class FrameRateAdoption {
	private armed = false;
	private opened = false;

	public constructor(private readonly project: AdoptingProject) {}

	/**
	 * A mount of the project. The first, as it opens, arms the adoption when
	 * the stage has nothing on it and the project names no rate. A later one
	 * puts a new stage up in place of the last (a file edit that could not be
	 * made in place, as the first scene an agent writes into a new project
	 * cannot): that is a change like any other.
	 */
	public mounted(world: World): void {
		if (this.opened) {
			this.changed(world);
			return;
		}
		this.opened = true;
		this.armed = !this.project.rateSet() && projectClips(world).length === 0;
	}

	/** The stage changed: by a hand edit, a file edit, or a clip's media being found. */
	public changed(world: World): void {
		if (!this.armed) return;
		if (this.project.rateSet()) {
			this.armed = false;
			return;
		}
		const clips = projectClips(world);
		// Nothing to go by yet: no clip, or one that cannot say yet whether it is a video.
		if (!clips.length || clips.some((clip) => awaitingMedia(world, clip))) return;
		this.armed = false;
		const adoption = videoAdoption(world, clips, frameRateOf(world));
		if (!adoption) return;
		this.project.adopt(adoption);
		this.undoable(world, adoption);
	}

	/** Puts the rate in the step that put its video on, where one did: a drop, or an agent's edit made in place. */
	private undoable(world: World, { rate, clip }: Adoption): void {
		const source = clip.get(Source)?.value;
		if (!source) return;
		getEditHistory(world).attach(source, {
			key: 'frame-rate',
			undo: () => {
				// Only the rate the video set is taken back: one picked since is the user's.
				if (!this.project.rateSet() || !sameFrameRate(this.project.rate(), rate)) return;
				void this.project.setRate(null).then(
					() => { this.armed = true; },
					(error: unknown) => console.error('[projects] could not take the frame rate back:', error));
			},
			redo: () => {
				this.armed = false;
				if (this.project.rateSet()) return;
				void this.project.setRate(rate).catch((error: unknown) => console.error('[projects] could not set the frame rate again:', error));
			},
		});
	}
}
