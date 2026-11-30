/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The HDR badge on footage, in the Project panel and on its timeline clips.
// The picture pipeline is SDR: an HLG or PQ clip is tone-mapped by the
// browser as it is drawn, in the monitor and in an export alike, so the badge
// says so instead of letting the clip pass for what a phone shows. A video
// the library probed before it recorded colour has its container read once,
// in memory: nothing is written back to the project.

import { isHdrTransfer, isUrlSource, readVideoColor } from '@diffusionstudio/assets';
import { getAssetFile } from '@diffusionstudio/runtime';

import type { Asset, VideoAsset } from '@diffusionstudio/assets';

/** Which kind of HDR a clip is, as its badge's tooltip names it. */
export type HdrTransfer = 'HLG' | 'PQ';

export const HDR_BADGE = 'HDR';

/** The badge's tooltip: what the editor does with HDR footage. */
export function hdrTooltip(transfer: HdrTransfer): string {
	return `Shown and exported as SDR (${transfer})`;
}

/** The HDR a recorded transfer names, null for SDR or none. */
export function hdrTransferOf(transfer: string | undefined): HdrTransfer | null {
	if (!isHdrTransfer(transfer)) return null;
	return transfer === 'hlg' ? 'HLG' : 'PQ';
}

/** Reads the transfer a video's file records. */
export type ColorReader = (asset: VideoAsset) => Promise<string | undefined>;

const readFileTransfer: ColorReader = async (asset) => (await readVideoColor(await getAssetFile(asset)))?.colorTransfer;

/** Transfers read from files, by asset id: the id is the content's hash, so the answer holds for the session. */
const read = new Map<string, HdrTransfer | null>();
const reading = new Map<string, Promise<HdrTransfer | null>>();
/** One file at a time: a panel of old footage coming into view is a burst of them. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Whether the library's record leaves the colour to be read from the file:
 * a video probed before colour was recorded (it has no exact rate either,
 * which came with it). A file behind a URL is not fetched for a badge.
 */
function unrecorded(asset: VideoAsset): boolean {
	return asset.colorTransfer === undefined && asset.frameRateFraction === undefined && !isUrlSource(asset.source);
}

/** The HDR of `asset`, once known: from the library's record, or else from the file. */
export function assetHdr(asset: Asset | null | undefined, readColor: ColorReader = readFileTransfer): Promise<HdrTransfer | null> {
	if (asset?.type !== 'VIDEO') return Promise.resolve(null);
	if (!unrecorded(asset)) return Promise.resolve(hdrTransferOf(asset.colorTransfer));

	const known = read.get(asset.id);
	if (known !== undefined) return Promise.resolve(known);

	let pending = reading.get(asset.id);
	if (!pending) {
		pending = queue.then(() => readColor(asset)).then(hdrTransferOf, () => null).then((transfer) => {
			// A file that cannot be read is no HDR clip for the session, rather than one read again every frame.
			read.set(asset.id, transfer);
			reading.delete(asset.id);
			return transfer;
		});
		queue = pending;
		reading.set(asset.id, pending);
	}
	return pending;
}

/**
 * The HDR of `asset` as far as it is known now, for a draw pass that cannot
 * wait: null until a file still being read has been, which the next frame
 * then picks up.
 */
export function knownAssetHdr(asset: Asset | null | undefined, readColor: ColorReader = readFileTransfer): HdrTransfer | null {
	if (asset?.type !== 'VIDEO') return null;
	if (!unrecorded(asset)) return hdrTransferOf(asset.colorTransfer);
	const known = read.get(asset.id);
	if (known !== undefined) return known;
	void assetHdr(asset, readColor);
	return null;
}

/** Forgets what was read from files (tests). */
export function clearHdrReads(): void {
	read.clear();
	reading.clear();
	queue = Promise.resolve();
}
