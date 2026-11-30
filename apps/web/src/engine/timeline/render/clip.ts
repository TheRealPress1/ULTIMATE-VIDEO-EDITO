/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Caption, CaptionType, Chars, ClipDragOrigin, Computed, Hidden, Name, Selected, fitsChildren, getGeneratingColor, getGeneratingLabel, getSourceFailure, isCaption, isGroup, isText, store } from '@diffusionstudio/runtime';

import { getDocumentEditor } from '../../editor';
import {
	CLIP_BREAKPOINTS,
	CLIP_CORNER_RADIUS,
	CLIP_FONT,
	CLIP_LABEL_X,
	CLIP_LABEL_Y,
	CLIP_LABEL_HEIGHT,
	TRIM_HANDLE_WIDTH,
} from '../config';
import { dragClip, dragTrim } from '../drag';
import { isLocked } from '../../locked';
import { HDR_BADGE, hdrTooltip, knownAssetHdr } from '../../hdr';
import { getTimelineTool } from '../tool';
import { razorAt } from '../../split';
import { getClipAsset, getClipFallbackName, getClipStyle } from '../style';
import { truncateText } from '../text';
import { framesToPixels, getCurrentFrame, getResolution, getViewport } from '../view';
import { renderCaption } from './caption';
import { renderGroup } from './group';
import { renderStillThumbnails, renderVideoThumbnails } from './thumbnails';
import { renderWaveform } from './waveform';

import type { Entity, World } from 'koota';
import type { Asset } from '@diffusionstudio/assets';
import type { ClipStyle } from '../style';
import type { RowCursor } from '../layout';
import type { TimelineSurfaceState } from '../surface';

/**
 * One clip: its body, what it holds, its label and its border, plus the
 * selection gestures that belong to its rectangle. The context is already
 * translated to the top of the row it is in, so everything here is drawn from
 * y = 0 and the row's own height.
 */
