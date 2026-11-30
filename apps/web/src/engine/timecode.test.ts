import { describe, expect, it } from 'vitest';
import {
	DEFAULT_FRAME_RATE, STANDARD_FRAME_RATES, exactFrameRate, framesToSecondsAt, parseFrameRate,
	sameFrameRate, secondsToFramesAt, snapFrameRate,
} from '../../../../packages/runtime/src/utils/frame-rate';
import {
	formatFrameTimecode, frameOfTimecodeNumber, isDropFrame, mediaTimecodeRate, parseFrameTimecode,
	timecodeBase, timecodeNumber,
} from '../../../../packages/runtime/src/utils/timecode';
import { formatTimecode, formatTimestamp, framesToSeconds, secondsToFrames } from '../../../../packages/runtime/src/utils/time';
import { formatFrames } from '@/components/timeline/time-format';
import { rulerLabel } from './timeline/ruler-scale';
import { timecodeLabel } from '../../../../packages/assets/src/start-timecode';

import type { Rational } from '../../../../packages/runtime/src/utils/frame-rate';

const rate = (num: number, den = 1): Rational => ({ num, den });
const NTSC_24 = rate(24000, 1001);
const NTSC_30 = rate(30000, 1001);
const NTSC_60 = rate(60000, 1001);
const name = (r: Rational) => (r.den === 1 ? `${r.num}` : `${r.num}/${r.den}`);
const hours = (h: number, r: Rational) => Math.round((h * 3600 * r.num) / r.den);

describe('frame rates as fractions', () => {
	it('reads what a project may write', () => {
		expect(parseFrameRate('24000/1001')).toEqual(NTSC_24);
		expect(parseFrameRate('60000 / 1001')).toEqual(NTSC_60);
		expect(parseFrameRate('48000/2002')).toEqual(NTSC_24);
		expect(parseFrameRate('24')).toEqual(rate(24));
		expect(parseFrameRate(25)).toEqual(rate(25));
		expect(parseFrameRate(23.976)).toEqual(NTSC_24);
		expect(parseFrameRate('29.97')).toEqual(NTSC_30);
		expect(parseFrameRate(59.94)).toEqual(NTSC_60);
		expect(parseFrameRate(30000 / 1001)).toEqual(NTSC_30);
		expect(parseFrameRate(1)).toEqual(rate(1));
		expect(parseFrameRate('1000/1')).toEqual(rate(1000));
		for (const bad of ['fast', '', '0', 0, -24, '24/0', '1/0', Number.NaN, Infinity, null, {}, '30fps', 5000, '1001/30000', 0.5, '0/1']) {
			expect(parseFrameRate(bad), String(bad)).toBeUndefined();
		}
	});

	it('snaps a measured rate to the one it means and keeps 29.97 and 30 apart', () => {
		expect(snapFrameRate(29.97002997)).toEqual(NTSC_30);
		expect(snapFrameRate(29.9701)).toEqual(NTSC_30);
		expect(snapFrameRate(30.004)).toEqual(rate(30));
		expect(snapFrameRate(23.976023976023978)).toEqual(NTSC_24);
		expect(snapFrameRate(29.83)).toEqual(rate(29.83));
		expect(sameFrameRate(snapFrameRate(29.97), snapFrameRate(30))).toBe(false);
	});

	it('keeps an export rate the number it was saved as', () => {
		expect(exactFrameRate(30000 / 1001)).toEqual(NTSC_30);
		expect(exactFrameRate(24)).toEqual(rate(24));
		// A project saved 29.97 before the fractions existed; it still exports at 29.97.
		const legacy = exactFrameRate(29.97);
		expect(legacy.num / legacy.den).toBe(29.97);
	});

	it.each(STANDARD_FRAME_RATES.map((r) => [name(r), r] as const))('round-trips every frame through seconds at %s', (_, r) => {
		const fps = r.num / r.den;
		const missed: number[] = [];
		for (let frame = 0; frame <= hours(24, r); frame += frame < 200_000 ? 1 : 997) {
			if (secondsToFramesAt(framesToSecondsAt(frame, r), r) !== frame) missed.push(frame);
			// The float rate the ~70 readers of FrameRate.value multiply by lands on the same frames.
			if (secondsToFrames(framesToSeconds(frame, fps), fps) !== frame) missed.push(-frame);
		}
		expect(missed).toEqual([]);
	});

	it('is the same arithmetic as before at whole rates', () => {
		for (const fps of [24, 25, 30, 50, 60]) {
			for (const seconds of [0, 0.5, 1 / 3, 2.2, 59.99, 3600.017]) {
				expect(secondsToFramesAt(seconds, rate(fps))).toBe(secondsToFrames(seconds, fps));
			}
			for (let frame = 0; frame < 5000; frame += 7) {
				expect(framesToSecondsAt(frame, rate(fps))).toBe(framesToSeconds(frame, fps));
			}
		}
	});
});

