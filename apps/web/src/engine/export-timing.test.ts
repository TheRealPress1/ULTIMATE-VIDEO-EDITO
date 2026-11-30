import { describe, expect, it } from 'vitest';
import { ALL_FORMATS, BufferSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { exportFrameCount, exportSampleCount, frameTimestamp, leadingSamples, videoTrackMetadata } from '../../../../packages/encoder/src/timing';

// The rates as num/den, so the expectations are integer arithmetic rather than
// the floats under test.
const RATES = [[24, 1], [25, 1], [30000, 1001], [30, 1], [60, 1]] as const;

describe('an export of a span of frames', () => {
	it('writes every frame of it, the last one included', () => {
		// Counted in frames, the rate cannot round one away; the encoder's
		// own test runs this at each rate (encoder-frames.test.ts).
		for (let frames = 1; frames <= 10_000; frames++) {
			expect(exportFrameCount(frames)).toBe(frames);
		}
	});

	it.each(RATES)('holds as many samples as the picture lasts at %i/%i', (num, den) => {
		const rate = num / den;
		for (const sampleRate of [44_100, 48_000, 96_000]) {
			for (let frames = 1; frames <= 10_000; frames++) {
				// ceil(frames × sampleRate × den / num), all in integers.
				const exact = Math.floor((frames * sampleRate * den + num - 1) / num);
				expect(exportSampleCount(frames, rate, sampleRate)).toBe(exact);
			}
		}
	});

	it('gets the frame its end falls in when it was placed in seconds', () => {
		// An audio window from 12.345 s to 14 s at 30 fps: 49.65 frames, 1.655 s.
		const span = 14 * 30 - 12.345 * 30;
		expect(exportFrameCount(span)).toBe(50);
		expect(exportSampleCount(span, 30, 48_000)).toBe(79_440);
		expect(exportFrameCount(0)).toBe(0);
	});
});

describe('the last chunk of audio', () => {
	it('keeps the leading samples of each channel', () => {
		const planar = Float32Array.from({ length: 256 }, (_, i) => (i < 128 ? i : 1000 + i - 128));
		expect([...leadingSamples(planar, 2, 3)]).toEqual([0, 1, 2, 1000, 1001, 1002]);
		expect(leadingSamples(planar, 2, 128)).toBe(planar);
		expect(leadingSamples(planar, 2, 0)).toHaveLength(0);
	});
});

/**
 * Muxes `count` frames the way an export hands them over (each frame's
 * timestamp as the encoder computes it, through WebCodecs' whole
 * microseconds) and reads the file back.
 */
async function mux(rate: number, count: number) {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new EncodedVideoPacketSource('vp9');
	output.addVideoTrack(source, videoTrackMetadata(rate));
	await output.start();
	const micro = (seconds: number) => Math.round(seconds * 1e6) / 1e6;
	for (let frame = 0; frame < count; frame++) {
		const packet = new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, frame & 0xff]), frame === 0 ? 'key' : 'delta', micro(frameTimestamp(frame, rate)), micro(1 / rate));
		await source.add(packet, frame === 0 ? { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 16, codedHeight: 16 } } : undefined);
	}
	await output.finalize();

	const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(target.buffer!) });
	const track = (await input.getPrimaryVideoTrack())!;
	const packets: EncodedPacket[] = [];
	for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet);
	return { timescale: track.timeResolution, packets };
}

describe('the video track of an MP4 export', () => {
	it.each([[24000, 1001], [30000, 1001], [60000, 1001], [30, 1], [24, 1]])('times every frame alike at %i/%i', async (num, den) => {
		const { timescale, packets } = await mux(num / den, 2000);
		expect(timescale).toBe(num);
		expect(packets).toHaveLength(2000);
		packets.forEach((packet, frame) => {
			// In ticks of the track, where a frame is `den` of them.
			expect(Math.round(packet.timestamp * timescale)).toBe(frame * den);
			expect(Math.round(packet.duration * timescale)).toBe(den);
		});
	});
});