export function renderClip(
	world: World,
	scene: Entity,
	surface: TimelineSurfaceState,
	entity: Entity,
	row: RowCursor,
): void {
	const { ctx, pointer } = surface;
	if (!ctx || !pointer) return;

	const computed = store(world, Computed);
	const resolution = getResolution(world, scene);

	let left = framesToPixels(computed.start[entity.id()] ?? 0, resolution);
	const width = framesToPixels(computed.end[entity.id()] ?? 0, resolution) - left;

	// Every region of this clip is scoped to it, so two clips at the same
	// place on two rows are told apart by the pointer.
	pointer.scope(String(entity.id()));

	const asset = getClipAsset(world, entity);
	const error = getSourceFailure(entity);
	const generating = getGeneratingLabel(world, entity);
	const style = getClipStyle(entity, asset, !!error?.length);
	const locked = isLocked(entity);
	const hdr = error || generating ? null : knownAssetHdr(asset);
	let hdrBadge: BadgeRect | null = null;

	// With the Razor a press cuts the clip where it falls, instead of selecting it or taking hold of it.
	const razor = getTimelineTool(world) === 'razor';
	const cut = razor ? handleRazor(world, scene, surface, entity, left, width, row, resolution) : null;
	if (!razor) handleBody(world, surface, entity, left, width, row, resolution);

	// A drag that has just moved the clip has moved where it is drawn, so the
	// left edge is read again; the width does not change with it.
	if (entity.has(ClipDragOrigin)) {
		left = framesToPixels(computed.start[entity.id()] ?? 0, resolution);
	}

	ctx.save();
	ctx.beginPath();
	ctx.roundRect(left, 0, width, row.height, CLIP_CORNER_RADIUS);
	ctx.fillStyle = generating ? getGeneratingColor(world) : style.background;
	ctx.fill();
	ctx.restore();

	if (!error && !generating) {
		renderContent(world, scene, surface, entity, asset, style, row);
	}


	// Render the label
	{
		let label = entity.get(Name)?.value ?? '';

		if (isCaption(entity)) label = label || `${CAPTION_PRESETS[entity.get(Caption)?.type ?? CaptionType.CLASSIC]} Captions`;
		else if (isText(entity)) label = entity.get(Chars)?.value ?? label ?? '';
		if (!label) label = getClipFallbackName(world, entity);
		if (generating) label = generating;
		if (error) label = error;

		const [viewportLeft] = getViewport(world, scene, surface.layout.width);
		const x = Math.max(left, viewportLeft);
		let maxWidth = left + width - x - 2 * CLIP_LABEL_X;
		// Tall enough for the label to sit at the top of the clip; below that
		// there is only the middle.
		const labelY = row.height >= CLIP_BREAKPOINTS.xs ? CLIP_LABEL_Y : row.height / 2;
		let labelX = CLIP_LABEL_X;

		ctx.save();
		ctx.translate(x, 0);

		// HDR footage says so ahead of its name, while the clip has room for both.
		if (hdr && maxWidth >= HDR_BADGE_ROOM) {
			const badge = renderHdrBadge(ctx, CLIP_LABEL_X, labelY, style);
			hdrBadge = { ...badge, x: x + badge.x };
			labelX += badge.width + HDR_BADGE_GAP;
			maxWidth -= badge.width + HDR_BADGE_GAP;
		}

		ctx.fillStyle = style.foreground;
		ctx.fontStretch = 'ultra-condensed';
		ctx.font = CLIP_FONT;
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';

		const fitted = truncateText(ctx, label, maxWidth, CLIP_FONT);
		if (fitted) {
			ctx.fillText(fitted, labelX, labelY);
		}

		ctx.restore();
	}

	// A locked clip is hatched over its body, but not over its edge.
	if (locked) {
		const [viewportLeft] = getViewport(world, scene, surface.layout.width);
		renderLocked(ctx, left, width, row.height, Math.max(left, viewportLeft), Math.min(left + width, viewportLeft + surface.layout.width));
	}

	// Last, so it sits over whatever the clip drew inside itself.
	const selected = entity.has(Selected);

	ctx.save();
	ctx.beginPath();
	ctx.roundRect(left, 0, width, row.height, CLIP_CORNER_RADIUS);
	ctx.clip();
	ctx.strokeStyle = selected ? surface.colors.border.ring : surface.colors.border.darker;
	ctx.lineWidth = selected ? 2 : 1;
	ctx.stroke();
	ctx.restore();

	// A locked clip has no edge to take hold of.
	if (!razor && !locked) handleTrim(world, surface, entity, left, width, row, resolution);

	// After every other region of the clip, so they keep their places, and passing the
	// pointer through to them: the badge only adds its tooltip to the clip under it.
	if (hdr && hdrBadge && pointer.region(hdrBadge.x, hdrBadge.y, hdrBadge.width, hdrBadge.height, 'hdr', true).hovering) {
		surface.title = hdrTooltip(hdr);
	}

	// Over everything, so the cut can be seen before it is made.
	if (cut !== null) {
		ctx.save();
		const x = Math.round(cut.x) + 0.5;
		ctx.beginPath();
		ctx.moveTo(x, 0);
		ctx.lineTo(x, row.height);
		ctx.lineWidth = 3;
		ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
		ctx.stroke();
		ctx.lineWidth = 1;
		ctx.strokeStyle = '#ffffff';
		ctx.stroke();
		ctx.restore();
	}
}

type BadgeRect = { x: number; y: number; width: number; height: number };

const HDR_BADGE_FONT = '600 8.5px Inter';
const HDR_BADGE_HEIGHT = 12;
const HDR_BADGE_PADDING = 3;
const HDR_BADGE_GAP = 4;
/** The label room a clip needs before it shows the badge: the badge and a few letters of its name. */
const HDR_BADGE_ROOM = 48;

/**
 * The HDR badge, a pill with the word in it, its left edge at `x` and its
 * middle at `y`, in the label's space. Returns where it was drawn.
 */
