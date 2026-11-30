import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
	for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text']) vi.stubGlobal(name, class {});
});
import { BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from 'mediabunny';
import { probeMedia, readVideoColor } from '@diffusionstudio/assets';

import { assetHdr, clearHdrReads, hdrTooltip, hdrTransferOf, knownAssetHdr } from './hdr';

import type { Asset, VideoAsset } from '@diffusionstudio/assets';

afterEach(() => clearHdrReads());
afterAll(() => vi.unstubAllGlobals());

/** A second of video muxed by mediabunny, its colour recorded as `colorSpace` (WebCodecs names; this DOM library knows no hlg). */
async function video(colorSpace?: { primaries: string; transfer: string; matrix: string; fullRange: boolean }): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new EncodedVideoPacketSource('vp9');
	output.addVideoTrack(source, { frameRate: 30 });
	await output.start();
	for (let index = 0; index < 30; index++) {
		const packet = new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, index]), index === 0 ? 'key' : 'delta', index / 30, 1 / 30);
		const decoderConfig = { codec: 'vp09.00.10.08', codedWidth: 16, codedHeight: 16, ...(colorSpace ? { colorSpace: colorSpace as VideoColorSpaceInit } : {}) };
		await source.add(packet, index === 0 ? { decoderConfig } : undefined);
	}
	await output.finalize();
	return new Blob([target.buffer!]);
}

const HLG = { primaries: 'bt2020', transfer: 'hlg', matrix: 'bt2020-ncl', fullRange: false };
const PQ = { primaries: 'bt2020', transfer: 'pq', matrix: 'bt2020-ncl', fullRange: false };
const P3 = { primaries: 'smpte432', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false };

/** A video as the library holds it: probed now (`probe`), or recorded before colour was. */
function clip(id: string, fields: Partial<VideoAsset> = {}): VideoAsset {
	return { id, type: 'VIDEO', path: `${id}.mov`, source: `/media/${id}.mov`, createdAt: '', mimeType: 'video/quicktime', duration: 1, width: 16, height: 16, frameRate: 30, bitRate: 1,
		handle: { getFile: async () => new File([], `${id}.mov`) }, ...fields } as VideoAsset;
}

describe('which footage is HDR', () => {
	it('is HLG or PQ by the transfer, and a wide gamut at an SDR transfer is not', () => {
		expect(hdrTransferOf('hlg')).toBe('HLG');
		expect(hdrTransferOf('pq')).toBe('PQ');
		expect(hdrTransferOf('iec61966-2-1')).toBeNull();
		expect(hdrTransferOf('bt709')).toBeNull();
		expect(hdrTransferOf(undefined)).toBeNull();
		expect(hdrTooltip('HLG')).toBe('Shown and exported as SDR (HLG)');
	});

	it('is read from what the library recorded for a video probed now', async () => {
		const [hlg, p3] = await Promise.all([probeMedia(await video(HLG), 'video/mp4'), probeMedia(await video(P3), 'video/mp4')]);
		const read = vi.fn();
		const phone = clip('phone', hlg as Partial<VideoAsset>);
		const screen = clip('screen', p3 as Partial<VideoAsset>);

		expect(knownAssetHdr(phone, read)).toBe('HLG');
		expect(await assetHdr(phone, read)).toBe('HLG');
		expect(knownAssetHdr(screen, read)).toBeNull();
		// The record says what the file does: nothing is read again.
		expect(read).not.toHaveBeenCalled();
	});

	it('is not asked of a still or a sound', async () => {
		const still = { id: 'still', type: 'IMAGE', path: 'still.png', source: '/media/still.png' } as Asset;
		expect(knownAssetHdr(still)).toBeNull();
		expect(await assetHdr(null)).toBeNull();
	});
});

describe('footage the library probed before it recorded colour', () => {
	it('has its file read once, and the badge comes up on the frame after', async () => {
		const read = vi.fn(async () => 'hlg');
		const old = clip('old-phone');

		expect(knownAssetHdr(old, read)).toBeNull();
		expect(knownAssetHdr(old, read)).toBeNull();
		expect(await assetHdr(old, read)).toBe('HLG');
		expect(knownAssetHdr(old, read)).toBe('HLG');
		expect(read).toHaveBeenCalledOnce();
	});

	it('reads the colour from the container itself', async () => {
		expect(await readVideoColor(await video(PQ))).toEqual({ colorPrimaries: 'bt2020', colorTransfer: 'pq' });
		expect(await readVideoColor(await video())).toBeNull();
		const file = await video(HLG);
		expect(await assetHdr(clip('old-hlg', { handle: { getFile: async () => new File([file], 'old-hlg.mov') } }))).toBe('HLG');
	});

	it('reads one file at a time', async () => {
		let reading = 0;
		let most = 0;
		const read = vi.fn(async () => {
			most = Math.max(most, ++reading);
			await new Promise((resolve) => setTimeout(resolve, 5));
			reading--;
			return 'bt709';
		});
		expect(await Promise.all(['a', 'b', 'c'].map((id) => assetHdr(clip(id), read)))).toEqual([null, null, null]);
		expect(read).toHaveBeenCalledTimes(3);
		expect(most).toBe(1);
	});

	it('takes a file that cannot be read for SDR for the session, instead of reading it every frame', async () => {
		const read = vi.fn(async () => { throw new Error('No such file'); });
		const missing = clip('offline-drive');
		expect(await assetHdr(missing, read)).toBeNull();
		expect(knownAssetHdr(missing, read)).toBeNull();
		expect(read).toHaveBeenCalledOnce();
	});

	it('is not fetched for a video behind a URL, nor for one whose probe found no colour', async () => {
		const read = vi.fn(async () => 'hlg');
		expect(await assetHdr(clip('remote', { source: 'https://example.com/clip.mp4' }), read)).toBeNull();
		expect(await assetHdr(clip('probed', { frameRateFraction: '30/1' }), read)).toBeNull();
		expect(read).not.toHaveBeenCalled();
	});
});
