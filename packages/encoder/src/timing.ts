/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The arithmetic of an export's clock, apart from the encoder so it can be
// checked without a browser: how many frames and samples a span of the scene
// makes, when each frame starts, and what the muxer is told about the rate.

import type { VideoTrackMetadata } from 'mediabunny';

/**
 * Below this a span is whole. A span is a difference of frame positions, and
 * one placed in seconds (an audio window) carries float noise either side of
 * the frame it means.
 */
const FRAME_EPSILON = 1e-6;

/**
 * Below this a sample count is whole. Spans times sample rates over rates
 * like 30000/1001 land a hair either side of an integer: 10 frames at 48 kHz
 * are 16016 samples, and the float product reads 16016.000000000002.
 */
const SAMPLE_EPSILON = 1e-6;

/**
 * How many frames an export of `span` frames writes: each frame that starts
 * inside it, the last one included. Counted in frames: the span's length in
 * seconds is rounded to the microsecond, and its floor times the rate came out
 * one frame short on about a third of lengths (31 frames at 30 fps encoded
 * 30). A span that is not whole gets the frame its end falls in.
 */
export function exportFrameCount(span: number): number {
	return Math.max(0, Math.ceil(span - FRAME_EPSILON));
}

/**
 * How many audio samples an export of `span` frames at `frameRate` holds: as
 * many as the picture lasts, rounded up to the sample that covers its end, so
 * the sound ends with the last frame rather than a frame after it.
 */
export function exportSampleCount(span: number, frameRate: number, sampleRate: number): number {
	return Math.max(0, Math.ceil((span * sampleRate) / frameRate - SAMPLE_EPSILON));
}

/** When frame `frame` of an export starts, in seconds from its first frame. */
export function frameTimestamp(frame: number, frameRate: number): number {
	return frame * (1 / frameRate);
}

/**
 * What the muxer is told about the video track. Without a rate an MP4 times
 * its frames in 1/57600 s, which no NTSC frame is a whole number of: at
 * 30000/1001 the frames came out 1922 and 1921 ticks long by turns, a cadence
 * players and editors read as a variable frame rate. With it the track keeps
 * the rate's own timescale (30000 ticks a second, 1001 a frame) and every
 * frame lasts the same; WebM snaps its timestamps to the rate and records it.
 */
export function videoTrackMetadata(frameRate: number): VideoTrackMetadata {
	return { frameRate };
}

/**
 * The first `count` samples of each channel of a planar chunk. The audio graph
 * renders in quanta of 128 samples, so its last quantum runs past the end of
 * the export; cut there, the sound is as long as the picture.
 */
export function leadingSamples(planar: Float32Array, channels: number, count: number): Float32Array {
	const length = planar.length / channels;
	if (count >= length) return planar;

	const keep = Math.max(0, count);
	const kept = new Float32Array(keep * channels);
	for (let channel = 0; channel < channels; channel++) {
		kept.set(planar.subarray(channel * length, channel * length + keep), channel * keep);
	}
	return kept;
}