function renderHdrBadge(ctx: CanvasRenderingContext2D, x: number, y: number, style: ClipStyle): BadgeRect {
	ctx.save();
	ctx.font = HDR_BADGE_FONT;
	const width = Math.ceil(ctx.measureText(HDR_BADGE).width) + 2 * HDR_BADGE_PADDING;
	const top = Math.round(y - HDR_BADGE_HEIGHT / 2);

	ctx.beginPath();
	ctx.roundRect(x, top, width, HDR_BADGE_HEIGHT, 3);
	ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
	ctx.fill();

	ctx.fillStyle = style.foreground;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'middle';
	ctx.fillText(HDR_BADGE, x + HDR_BADGE_PADDING, top + HDR_BADGE_HEIGHT / 2);
	ctx.restore();

	return { x, y: top, width, height: HDR_BADGE_HEIGHT };
}

/** The distance, in pixels, between the lines of the hatching that marks a locked clip. */
const HATCH_STEP = 7;

/**
 * Dims a locked clip and hatches it diagonally, over the part of it that is in
 * view (`from` to `to`, in the timeline's pixels), so a clip that is miles wide
 * at a deep zoom costs no more than one that fits.
 */
function renderLocked(ctx: CanvasRenderingContext2D, left: number, width: number, height: number, from: number, to: number): void {
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(left, 0, width, height, CLIP_CORNER_RADIUS);
	ctx.clip();

	ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
	ctx.fillRect(from, 0, to - from, height);

	ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	for (let x = Math.floor((from - height) / HATCH_STEP) * HATCH_STEP; x < to; x += HATCH_STEP) {
		ctx.moveTo(x, height);
		ctx.lineTo(x + height, 0);
	}
	ctx.stroke();
	ctx.restore();
}

/** How near, in pixels, a razor has to be to the playhead to cut at it exactly. */
const RAZOR_PLAYHEAD_SNAP = 6;

/**
 * The Razor over a clip: the whole clip is the target, the cursor is the
 * blade, and a press cuts at the frame under the pointer (at the playhead when
 * it is within a few pixels of it, so a cut can be placed exactly by parking
 * the playhead first). Shift cuts every row at that frame. Returns where the
 * cut would fall, in the row's pixels, for the guide; null while the pointer is
 * not over this clip.
 */
function handleRazor(
	world: World,
	scene: Entity,
	surface: TimelineSurfaceState,
	entity: Entity,
	left: number,
	width: number,
	row: RowCursor,
	resolution: number,
): { x: number } | null {
	const { ctx, pointer } = surface;
	if (!ctx || !pointer) return null;

	const { hovering, clicked } = pointer.region(left, 0, width, row.height);
	const position = pointer.position;
	if (!hovering || !position) return null;

	surface.cursor = 'razor';

	// The pointer is in the canvas's own pixels; the row is drawn in a space translated and scaled from them.
	const dpr = window.devicePixelRatio;
	const local = ctx.getTransform().inverse().transformPoint(new DOMPoint(position.currentX * dpr, position.currentY * dpr));

	const computed = store(world, Computed);
	const start = computed.start[entity.id()] ?? 0;
	const end = computed.end[entity.id()] ?? 0;
	let x = local.x;
	let frame = Math.round(start + ((x - left) / Math.max(width, 1)) * (end - start));

	const playheadX = framesToPixels(getCurrentFrame(world, scene), resolution);
	if (Math.abs(x - playheadX) <= RAZOR_PLAYHEAD_SNAP) {
		x = playheadX;
		frame = getCurrentFrame(world, scene);
	}

	if (clicked) razorAt(world, entity, frame, pointer.shiftPressed);

	return { x };
}

/**
 * The handles at either end of the clip. They sit inside its edges rather
 * than straddling them, so a clip is always grabbable in the middle however
 * narrow it is — a third of the clip at most, and never more than half, or a
 * short clip would be nothing but handles.
 */
function handleTrim(
	world: World,
	surface: TimelineSurfaceState,
	entity: Entity,
	left: number,
	width: number,
	row: RowCursor,
	resolution: number,
): void {
	// A container that takes its bounds from its children has no edge of its
	// own to take hold of — moving one would be moving a child. One that
	// authors its own end does, and is trimmed like any other clip.
	if (fitsChildren(entity)) return;

	const pointer = surface.pointer!;
	const handle = Math.min(Math.max(width / 3, 3), width / 2, TRIM_HANDLE_WIDTH);

	const inHandle = pointer.region(left, 0, handle, row.height);
	const outHandle = pointer.region(left + width - handle, 0, handle, row.height);

	// The cursor points into the clip, at the frames the handle would take.
	if (inHandle.hovering || inHandle.dragging) surface.cursor = 'trim-right';
	else if (outHandle.hovering || outHandle.dragging) surface.cursor = 'trim-left';

	const edge = inHandle.dragging ? 'in' : outHandle.dragging ? 'out' : null;
	if (edge === null) return;

	dragTrim(world, surface, entity, edge, resolution);
}

