import { describe, expect, it } from 'vitest';

import { IDLE_PLAYBACK_METER, IDLE_PLAYBACK_METER_READING, describePlaybackMeter, shouldPublishReading, stepPlaybackMeter } from './playback-meter';

import type { PlaybackMeter, PlaybackMeterTick } from './playback-meter';

const tick = (frame: number, overrides: Partial<PlaybackMeterTick> = {}): PlaybackMeterTick => ({
	playing: true, speed: 1, frame, fps: 30, deltaMs: 1000 / 60, late: false, decodeMs: [], ...overrides,
});

/** The meter after a run of ticks from rest. */
const run = (ticks: PlaybackMeterTick[], meter: PlaybackMeter = IDLE_PLAYBACK_METER) => ticks.reduce(stepPlaybackMeter, meter);

/** A 60 Hz display playing a 30 fps scene from `from`: two ticks a frame. */
const smooth = (from: number, frames: number, overrides: Partial<PlaybackMeterTick> = {}) =>
	Array.from({ length: frames * 2 }, (_, index) => tick(from + Math.floor((index + 1) / 2), overrides));

/** The same, with the first picture of each frame `late` says late: the tick that moves the playhead on to it. */
const playing = (from: number, frames: number, late: (frame: number) => boolean) =>
	smooth(from, frames).map((step, index) => (index % 2 === 1 && late(step.frame) ? { ...step, late: true } : step));