describe('timecode', () => {
	it('counts drop-frame at 29.97: two labels skipped each minute but the tenth', () => {
		const at = (frame: number) => formatFrameTimecode(frame, NTSC_30);
		expect(at(0)).toBe('00:00:00;00');
		expect(at(1799)).toBe('00:00:59;29');
		expect(at(1800)).toBe('00:01:00;02');
		expect(at(3597)).toBe('00:01:59;29');
		expect(at(3598)).toBe('00:02:00;02');
		expect(at(17981)).toBe('00:09:59;29');
		expect(at(17982)).toBe('00:10:00;00');
		expect(at(17983)).toBe('00:10:00;01');
		expect(at(107892)).toBe('01:00:00;00');
	});

	it('counts drop-frame at 59.94: four labels skipped each minute but the tenth', () => {
		const at = (frame: number) => formatFrameTimecode(frame, NTSC_60);
		expect(at(3599)).toBe('00:00:59;59');
		expect(at(3600)).toBe('00:01:00;04');
		expect(at(35964)).toBe('00:10:00;00');
		expect(at(215784)).toBe('01:00:00;00');
	});

	it('counts non-drop at 23.976 and every other rate', () => {
		expect(formatFrameTimecode(86400, NTSC_24)).toBe('01:00:00:00');
		expect(formatFrameTimecode(1439, NTSC_24)).toBe('00:00:59:23');
		expect(formatFrameTimecode(1440, NTSC_24)).toBe('00:01:00:00');
		expect(formatFrameTimecode(90001, rate(25))).toBe('01:00:00:01');
		expect(formatFrameTimecode(1801, rate(30))).toBe('00:01:00:01');
		expect(formatFrameTimecode(119, rate(120))).toBe('00:00:00:119');
		expect([NTSC_24, rate(24), rate(25), rate(30), rate(50), rate(60)].some(isDropFrame)).toBe(false);
		expect([NTSC_30, NTSC_60, rate(60000, 2002)].every(isDropFrame)).toBe(true);
	});

	it('reads a timecode at the rate, whichever separator it is typed with', () => {
		expect(parseFrameTimecode('00:01:00;02', NTSC_30)).toBe(1800);
		expect(parseFrameTimecode('00:01:00:02', NTSC_30)).toBe(1800);
		expect(parseFrameTimecode('01:00:00;00', NTSC_30)).toBe(107892);
		expect(parseFrameTimecode('01:00:00:00', NTSC_24)).toBe(86400);
		expect(parseFrameTimecode(' 00:00:02:12 ', rate(24))).toBe(60);
		// A label drop-frame skips names the frame the clock shows in its place.
		expect(parseFrameTimecode('00:01:00;00', NTSC_30)).toBe(1800);
		expect(parseFrameTimecode('00:01:00;01', NTSC_30)).toBe(1800);
		for (const bad of ['00:00:01:30', '00:60:00:00', '00:00:60:00', '1:2:3', '00:00:01', 'a:b:c:d', '00:00:00:24']) {
			expect(parseFrameTimecode(bad, bad === '00:00:00:24' ? rate(24) : rate(30)), bad).toBeUndefined();
		}
	});

	it.each(STANDARD_FRAME_RATES.map((r) => [name(r), r] as const))('labels every frame once and reads each label back to it at %s', (_, r) => {
		let previous = -1;
		const seen = new Set<string>();
		const wrong: string[] = [];
		// The first eleven minutes frame by frame (every kind of minute
		// drop-frame has), then a stride across a day.
		for (let frame = 0; frame <= hours(24, r); frame += frame < hours(11 / 60, r) ? 1 : 1009) {
			const label = formatFrameTimecode(frame, r);
			const number = timecodeNumber(frame, r);
			if (parseFrameTimecode(label, r) !== frame) wrong.push(`${frame} reads back from ${label}`);
			if (number <= previous) wrong.push(`${frame} counts ${number} after ${previous}`);
			if (frameOfTimecodeNumber(number, r) !== frame) wrong.push(`${frame} is not label ${number}'s`);
			if (seen.has(label)) wrong.push(`${frame} repeats ${label}`);
			if (frame < 50_000) seen.add(label);
			previous = number;
		}
		expect(wrong).toEqual([]);
		expect(timecodeBase(r)).toBe(Math.round(r.num / r.den));
	});

	it('keeps drop-frame within a few frames of the clock on the wall, where non-drop falls 3.6 s an hour behind', () => {
		for (const r of [NTSC_30, NTSC_60]) {
			let worst = 0;
			for (let frame = 0; frame <= hours(10, r); frame += 101) {
				const wall = (frame * r.den) / r.num;
				worst = Math.max(worst, Math.abs(timecodeNumber(frame, r) / timecodeBase(r) - wall));
			}
			expect(worst).toBeLessThan(0.1);
		}
		expect(formatFrameTimecode(hours(1, NTSC_24), NTSC_24)).toBe('00:59:56:10');
	});

	it('leaves the hours off a short badge', () => {
		expect(formatFrameTimecode(29, NTSC_30, { omitZeroHours: true })).toBe('00:00;29');
		expect(formatFrameTimecode(hours(2, rate(25)), rate(25), { omitZeroHours: true })).toBe('02:00:00:00');
	});
});