/**
 * What the clip holds, drawn inside it: what a group has in it, the picture
 * of a still, the audio of a sound, the words of a caption. Each is clipped
 * to the clip's own body by the border that is drawn over it afterwards.
 */
function renderContent(
	world: World,
	scene: Entity,
	surface: TimelineSurfaceState,
	entity: Entity,
	asset: Asset | null,
	style: ClipStyle,
	row: RowCursor,
): void {
	if (isGroup(entity)) {
		renderGroup(world, scene, surface, entity, row);
		return;
	}

	if (isCaption(entity)) {
		renderCaption(world, scene, surface, entity, row);
		return;
	}

	// Too short a row to hold anything but its label.
	const tall = row.height > CLIP_BREAKPOINTS.sm;

	switch (asset?.type) {
		case 'IMAGE':
		case 'SEQUENCE':
		case 'MASK':
			renderStillThumbnails(world, scene, surface, entity, asset, row);
			return;

		case 'AUDIO':
			renderWaveform(world, scene, surface, entity, row, {
				asset,
				color: style.primary ?? style.foreground,
				offsetY: tall ? CLIP_LABEL_HEIGHT : 2,
				padding: 4,
			});
			return;

		case 'VIDEO':
			// A video shows both: its picture along the top of the row, its
			// sound along the bottom. Which of the two the row has room for is
			// the strip's own to work out.
			renderVideoThumbnails(world, scene, surface, entity, asset, row, style.primary ?? style.foreground);
			return;
	}
}

/**
 * What the clip's body means: a click selects it, a drag moves it, and while
 * a marquee is out, being under it does the selecting. One region for all
 * three, since they are all the same rectangle — asking twice would make the
 * pointer think there were two of them.
 *
 * Selection is a document property, so it goes through the editor like every
 * other change: a click in the timeline ends up in the file the same way a
 * click on the canvas does.
 */
function handleBody(
	world: World,
	surface: TimelineSurfaceState,
	entity: Entity,
	left: number,
	width: number,
	row: RowCursor,
	resolution: number,
): void {
	const pointer = surface.pointer!;
	const editor = getDocumentEditor(world);

	const { clicked, dragging, intersectsMarquee } = pointer.region(left, 0, width, row.height);
	const selected = entity.has(Selected);

	// A press that travels starts a move. The press selected the clip first,
	// so a drag of an unselected clip moves that one and a drag of a selected
	// one moves everything selected (see `updateDragGestures`).
	dragClip(world, surface, entity, dragging, resolution);

	// While a marquee is out, the clips it covers are the selection: entering
	// it selects and leaving it deselects, so dragging back the way you came
	// undoes what the drag did.
	if (surface.marquee) {
		if (intersectsMarquee && !selected) editor.select(entity, { extend: true });
		if (!intersectsMarquee && selected) editor.deselect(entity);
		return;
	}

	if (!clicked) return;

	if (pointer.shiftPressed) editor.select(entity, { extend: true });
	else editor.select(entity);
}


const CAPTION_PRESETS: Record<CaptionType, string> = {
	[CaptionType.CLASSIC]: 'Classic',
	[CaptionType.CASCADE]: 'Cascade',
	[CaptionType.SPOTLIGHT]: 'Spotlight',
	[CaptionType.WHISPER]: 'Whisper',
	[CaptionType.PAPER]: 'Paper',
	[CaptionType.GUINEA]: 'Guinea',
	[CaptionType.STARK]: 'Stark',
};


/** Whether a clip is drawn faded: hidden nodes still take up their row. */
export function getClipAlpha(entity: Entity): number {
	return entity.has(Hidden) ? 0.5 : 1;
}