describe('the dropped-frame meter', () => {
	it('counts nothing on a playback that keeps up', () => {
		const meter = run([tick(0), ...smooth(0, 90)]);
		expect(meter).toMatchObject({ state: 'playing', frames: 90, late: 0, skipped: 0 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'ok', count: 0 });
	});

	it('counts the frames a late tick jumped as skipped', () => {
		// A 100 ms stall at 30 fps: the playhead moves on three frames at once, two of which never went up.
		const meter = run([tick(0), tick(1), tick(4, { deltaMs: 100 }), tick(5)]);
		expect(meter).toMatchObject({ frames: 5, skipped: 2, late: 0 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'warn', count: 2 });
	});

	it('counts a frame whose first picture was not its own as late, once', () => {
		// Frame 2 goes up late, then its own picture lands while it is still on screen; frame 3 is on time.
		const meter = run([tick(0), tick(1), tick(2, { late: true }), tick(2), tick(3)]);
		expect(meter).toMatchObject({ frames: 3, late: 1, skipped: 0 });
	});

	it('takes a seek or a loop during a playback for a jump, not for skipped frames', () => {
		const meter = run([tick(0), tick(1), tick(240), tick(241), tick(0), tick(1)]);
		expect(meter).toMatchObject({ frames: 3, skipped: 0, late: 0 });
	});

	it('does not count while shuttling, which skips frames on purpose', () => {
		const meter = run([tick(0), tick(8, { speed: 8, deltaMs: 33 }), tick(16, { speed: 8, deltaMs: 33, late: true }), tick(17)]);
		expect(meter).toMatchObject({ frames: 1, skipped: 0, late: 0 });
	});

	it('keeps the last playback quietly while paused, and starts again on the next', () => {
		const played = run([tick(0), tick(1), tick(4, { deltaMs: 100 })]);
		const paused = run([tick(4, { playing: false }), tick(4, { playing: false })], played);
		expect(paused).toMatchObject({ state: 'paused', frames: 4, skipped: 2 });
		expect(describePlaybackMeter(paused)).toMatchObject({ tone: 'quiet', count: 2 });
		expect(describePlaybackMeter(paused).tooltip).toContain('Last playback: 4 frames, 2 skipped');

		const again = run([tick(4), tick(5)], paused);
		expect(again).toMatchObject({ state: 'playing', frames: 1, skipped: 0, late: 0 });
	});

	it('leaves out the frames shown late while a playback starts up, as on every Play in the lab', () => {
		// About a quarter second of the picture before standing in, then every frame on time.
		const meter = run([tick(0), ...playing(0, 90, (frame) => frame <= 7)]);
		expect(meter).toMatchObject({ frames: 90, late: 0, skipped: 0 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'ok', count: 0 });
	});

	it('counts the frames late once the playback has caught up', () => {
		// Caught up at frame 6, then behind again from 15 to 24, within the first second.
		const meter = run([tick(0), ...playing(0, 90, (frame) => frame <= 5 || (frame >= 15 && frame <= 24))]);
		expect(meter).toMatchObject({ frames: 90, late: 10, skipped: 0 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'warn', count: 10 });
	});

	it('warns about a playback that never catches up, a second after Play', () => {
		const ticks = [tick(0), ...playing(0, 90, () => true)];
		// Two ticks a frame at 60 Hz: frame 29 is up at 967 ms, frame 31 at 1033.
		expect(run(ticks.slice(0, 59))).toMatchObject({ frames: 29, late: 0 });
		const meter = run(ticks);
		expect(meter.late).toBeGreaterThanOrEqual(60);
		expect(meter.late).toBeLessThanOrEqual(61);
		expect(describePlaybackMeter(meter).tone).toBe('warn');
	});

	it('keeps the frames skipped while a playback starts up off the light, and names them in its tooltip', () => {
		// The first frames late while the decoders catch up, then one long task
		// (the first paint from a tile atlas) jumps two frames, and every frame
		// from there on is on time, the one after the jump first.
		const meter = run([tick(0), tick(1, { late: true }), tick(2, { late: true }), tick(5, { deltaMs: 94 }), ...smooth(5, 85)]);
		expect(meter).toMatchObject({ frames: 90, late: 0, skipped: 0, startupSkipped: 2 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'ok', count: 0 });
		expect(describePlaybackMeter(meter).tooltip).toBe('This playback: 90 frames, none late or skipped\nStart-up: 2 frames skipped');

		const paused = run([tick(90, { playing: false })], run([tick(0), tick(2, { deltaMs: 60 }), ...smooth(2, 28)]));
		expect(describePlaybackMeter(paused)).toMatchObject({ tone: 'quiet', count: 0 });
		expect(describePlaybackMeter(paused).tooltip).toBe('Last playback: 30 frames, none late or skipped\nStart-up: 1 frame skipped');
	});

	it('counts the frames skipped once the playback has caught up', () => {
		const meter = run([tick(0), ...smooth(0, 10), tick(13, { deltaMs: 94 }), ...smooth(13, 20)]);
		expect(meter).toMatchObject({ frames: 33, late: 0, skipped: 2, startupSkipped: 0 });
		expect(describePlaybackMeter(meter)).toMatchObject({ tone: 'warn', count: 2 });
		expect(describePlaybackMeter(meter).tooltip).not.toContain('Start-up');
	});

	it('keeps the frames skipped as a loop starts up again off the light, as after Play', () => {
		const meter = run([tick(0), ...playing(0, 60, () => false), tick(0), tick(1, { late: true }), tick(4, { deltaMs: 94 }), ...smooth(4, 26)]);
		expect(meter).toMatchObject({ frames: 90, late: 0, skipped: 0, startupSkipped: 2 });
		expect(describePlaybackMeter(meter).tone).toBe('ok');
	});

	it('warns about a playback that never catches up and skips, a second after Play', () => {
		// Ticks 60 ms apart, each two frames on: one skipped every tick, every frame late.
		const ticks = [tick(0), ...Array.from({ length: 45 }, (_, index) => tick(2 * (index + 1), { deltaMs: 60, late: true }))];
		// The 16th tick is at 960 ms, the 17th at 1020.
		expect(describePlaybackMeter(run(ticks.slice(0, 17))).tone).toBe('ok');
		expect(run(ticks.slice(0, 18))).toMatchObject({ skipped: 1, late: 1, startupSkipped: 16 });
		expect(describePlaybackMeter(run(ticks.slice(0, 18))).tone).toBe('warn');
		expect(run(ticks)).toMatchObject({ frames: 90, skipped: 29, late: 29, startupSkipped: 16 });
	});

	it('warns about a playback that never catches up and skips, looping a work area shorter than the wait', () => {
		// 0 to 14 played six times over with every frame late, and a long task
		// jumping 5 and 6 in each pass: the passes after the first second count.
		const pass = () => [...playing(0, 4, () => true), tick(7, { deltaMs: 94, late: true }), ...playing(7, 7, () => true)];
		const loop = () => [tick(0, { late: true }), ...pass()];
		const ticks = [tick(0), ...pass(), ...Array.from({ length: 5 }, loop).flat()];
		const meter = run(ticks);
		expect(meter.frames).toBe(84);
		expect(meter).toMatchObject({ skipped: 8, startupSkipped: 4 });
		expect(describePlaybackMeter(meter).tone).toBe('warn');
		// Amber from the first frame after the second.
		let elapsed = 0;
		let amber: number | undefined;
		ticks.reduce((current, step, index) => {
			const next = stepPlaybackMeter(current, step);
			if (index) elapsed += step.deltaMs;
			if (amber === undefined && describePlaybackMeter(next).tone === 'warn') amber = elapsed;
			return next;
		}, IDLE_PLAYBACK_METER);
		expect(amber).toBeGreaterThanOrEqual(1000);
		expect(amber).toBeLessThan(1000 + 100);
	});

	it('starts up again after a loop back to the start, as after Play', () => {
		const meter = run([tick(0), ...playing(0, 60, () => false), tick(0), ...playing(0, 30, (frame) => frame <= 6)]);
		expect(meter).toMatchObject({ frames: 90, late: 0, skipped: 0 });
	});

	it('warns about a playback that never catches up, looping a work area shorter than the wait', () => {
		// Half a second, 0 to 14, played six times over with every frame late:
		// all but the 28 or so that went up in the first second count.
		const loop = () => [tick(0, { late: true }), ...playing(0, 14, () => true)];
		const meter = run([tick(0), ...playing(0, 14, () => true), ...Array.from({ length: 5 }, loop).flat()]);
		expect(meter.frames).toBe(84);
		expect(meter.late).toBeGreaterThanOrEqual(55);
		expect(meter.late).toBeLessThanOrEqual(56);
		expect(describePlaybackMeter(meter).tone).toBe('warn');
	});

	it('is quiet before the first playback', () => {
		expect(run([tick(0, { playing: false })])).toBe(IDLE_PLAYBACK_METER);
		expect(IDLE_PLAYBACK_METER_READING).toMatchObject({ tone: 'quiet', count: 0 });
		expect(IDLE_PLAYBACK_METER_READING.tooltip).toContain('late or skipped while playing');
	});

	it('names the decode times of the playback in its tooltip', () => {
		const times = Array.from({ length: 100 }, (_, index) => index + 1);
		const meter = run([tick(0), tick(1, { decodeMs: times.slice(0, 50) }), tick(2, { late: true, decodeMs: times.slice(50) })]);
		expect(describePlaybackMeter(meter).tooltip).toBe('This playback: 2 frames, 1 shown late\nDecoding: 50 ms median, 95 ms at the 95th percentile');
	});

	it('keeps only the latest decode times of a long playback', () => {
		const slow = Array.from({ length: 300 }, () => 80);
		const fast = Array.from({ length: 300 }, () => 4);
		const meter = run([tick(0), tick(1, { decodeMs: slow }), tick(2, { decodeMs: fast })]);
		expect(meter.decodeMs).toHaveLength(300);
		expect(describePlaybackMeter(meter).tooltip).toContain('4 ms median, 4 ms at the 95th percentile');
	});
});

describe('putting the light up', () => {
	const ok = { tone: 'ok' as const, count: 0, tooltip: 'This playback: 10 frames, none late or skipped' };

	it('changes the light at once', () => {
		expect(shouldPublishReading(ok, { ...ok, tone: 'warn', count: 1 }, 0)).toBe(true);
		expect(shouldPublishReading(ok, { ...ok, tone: 'quiet' }, 0)).toBe(true);
	});

	it('refreshes the tooltip twice a second at most, and not at all when nothing changed', () => {
		const later = { ...ok, tooltip: 'This playback: 11 frames, none late or skipped' };
		expect(shouldPublishReading(ok, later, 16)).toBe(false);
		expect(shouldPublishReading(ok, later, 500)).toBe(true);
		expect(shouldPublishReading(ok, ok, 5000)).toBe(false);
	});
});
