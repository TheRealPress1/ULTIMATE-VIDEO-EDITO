import { describe, expect, it } from 'vitest';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, WebMOutputFormat } from 'mediabunny';
import { isHdrTransfer, probeMedia, readVideoColor } from '../src/probe';
import { readTimecodeTrack, timecodeLabel, timecodeTag } from '../src/start-timecode';
import { frameTiming } from '../src/video-timing';

const repeat = (count: number, tick: number) => Array.from({ length: count }, () => tick);

describe('the rate a container times its frames at', () => {
	it('is the fraction its ticks spell, when they can spell it', () => {
		expect(frameTiming(repeat(500, 1001), 24000)).toEqual({ rate: { num: 24000, den: 1001 }, variable: false });
		expect(frameTiming(repeat(500, 3003), 90000)).toEqual({ rate: { num: 30000, den: 1001 }, variable: false });
		expect(frameTiming(repeat(500, 20), 600)).toEqual({ rate: { num: 30, den: 1 }, variable: false });
		expect(frameTiming(repeat(500, 40), 1000)).toEqual({ rate: { num: 25, den: 1 }, variable: false });
		// 48 and 120 are no editor's timeline rate, and are read as they are.
		expect(frameTiming(repeat(500, 1875), 90000)).toEqual({ rate: { num: 48, den: 1 }, variable: false });
		expect(frameTiming(repeat(500, 1), 120)).toEqual({ rate: { num: 120, den: 1 }, variable: false });
	});

	it('is the named rate its average is nearest, when its ticks are too coarse for it', () => {
		// A WebM's milliseconds: 23.976 frames last 41 and 42 ms by turns, 29.97 ones 33 and 34.
		const ntsc24 = Array.from({ length: 1000 }, (_, i) => (Math.round((i + 1) * 1001 / 24) - Math.round(i * 1001 / 24)));
		const ntsc30 = Array.from({ length: 1000 }, (_, i) => (Math.round((i + 1) * 1001 / 30) - Math.round(i * 1001 / 30)));
		const whole30 = Array.from({ length: 1000 }, (_, i) => (Math.round((i + 1) * 1000 / 30) - Math.round(i * 1000 / 30)));
		expect(frameTiming(ntsc24, 1000)).toEqual({ rate: { num: 24000, den: 1001 }, variable: false });
		expect(frameTiming(ntsc30, 1000)).toEqual({ rate: { num: 30000, den: 1001 }, variable: false });
		expect(frameTiming(whole30, 1000)).toEqual({ rate: { num: 30, den: 1 }, variable: false });
		// A QuickTime timescale of 600 cannot spell 29.97 either: 20 with a 21 now and then.
		const qt = Array.from({ length: 3000 }, (_, i) => (Math.round((i + 1) * 20.02) - Math.round(i * 20.02)));
		expect(frameTiming(qt, 600)).toEqual({ rate: { num: 30000, den: 1001 }, variable: false });
	});

	it('calls footage variable-rate when more than 1% of its frames last longer or shorter', () => {
		// A phone in low light: 30 fps, with every tenth frame held twice as long.
		const phone = Array.from({ length: 600 }, (_, i) => (i % 10 === 0 ? 40 : 20));
		expect(frameTiming(phone, 600)).toEqual({ rate: { num: 30, den: 1 }, variable: true });
		// Nearly 29.97 at 90 kHz, but irregular.
		const screen = Array.from({ length: 600 }, (_, i) => (i % 7 === 0 ? 6006 : 3003));
		expect(frameTiming(screen, 90000)).toEqual({ rate: { num: 30000, den: 1001 }, variable: true });
		// One odd frame, or a short last one, is not a variable rate.
		expect(frameTiming([4000, ...repeat(500, 1001)], 24000)).toEqual({ rate: { num: 24000, den: 1001 }, variable: false });
		expect(frameTiming([...repeat(500, 1001), 17], 24000)).toEqual({ rate: { num: 24000, den: 1001 }, variable: false });
	});

	it('is not known from durations that say nothing', () => {
		expect(frameTiming([], 24000)).toBeUndefined();
		expect(frameTiming(repeat(10, 0), 24000)).toBeUndefined();
		expect(frameTiming(repeat(10, 1001), 23.976)).toBeUndefined();
	});
});

