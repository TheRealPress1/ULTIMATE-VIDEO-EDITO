/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The dropped-frame meter beside Fit in the monitor bar, as Premiere has one.
// Over the current playback it counts the frames that went up late (a
// neighbour, or the picture before, stood in while a decoder caught up) and
// the frames skipped outright (a tick came so late that the playhead jumped
// past them), with how long the decoders took to hand frames back. It counts
// at 1× only, since shuttling skips frames on purpose, keeps a playback's
// start-up off the light (see `STARTUP_MS`), and paused it keeps the last
// playback's count without drawing attention to it. The engine feeds it
// once a frame (create-engine.ts); the runtime's preview buffers say what
// they painted (`takePreviewPaints`).

/** What one tick of the engine loop did, as far as the meter is concerned. */
export type PlaybackMeterTick = {
	/** Whether the active scene is playing after the tick, and at what speed. */
	playing: boolean;
	speed: number;
	/** The composition frame its playhead is on. */
	frame: number;
	fps: number;
	/** Wall time since the previous tick, in milliseconds. */
	deltaMs: number;
	/** Whether a video paint of the tick showed another picture than the frame its clip asked for. */
	late: boolean;
	/** How long the preview's decoders took for the frames they handed back during the tick, in milliseconds. */
	decodeMs: readonly number[];
};

export type PlaybackMeter = {
	/** `idle` before the first playback; then `playing`, or `paused` with the last playback's count. */
	state: 'idle' | 'playing' | 'paused';
	/** Frames the playhead reached during the playback. */
	frames: number;
	/** Of those, the ones whose first picture was not their own. */
	late: number;
	/** Of those, the ones never painted at all. */
	skipped: number;
	/** Frames skipped while the playback started up: named in the tooltip, kept off the light. */
	startupSkipped: number;
	/** The playback's decode times, the latest last, at most `DECODE_WINDOW` of them. */
	decodeMs: number[];
	/** The frame the playhead was on at the previous tick, -1 for none. */
	lastFrame: number;
	/** Wall time since the playback started, or last jumped once caught up, in milliseconds. */
	elapsedMs: number;
	/** Whether the playback is still starting up: no frame of it has gone up on time yet, and until `STARTUP_MS` its lateness and skips are kept off the light. */
	startingUp: boolean;
};

/** Decode times the tooltip summarizes: the last ten seconds or so of a 30 fps playback. */
const DECODE_WINDOW = 300;

export const IDLE_PLAYBACK_METER: PlaybackMeter = { state: 'idle', frames: 0, late: 0, skipped: 0, startupSkipped: 0, decodeMs: [], lastFrame: -1, elapsedMs: 0, startingUp: false };

/**
 * How long a playback may take to start up before its late or skipped frames count.
 * At Play the preview's decoders are where the paused picture left them, and
 * have to get ahead of a playhead that is already moving on; until they do,
 * the picture before stands in. That is not the machine falling behind, and
 * a light that went amber on every Play would say nothing, so lateness
 * counts from the first frame shown on time: the decoders have caught up
 * then, and a frame late after it is one they lost. A playback whose
 * decoders never catch up must still warn, so the wait ends here whatever
 * happens: four times the quarter second (about 7 frames at 30 fps) a
 * start-up took in the lab, room for long-GOP camera footage that decodes
 * further from its keyframe, and still within a second of Play. Frames
 * skipped in that window stay off the light too: the first paint from a
 * video's tile atlas can hold the main thread for a tick, long enough to
 * jump a frame or two, which a Play pays once and which says nothing about
 * keeping up. The tooltip names them apart, so a slow first paint still
 * shows.
 */
const STARTUP_MS = 1000;

/**
 * The meter after `tick`. A playback starts the count again; a tick that
 * moves the playhead on by more frames than the time since the last one
 * explains (a seek, a loop back to the start) is a jump, not a skip, and
 * once the decoders have caught up it starts them up again just as Play does.
 */
