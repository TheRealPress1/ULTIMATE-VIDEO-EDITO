/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The timecode a file starts at, the way cameras and editors stamp it: a
// QuickTime or MP4 timecode track (`tmcd`), whose first sample is the frame
// count the clip's first frame carries, or a Matroska `TIMECODE` tag.
// mediabunny reads neither (it skips tracks that are not picture or sound),
// so the boxes are walked here: only the headers, the one track's tables and
// four bytes of its sample are read.

/** A box's place: where it starts, where its contents start (after a 32- or 64-bit size and the type), and where it ends. */
type Box = { type: string; start: number; body: number; end: number };

/** A timecode track's sample table is a few dozen bytes; one larger is not one to read. */
const MAX_TABLE_BYTES = 1024 * 1024;

const TIMECODE_TEXT = /^\d{2}:\d{2}:\d{2}[:;.]\d{2,3}$/;

const ascii = (view: DataView, at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

/**
 * The box whose header `view` holds at `at`, placed at `start` in its
 * container, which ends at `to`. Undefined for a header that is cut short or
 * a size that runs past the container.
 */
function header(view: DataView, at: number, start: number, to: number): Box | undefined {
	if (at + 8 > view.byteLength) return undefined;
	let size = view.getUint32(at);
	const type = ascii(view, at + 4);
	let body = start + 8;
	if (size === 1) {
		if (at + 16 > view.byteLength) return undefined;
		size = Number(view.getBigUint64(at + 8));
		body = start + 16;
	} else if (size === 0) {
		size = to - start;
	}
	if (size < body - start || start + size > to) return undefined;
	return { type, start, body, end: start + size };
}

/** The boxes in `view` from `from` to `to`. */
function boxes(view: DataView, from: number, to: number): Box[] {
	const found: Box[] = [];
	for (let box = header(view, from, from, to); box; box = header(view, box.end, box.end, to)) found.push(box);
	return found;
}

const child = (view: DataView, box: Box | undefined, type: string) => (box ? boxes(view, box.body, box.end).find((b) => b.type === type) : undefined);

/** The boxes of `file` from `from` to `to`, up to the first of `type` when one is named, each header read on its own. */
async function fileBoxes(file: Blob, from: number, to: number, type?: string): Promise<Box[]> {
	const found: Box[] = [];
	let at = from;
	while (at + 8 <= to) {
		const box = header(new DataView(await file.slice(at, Math.min(at + 16, to)).arrayBuffer()), 0, at, to);
		if (!box) break;
		found.push(box);
		if (box.type === type) break;
		at = box.end;
	}
	return found;
}

async function fileChild(file: Blob, box: Box | undefined, type: string): Promise<Box | undefined> {
	return box ? (await fileBoxes(file, box.body, box.end, type)).find((b) => b.type === type) : undefined;
}

/** What a `tmcd` sample description says about the count: its rate, and whether it drops frames. */
type TimecodeFormat = { dropFrame: boolean; framesPerSecond: number };

/**
 * A frame count as the timecode it labels, `HH:MM:SS:FF`, or `HH:MM:SS;FF`
 * when the count drops frames: 2 labels (4 at 60) at the start of every
 * minute but each tenth, so 29.97 keeps up with the clock.
 */
export function timecodeLabel(count: number, format: TimecodeFormat): string {
	const base = Math.max(1, format.framesPerSecond);
	const drop = format.dropFrame ? Math.round(base / 15) : 0;
	let label = Math.max(0, Math.round(count));
	if (drop) {
		const perTenMinutes = base * 600 - drop * 9;
		const perMinute = base * 60 - drop;
		const tens = Math.floor(label / perTenMinutes);
		const rest = label % perTenMinutes;
		label += drop * 9 * tens + (rest > drop ? drop * Math.floor((rest - drop) / perMinute) : 0);
	}
	const pad = (value: number) => String(value).padStart(2, '0');
	const frames = label % base;
	const seconds = Math.floor(label / base);
	return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}${drop ? ';' : ':'}${pad(frames)}`;
}

/**
 * The start timecode of the first `tmcd` track in an ISO media file
 * (QuickTime, MP4), or null when it has none or its tables are not where
 * they should be. A fragmented file's run of fragments ends the search at
 * its `moov`, which comes first.
 */
export async function readTimecodeTrack(file: Blob): Promise<string | null> {
	const moov = await fileChild(file, { type: 'file', start: 0, body: 0, end: file.size }, 'moov');
	if (!moov) return null;

	for (const trak of (await fileBoxes(file, moov.body, moov.end)).filter((box) => box.type === 'trak')) {
		const mdia = await fileChild(file, trak, 'mdia');
		const hdlr = await fileChild(file, mdia, 'hdlr');
		// version and flags, pre_defined, then the handler type.
		if (!hdlr || hdlr.body + 12 > hdlr.end) continue;
		if (ascii(new DataView(await file.slice(hdlr.body + 8, hdlr.body + 12).arrayBuffer()), 0) !== 'tmcd') continue;

		const found = await fileChild(file, await fileChild(file, mdia, 'minf'), 'stbl');
		if (!found || found.end - found.start > MAX_TABLE_BYTES) continue;
		// The table, read whole and walked in place: its boxes start where it does.
		const table = new DataView(await file.slice(found.start, found.end).arrayBuffer());
		const stbl = { ...found, start: 0, body: found.body - found.start, end: found.end - found.start };

		const stsd = child(table, stbl, 'stsd');
		// version and flags, the entry count, then the first entry's size and type.
		const entry = stsd ? stsd.body + 8 : -1;
		if (!stsd || entry + 34 > stsd.end || ascii(table, entry + 4) !== 'tmcd') continue;
		// reserved (6), data reference index (2), reserved (4), flags, timescale, frame duration, frames a second.
		const flags = table.getUint32(entry + 20);
		const framesPerSecond = table.getUint8(entry + 32);

		const stco = child(table, stbl, 'stco');
		const co64 = child(table, stbl, 'co64');
		let offset: number | undefined;
		if (stco && stco.body + 12 <= stco.end && table.getUint32(stco.body + 4) > 0) offset = table.getUint32(stco.body + 8);
		else if (co64 && co64.body + 16 <= co64.end && table.getUint32(co64.body + 4) > 0) offset = Number(table.getBigUint64(co64.body + 8));
		if (offset === undefined || offset + 4 > file.size || !framesPerSecond) continue;

		const count = new DataView(await file.slice(offset, offset + 4).arrayBuffer()).getInt32(0);
		return timecodeLabel(count, { dropFrame: (flags & 1) === 1, framesPerSecond });
	}
	return null;
}

/** A `TIMECODE` tag's value (Matroska, as ffmpeg writes it) when it reads as one, else null. */
export function timecodeTag(raw: Record<string, unknown> | undefined): string | null {
	for (const key of ['TIMECODE', 'timecode']) {
		const value = raw?.[key];
		if (typeof value === 'string' && TIMECODE_TEXT.test(value.trim())) return value.trim();
	}
	return null;
}