/** A video of `durations` (seconds) muxed by mediabunny, as an import would find it. */
async function video(format: 'mp4' | 'webm', durations: number[], options: { frameRate?: number; colorSpace?: VideoColorSpaceInit } = {}): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: format === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
	const source = new EncodedVideoPacketSource('vp9');
	output.addVideoTrack(source, options.frameRate ? { frameRate: options.frameRate } : {});
	await output.start();
	let time = 0;
	for (const [index, duration] of durations.entries()) {
		const micro = (seconds: number) => Math.round(seconds * 1e6) / 1e6;
		const packet = new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, index & 0xff]), index === 0 ? 'key' : 'delta', micro(time), micro(duration));
		const decoderConfig = { codec: 'vp09.00.10.08', codedWidth: 16, codedHeight: 16, ...(options.colorSpace ? { colorSpace: options.colorSpace } : {}) };
		await source.add(packet, index === 0 ? { decoderConfig } : undefined);
		time += duration;
	}
	await output.finalize();
	return new Blob([target.buffer!]);
}

describe('a probed video', () => {
	it('records its exact rate beside the averaged one, which stays what it was', async () => {
		const file = await video('mp4', repeat(240, 1001 / 24000), { frameRate: 24000 / 1001 });
		const probe = await probeMedia(file, 'video/mp4');
		expect(probe).toMatchObject({ type: 'VIDEO', frameRateFraction: '24000/1001', variableFrameRate: false });

		// What the library recorded before, from mediabunny's own count.
		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
		const stats = await (await input.getPrimaryVideoTrack())!.computePacketStats();
		expect(probe).toMatchObject({ frameRate: stats.averagePacketRate, bitRate: stats.averageBitrate });
	});

	it('reads a WebM at 29.97 as 30000/1001 though its ticks are milliseconds', async () => {
		const probe = await probeMedia(await video('webm', repeat(300, 1001 / 30000), { frameRate: 30000 / 1001 }), 'video/webm');
		expect(probe).toMatchObject({ frameRateFraction: '30000/1001', variableFrameRate: false });
	});

	it('flags footage whose frames are unevenly spaced', async () => {
		const durations = Array.from({ length: 120 }, (_, i) => (i % 10 === 0 ? 2 / 30 : 1 / 30));
		expect(await probeMedia(await video('mp4', durations), 'video/mp4')).toMatchObject({ frameRateFraction: '30/1', variableFrameRate: true });
	});

	it('records the colour primaries and transfer an HDR file carries, and none it does not', async () => {
		const hlg = await video('mp4', repeat(30, 1 / 30), { frameRate: 30, colorSpace: { primaries: 'bt2020', transfer: 'hlg', matrix: 'bt2020-ncl', fullRange: false } });
		expect(await probeMedia(hlg, 'video/mp4')).toMatchObject({ colorPrimaries: 'bt2020', colorTransfer: 'hlg' });
		const plain = await probeMedia(await video('mp4', repeat(30, 1 / 30), { frameRate: 30 }), 'video/mp4');
		expect(plain).not.toHaveProperty('startTimecode');
	});

	it('has its colour read again on its own, for a record that predates it', async () => {
		const pq = await video('mp4', repeat(30, 1 / 30), { frameRate: 30, colorSpace: { primaries: 'bt2020', transfer: 'pq', matrix: 'bt2020-ncl', fullRange: false } });
		expect(await readVideoColor(pq)).toEqual({ colorPrimaries: 'bt2020', colorTransfer: 'pq' });
		expect(await readVideoColor(await video('mp4', repeat(30, 1 / 30), { frameRate: 30 }))).toBeNull();
	});

	it('is HDR by a PQ or HLG transfer alone', () => {
		expect(['hlg', 'pq', 'bt709', 'iec61966-2-1', undefined, null].map(isHdrTransfer)).toEqual([true, true, false, false, false, false]);
	});
});

/** An ISO box: its size, its type and what it holds. */
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
	const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(size);
	new DataView(out.buffer).setUint32(0, size);
	out.set([...type].map((c) => c.charCodeAt(0)), 4);
	let at = 8;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

const bytes = (length: number, write: (view: DataView) => void = () => {}) => {
	const out = new Uint8Array(length);
	write(new DataView(out.buffer));
	return out;
};

/**
 * A QuickTime file with a timecode track whose one sample is `count`, in a
 * `mdat` after the `moov` (where the chunk offset points), as cameras write it.
 */