export function stepPlaybackMeter(meter: PlaybackMeter, tick: PlaybackMeterTick): PlaybackMeter {
	if (!tick.playing) {
		return meter.state === 'playing' ? { ...meter, state: 'paused', lastFrame: -1 } : meter;
	}

	if (meter.state !== 'playing') {
		return { state: 'playing', frames: 0, late: 0, skipped: 0, startupSkipped: 0, decodeMs: [], lastFrame: tick.frame, elapsedMs: 0, startingUp: true };
	}

	const decodeMs = tick.decodeMs.length ? [...meter.decodeMs, ...tick.decodeMs].slice(-DECODE_WINDOW) : meter.decodeMs;
	const next = { ...meter, decodeMs, lastFrame: tick.frame, elapsedMs: meter.elapsedMs + Math.max(0, tick.deltaMs) };
	if (tick.speed !== 1 || meter.lastFrame < 0) return next;

	const gap = tick.frame - meter.lastFrame;
	const explained = Math.ceil((Math.max(0, tick.deltaMs) / 1000) * tick.fps) + 1;
	// Decoders that never caught up gain no new wait from a jump, or a loop
	// shorter than the wait would keep a struggling playback green for good.
	if (gap < 0 || gap > explained) return meter.startingUp ? next : { ...next, elapsedMs: 0, startingUp: true };
	if (gap === 0) return next;

	// The frames jumped were passed over while the playback was still
	// starting up, even when the one the tick shows is the first on time.
	const startUp = meter.startingUp && next.elapsedMs < STARTUP_MS;
	const skipped = gap - 1;
	return {
		...next,
		startingUp: meter.startingUp && tick.late,
		frames: meter.frames + gap,
		skipped: meter.skipped + (startUp ? 0 : skipped),
		startupSkipped: meter.startupSkipped + (startUp ? skipped : 0),
		late: meter.late + (tick.late && !startUp ? 1 : 0),
	};
}

/** The meter as the monitor bar draws it. */
export type PlaybackMeterReading = {
	/** `quiet` before a playback and while paused; while playing, `ok` or `warn`. */
	tone: 'quiet' | 'ok' | 'warn';
	/** Frames late or skipped, shown beside the light; 0 shows none. */
	count: number;
	tooltip: string;
};

export const IDLE_PLAYBACK_METER_READING: PlaybackMeterReading = describePlaybackMeter(IDLE_PLAYBACK_METER);

export function describePlaybackMeter(meter: PlaybackMeter): PlaybackMeterReading {
	if (meter.state === 'idle') {
		return { tone: 'quiet', count: 0, tooltip: 'Dropped frames: counts the frames shown late or skipped while playing' };
	}

	const count = meter.late + meter.skipped;
	const which = meter.state === 'playing' ? 'This playback' : 'Last playback';
	const frames = `${meter.frames} ${meter.frames === 1 ? 'frame' : 'frames'}`;
	const problems = count === 0
		? 'none late or skipped'
		: [meter.late && `${meter.late} shown late`, meter.skipped && `${meter.skipped} skipped`].filter(Boolean).join(', ');
	const lines = [`${which}: ${frames}, ${problems}`];
	if (meter.startupSkipped) lines.push(`Start-up: ${meter.startupSkipped} ${meter.startupSkipped === 1 ? 'frame' : 'frames'} skipped`);

	const decode = decodeSummary(meter.decodeMs);
	if (decode) lines.push(`Decoding: ${decode}`);

	return { tone: meter.state === 'paused' ? 'quiet' : count === 0 ? 'ok' : 'warn', count, tooltip: lines.join('\n') };
}

/** The median and 95th percentile of the decode times, nearest rank; null for none. */
function decodeSummary(times: readonly number[]): string | null {
	if (!times.length) return null;
	const sorted = [...times].sort((a, b) => a - b);
	const rank = (share: number) => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!;
	return `${Math.round(rank(0.5))} ms median, ${Math.round(rank(0.95))} ms at the 95th percentile`;
}

/** How often the tooltip's running numbers are put up while nothing on the light itself changes. */
const READING_REFRESH_MS = 500;

/**
 * Whether the monitor bar is to get `next` in place of `shown`: at once when
 * the light or its count changes, and at most twice a second for the
 * tooltip's numbers, which move every frame of a playback.
 */
export function shouldPublishReading(shown: PlaybackMeterReading, next: PlaybackMeterReading, sinceShownMs: number): boolean {
	if (shown.tone !== next.tone || shown.count !== next.count) return true;
	return shown.tooltip !== next.tooltip && sinceShownMs >= READING_REFRESH_MS;
}
