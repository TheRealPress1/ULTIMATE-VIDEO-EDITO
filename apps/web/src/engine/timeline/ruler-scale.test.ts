import { describe, expect, it } from 'vitest';
import { rulerIntervals, rulerLabel, rulerTicks } from './ruler-scale';

import type { RulerInterval } from './ruler-scale';
import type { Rational } from '@diffusionstudio/runtime/frame-rate';

const rate = (num: number, den = 1): Rational => ({ num, den });
const NTSC_24 = rate(24000, 1001);
const NTSC_60 = rate(60000, 1001);

/** The ruler's stretches before there were other rates: 30 fps frames. */
const BEFORE = [
	{ numerator: 18000, denominator: 10 },
	{ numerator: 9000, denominator: 5 },
	{ numerator: 3600, denominator: 4 },
	{ numerator: 1800, denominator: 6 },
	{ numerator: 900, denominator: 10 },
	{ numerator: 300, denominator: 10 },
	{ numerator: 150, denominator: 10 },
	{ numerator: 90, denominator: 10 },
	{ numerator: 60, denominator: 10 },
	{ numerator: 30, denominator: 10 },
	{ numerator: 15, denominator: 5 },
	{ numerator: 10, denominator: 10 },
	{ numerator: 5, denominator: 5 },
];

/** The ticks and labels as the ruler drew them at 30: every `step` frames, labelled on the stretch. */
function ticksBefore(first: number, last: number, interval: RulerInterval) {
	const step = Math.max(1, Math.round(interval.numerator / interval.denominator));
	const ticks = [];
	for (let frame = Math.floor(first / step) * step; frame <= last; frame += step) {
		let label: string | null = null;
		if (frame % interval.numerator === 0) {
			if (frame === 0) label = '0';
			else if (frame % 30 !== 0) label = `${frame}f`;
			else {
				const total = Math.round(frame / 30);
				label = `${Math.floor(total / 60).toString().padStart(2, '0')}:${Math.floor(total % 60).toString().padStart(2, '0')}`;
			}
		}
		ticks.push({ frame, label });
	}
	return ticks;
}

const labelled = (first: number, last: number, interval: RulerInterval, r: Rational) =>
	rulerTicks(first, last, interval, r).filter((tick) => tick.label !== null);

describe('the timeline ruler', () => {
	it('is the ruler it was at 30', () => {
		const intervals = rulerIntervals(rate(30));
		expect(intervals).toEqual(BEFORE);
		for (const interval of intervals) {
			for (const [first, last] of [[0, 4000], [-6, 900], [53_990, 54_100], [1_799, 18_001]] as const) {
				expect(rulerTicks(first, last, interval, rate(30))).toEqual(ticksBefore(first, last, interval));
			}
		}
	});

	it.each([
		['23.976', NTSC_24, 24],
		['25', rate(25), 25],
		['59.94', NTSC_60, 60],
		['24', rate(24), 24],
		['50', rate(50), 50],
	])('divides each stretch evenly into its ticks at %s', (_, r, base) => {
		const intervals = rulerIntervals(r);
		expect(intervals.slice(0, 10).map((interval) => interval.numerator / base)).toEqual([600, 300, 120, 60, 30, 10, 5, 3, 2, 1]);
		for (const interval of intervals) {
			const step = interval.numerator / interval.denominator;
			expect(Number.isInteger(step), JSON.stringify(interval)).toBe(true);
			if (interval.numerator < base) expect(base % interval.numerator).toBe(0);
		}
	});

	it('labels seconds of timecode at 23.976, every 24 frames', () => {
		const second = rulerIntervals(NTSC_24).find((interval) => interval.numerator === 24)!;
		expect(labelled(0, 100, second, NTSC_24)).toEqual([
			{ frame: 0, label: '0' }, { frame: 24, label: '00:01' }, { frame: 48, label: '00:02' }, { frame: 72, label: '00:03' }, { frame: 96, label: '00:04' },
		]);
		// The ruler counts timecode, not the wall: its 60:00 is frame 86400, 3603.6 s in.
		const minute = rulerIntervals(NTSC_24).find((interval) => interval.numerator === 1440)!;
		expect(labelled(86_300, 86_400, minute, NTSC_24)).toEqual([{ frame: 86_400, label: '60:00' }]);
		const half = rulerIntervals(NTSC_24).find((interval) => interval.numerator === 12)!;
		expect(labelled(20, 40, half, NTSC_24).map((tick) => tick.label)).toEqual(['00:01', '36f']);
	});

	it('labels seconds at 25 without a half second it cannot split', () => {
		const intervals = rulerIntervals(rate(25));
		expect(intervals.filter((interval) => interval.numerator < 25)).toEqual([{ numerator: 5, denominator: 5 }]);
		const second = intervals.find((interval) => interval.numerator === 25)!;
		expect(labelled(0, 80, second, rate(25)).map((tick) => [tick.frame, tick.label])).toEqual([[0, '0'], [25, '00:01'], [50, '00:02'], [75, '00:03']]);
		expect(rulerTicks(0, 25, second, rate(25)).map((tick) => tick.frame)).toEqual([0, 5, 10, 15, 20, 25]);
	});

	it('labels the first second of a drop-frame minute where the clock does at 59.94', () => {
		const second = rulerIntervals(NTSC_60).find((interval) => interval.numerator === 60)!;
		// 00:00:59;00 is frame 3540, and 00:01:00;00 does not exist: the minute starts at ;04, frame 3600.
		expect(labelled(3_500, 3_700, second, NTSC_60)).toEqual([
			{ frame: 3540, label: '00:59' }, { frame: 3600, label: '01:00' }, { frame: 3656, label: '01:01' },
		]);
		// The tenth minute keeps its labels: 00:10:00;00 is frame 35964.
		expect(labelled(35_960, 35_970, second, NTSC_60)).toEqual([{ frame: 35_964, label: '10:00' }]);
		// No plain tick stands where the clock skips a label, and none twice on a frame.
		const fine = rulerIntervals(NTSC_60).find((interval) => interval.numerator === 10)!;
		const frames = rulerTicks(3_590, 3_620, fine, NTSC_60).map((tick) => tick.frame);
		expect(frames).toEqual([...new Set(frames)]);
		expect(frames).toEqual([...frames].sort((a, b) => a - b));
		expect(rulerLabel(3_600, NTSC_60)).toBe('01:00');
		expect(rulerLabel(3_610, NTSC_60)).toBe('3606f');
	});
});