/** The formatters as they were, to show nothing at 30 (or any whole rate) reads differently. */
const before = {
	split(seconds: number, frameRate: number) {
		const fps = Math.max(1, Math.round(frameRate));
		const totalFrames = Math.round(seconds * fps);
		const totalSeconds = Math.floor(totalFrames / fps);
		return [Math.floor(totalSeconds / 3600), Math.floor((totalSeconds % 3600) / 60), totalSeconds % 60, totalFrames % fps];
	},
	timestamp(seconds: number, frameRate: number) {
		return before.split(seconds, frameRate).map((v) => String(v).padStart(2, '0')).join(':');
	},
	timecode(seconds: number, frameRate: number) {
		const units = ['h', 'm', 's', 'f'];
		return before.split(seconds, frameRate).map((value, i) => (value === 0 ? '' : `${String(value).padStart(2, '0')}${units[i]}`)).join('') || '0f';
	},
	clock(frame: number, fps: number) {
		const pad = (value: number) => Math.floor(value).toString().padStart(2, '0');
		const totalSeconds = Math.floor(frame / fps);
		return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}:${pad(Math.floor(frame % fps))}`;
	},
	standard(frame: number, fps: number) {
		const pad = (value: number) => Math.floor(value).toString().padStart(2, '0');
		const t = frame / fps;
		return `${pad(Math.floor(t / 60))}:${pad(Math.floor(t % 60))}:${pad(Math.floor((t % 1) * 100))}`;
	},
};

describe('the labels a project with no frame rate shows', () => {
	it('are what they were at 30, and at every whole rate', () => {
		const changed: string[] = [];
		for (const fps of [24, 25, 30, 50, 60]) {
			for (let frame = 0; frame < 200_000; frame += 13) {
				const seconds = frame / fps;
				if (formatTimestamp(seconds, fps) !== before.timestamp(seconds, fps)) changed.push(`timestamp ${frame}@${fps}`);
				if (formatTimecode(seconds, fps) !== before.timecode(seconds, fps)) changed.push(`label ${frame}@${fps}`);
				if (formatFrames(frame, rate(fps), 'timecode') !== before.clock(frame, fps)) changed.push(`clock ${frame}@${fps}`);
				for (const playhead of [frame, frame + 0.4]) {
					if (formatFrames(playhead, rate(fps), 'standard') !== before.standard(playhead, fps)) changed.push(`standard ${playhead}@${fps}`);
				}
			}
		}
		expect(changed).toEqual([]);
		expect(formatFrames(45, DEFAULT_FRAME_RATE, 'frames')).toBe('45f');
		expect(formatFrames(45, DEFAULT_FRAME_RATE, 'standard')).toBe('00:01:50');
	});

	it('count a variable-rate clip against the clock, as before', () => {
		expect(mediaTimecodeRate(29.83)).toEqual(rate(30));
		expect(formatTimestamp(100, 29.83)).toBe(before.timestamp(100, 29.83));
		expect(formatTimecode(0, 0)).toBe('0f');
	});

	it('count 29.97 and 59.94 footage in drop-frame, which keeps up with the clock', () => {
		expect(formatTimestamp(60.06, 30000 / 1001)).toBe('00:01:00;02');
		expect(formatTimecode(60.06, 29.97)).toBe('01m02f');
		expect(formatTimestamp(3600, 60000 / 1001)).toBe('01:00:00;00');
	});

	it('read as the seconds an agent passes back at 23.976, not the non-drop timecode 3.6 s an hour behind them', () => {
		// The rate a clip's packets average to, as probe records it.
		const clip = 23.976023976023978;
		expect([600, 1800, 3600].map((seconds) => formatTimecode(seconds, clip))).toEqual(['10m', '30m', '01h']);
		expect(formatTimestamp(3600, 24000 / 1001)).toBe('01:00:00:00');
		const changed: string[] = [];
		for (let seconds = 0; seconds < 4000; seconds += 0.37) {
			if (formatTimestamp(seconds, clip) !== before.timestamp(seconds, clip)) changed.push(`timestamp ${seconds}`);
			if (formatTimecode(seconds, clip) !== before.timecode(seconds, clip)) changed.push(`label ${seconds}`);
		}
		expect(changed).toEqual([]);
	});
});

describe('the timeline clock', () => {
	it('reads at 23.976 what the ruler and the monitor read at the playhead', () => {
		expect(formatFrames(86_400, NTSC_24, 'standard')).toBe('60:00:00');
		expect(rulerLabel(86_400, NTSC_24)).toBe('60:00');
		expect(formatFrames(86_400, NTSC_24, 'timecode')).toBe('01:00:00:00');
		expect(formatFrames(14_400 + 12, NTSC_24, 'standard')).toBe('10:00:50');
	});

	it.each(STANDARD_FRAME_RATES.map((r) => [name(r), r] as const))('shows the minute and second the monitor does at %s', (_, r) => {
		const wrong: string[] = [];
		for (let frame = 0; frame <= hours(2, r); frame += 97) {
			const [hh, mm, ss] = formatFrames(frame, r, 'timecode').split(/[:;]/).map(Number) as [number, number, number];
			const monitor = `${String(hh * 60 + mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
			const clock = formatFrames(frame, r, 'standard').slice(0, -3);
			if (clock !== monitor) wrong.push(`${frame}: ${clock} against ${monitor}`);
		}
		expect(wrong).toEqual([]);
	});
});

describe('the timecode a file starts at', () => {
	it.each(STANDARD_FRAME_RATES.map((r) => [name(r), r] as const))('reads a timecode track\'s count as the editor labels that frame at %s', (_, r) => {
		// The library reads the count without the runtime (it has no world), so its labels are checked against the one timecode here.
		const format = { framesPerSecond: timecodeBase(r), dropFrame: isDropFrame(r) };
		const wrong: string[] = [];
		for (let frame = 0; frame <= hours(25, r); frame += 211) {
			if (timecodeLabel(frame, format) !== formatFrameTimecode(frame, r)) wrong.push(`${frame}: ${timecodeLabel(frame, format)}`);
		}
		expect(wrong).toEqual([]);
	});
});
