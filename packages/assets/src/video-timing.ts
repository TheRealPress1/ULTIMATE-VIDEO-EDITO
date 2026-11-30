/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How a video file times its frames, read from the container rather than
// estimated: the exact rate as a fraction (an MP4 at 24000/1001 says so in
// its timescale and frame durations, where a packet count over the clip's
// span only comes close), whether the frames are evenly spaced at all, and
// the timecode the file starts at.

import { EncodedPacketSink } from 'mediabunny';

import type { InputVideoTrack } from 'mediabunny';

/** A frame rate as a fraction, `num/den` frames a second. */
export type FrameFraction = { num: number; den: number };

/** The packet statistics mediabunny's `computePacketStats` gives, over every packet. */
export type PacketStats = { packetCount: number; averagePacketRate: number; averageBitrate: number };

export type FrameTiming = {
	/** The rate the frames are timed at, in lowest terms; for variable-rate footage, the rate most of its frames last. */
	rate: FrameFraction;
	/** Whether the frames last noticeably different lengths: a phone's or a screen recording's. */
	variable: boolean;
};

/**
 * The NTSC rates and the whole ones near them, for a rate the container can
 * only approximate (a WebM's 1 ms ticks give 23.976 frames of 41 and 42 ms).
 */
const NTSC_BASES = [24, 30, 48, 60, 120];
const SNAP_TOLERANCE = 5e-4;

/** Share of frames whose length may differ from the usual one before the footage counts as variable-rate. */
const VARIABLE_SHARE = 0.01;

function gcd(a: number, b: number): number {
	while (b) [a, b] = [b, a % b];
	return a;
}

function reduced(num: number, den: number): FrameFraction {
	const divisor = gcd(num, den);
	return { num: num / divisor, den: den / divisor };
}

/** An NTSC or whole rate `value` is within a hair of, or undefined. */
function nearNamedRate(value: number): FrameFraction | undefined {
	for (const base of NTSC_BASES) {
		const ntsc = (base * 1000) / 1001;
		if (Math.abs(value - ntsc) <= ntsc * SNAP_TOLERANCE) return { num: base * 1000, den: 1001 };
	}
	const whole = Math.round(value);
	return whole > 0 && Math.abs(value - whole) <= whole * SNAP_TOLERANCE ? { num: whole, den: 1 } : undefined;
}

/**
 * The rate of frames whose durations are `ticks` of a track timed in
 * `1/timeResolution` s, in decode order. Constant-rate footage in a container
 * that can time its frames exactly (an MP4 at 30000/1001 has a timescale of
 * 30000 and frames of 1001) gives the fraction itself; one whose ticks are
 * too coarse for the rate takes turns between two lengths a tick apart, and
 * gets the named rate its average is nearest (else the average as a
 * fraction of ticks). Footage whose frames last more than a tick apart in
 * more than 1% of them is variable-rate; its rate is the one most frames
 * last. The last frame is often cut short and is left out. Undefined when
 * the durations say nothing (none, or all zero).
 */
export function frameTiming(ticks: readonly number[], timeResolution: number): FrameTiming | undefined {
	const durations = (ticks.length > 2 ? ticks.slice(0, -1) : ticks).filter((tick) => tick > 0);
	if (!durations.length || !Number.isInteger(timeResolution) || timeResolution <= 0) return undefined;

	const counts = new Map<number, number>();
	for (const tick of durations) counts.set(tick, (counts.get(tick) ?? 0) + 1);
	let usual = durations[0]!;
	for (const [tick, count] of counts) if (count > counts.get(usual)! || (count === counts.get(usual)! && tick < usual)) usual = tick;

	const off = durations.filter((tick) => Math.abs(tick - usual) > 1).length;
	const variable = off >= 2 && off > durations.length * VARIABLE_SHARE;
	const alternating = durations.some((tick) => tick !== usual && Math.abs(tick - usual) <= 1);

	if (variable || !alternating) {
		// What the frames last is the rate: the container's own fraction, or
		// for variable-rate footage the rate it was recorded at, named.
		const exact = reduced(timeResolution, usual);
		return { rate: variable ? (nearNamedRate(exact.num / exact.den) ?? exact) : exact, variable };
	}

	// Two lengths a tick apart: the container rounds a rate it cannot spell.
	const evenly = durations.filter((tick) => Math.abs(tick - usual) <= 1);
	const total = evenly.reduce((sum, tick) => sum + tick, 0);
	return { rate: nearNamedRate((evenly.length * timeResolution) / total) ?? reduced(evenly.length * timeResolution, total), variable: false };
}

/**
 * One pass over a video track's packets (their metadata, not their bytes):
 * the statistics `computePacketStats` gives, to the same digits, and how
 * its frames are timed.
 */
export async function scanVideoTrack(track: InputVideoTrack): Promise<{ stats: PacketStats; timing: FrameTiming | undefined }> {
	const timeResolution = await track.getTimeResolution();
	const ticks: number[] = [];
	let startTimestamp = Infinity;
	let endTimestamp = -Infinity;
	let packetCount = 0;
	let totalPacketBytes = 0;

	for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
		startTimestamp = Math.min(startTimestamp, packet.timestamp);
		endTimestamp = Math.max(endTimestamp, packet.timestamp + packet.duration);
		packetCount++;
		totalPacketBytes += packet.byteLength;
		ticks.push(Math.round(packet.duration * timeResolution));
	}

	const span = endTimestamp - startTimestamp;
	return {
		stats: {
			packetCount,
			averagePacketRate: packetCount ? Number((packetCount / span).toPrecision(16)) : 0,
			averageBitrate: packetCount ? Number(((8 * totalPacketBytes) / span).toPrecision(16)) : 0,
		},
		timing: frameTiming(ticks, timeResolution),
	};
}

/** A fraction as a file writes it: `"24000/1001"`, `"25/1"`. */
export function fractionText(rate: FrameFraction): string {
	return `${rate.num}/${rate.den}`;
}