function timecodeFile(count: number, format: { fps: number; dropFrame: boolean; timescale: number; frameDuration: number }, options: { co64?: boolean; offsetPastEnd?: boolean } = {}): Blob {
	const ftyp = box('ftyp', bytes(8, (v) => v.setUint32(0, 0x71742020)));
	const hdlr = box('hdlr', bytes(4), bytes(4), new Uint8Array([...'tmcd'].map((c) => c.charCodeAt(0))), bytes(12), bytes(1));
	const entry = box('tmcd', bytes(6), bytes(2, (v) => v.setUint16(0, 1)), bytes(4), bytes(4, (v) => v.setUint32(0, format.dropFrame ? 1 : 0)),
		bytes(4, (v) => v.setUint32(0, format.timescale)), bytes(4, (v) => v.setUint32(0, format.frameDuration)), new Uint8Array([format.fps, 0]));
	const stsd = box('stsd', bytes(4), bytes(4, (v) => v.setUint32(0, 1)), entry);
	const build = (offset: number) => {
		const table = options.co64
			? box('co64', bytes(4), bytes(4, (v) => v.setUint32(0, 1)), bytes(8, (v) => v.setBigUint64(0, BigInt(offset))))
			: box('stco', bytes(4), bytes(4, (v) => v.setUint32(0, 1)), bytes(4, (v) => v.setUint32(0, offset)));
		const video = box('trak', box('mdia', box('hdlr', bytes(8), new Uint8Array([...'vide'].map((c) => c.charCodeAt(0))), bytes(12))));
		return box('moov', box('mvhd', bytes(100)), video, box('trak', box('tkhd', bytes(84)), box('mdia', box('mdhd', bytes(24)), hdlr, box('minf', box('stbl', stsd, table)))));
	};
	const moovLength = build(0).length;
	const sampleAt = ftyp.length + moovLength + 8 + (options.offsetPastEnd ? 1000 : 0);
	const mdat = box('mdat', bytes(4, (v) => v.setInt32(0, count)));
	return new Blob([ftyp, build(sampleAt), mdat]);
}

describe('the timecode a file starts at', () => {
	it('is read from a QuickTime timecode track', async () => {
		const film = { fps: 24, dropFrame: false, timescale: 24000, frameDuration: 1001 };
		expect(await readTimecodeTrack(timecodeFile(86400, film))).toBe('01:00:00:00');
		expect(await readTimecodeTrack(timecodeFile(86400 + 24 * 75 + 13, film, { co64: true }))).toBe('01:01:15:13');
		// Drop-frame counts frames; its labels skip two at each minute but the tenths.
		const broadcast = { fps: 30, dropFrame: true, timescale: 30000, frameDuration: 1001 };
		expect(await readTimecodeTrack(timecodeFile(107892, broadcast))).toBe('01:00:00;00');
		expect(await readTimecodeTrack(timecodeFile(1800, broadcast))).toBe('00:01:00;02');
	});

	it('is not made up for a file without one, or with tables that point nowhere', async () => {
		expect(await readTimecodeTrack(await video('mp4', repeat(30, 1 / 30), { frameRate: 30 }))).toBeNull();
		expect(await readTimecodeTrack(timecodeFile(86400, { fps: 24, dropFrame: false, timescale: 24, frameDuration: 1 }, { offsetPastEnd: true }))).toBeNull();
		expect(await readTimecodeTrack(new Blob([new Uint8Array(3)]))).toBeNull();
	});

	it('labels drop-frame counts the SMPTE way', () => {
		const df30 = { framesPerSecond: 30, dropFrame: true };
		expect(timecodeLabel(1799, df30)).toBe('00:00:59;29');
		expect(timecodeLabel(17982, df30)).toBe('00:10:00;00');
		expect(timecodeLabel(3600, { framesPerSecond: 60, dropFrame: true })).toBe('00:01:00;04');
		expect(timecodeLabel(90000, { framesPerSecond: 25, dropFrame: false })).toBe('01:00:00:00');
	});

	it('is read from a TIMECODE tag that reads as one', () => {
		expect(timecodeTag({ TIMECODE: '01:00:00:00' })).toBe('01:00:00:00');
		expect(timecodeTag({ timecode: ' 00:59:59;29 ' })).toBe('00:59:59;29');
		expect(timecodeTag({ TIMECODE: 'soon' })).toBeNull();
		expect(timecodeTag(undefined)).toBeNull();
	});
});
