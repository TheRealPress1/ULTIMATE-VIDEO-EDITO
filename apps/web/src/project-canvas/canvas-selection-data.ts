/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Canvas surface's hands do to items, apart from the components so
// it is tested without rendering: clicks and the marquee pick items, a drag
// or a nudge moves the selection and whatever its sections hold, a corner
// handle resizes (media keeping its proportions), ⌘D copies. Canvas units
// throughout. Pure: canvases in, changes out; the session applies them.

import { CANVAS_COORD_MAX, CANVAS_EXTENT_MAX, boundsOf, containsRect, itemsInSection, rectsOverlap } from "@diffusionstudio/dapi";

import type { CanvasFile, CanvasItem, CanvasPoint, CanvasRect, CanvasSize } from "@diffusionstudio/dapi";
import type { CanvasChanges, NewCanvasItem } from "./types";

/** The rectangle two corners span, whichever way the drag went. */
export function rectFromPoints(a: CanvasPoint, b: CanvasPoint): CanvasRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/**
 * What a marquee picks: every card it touches, and the sections it wholly
 * covers. A section is an area the marquee is often drawn inside of, to pick
 * its cards; touching it must not pick the whole area too.
 */
export function marqueeHits(items: readonly CanvasItem[], marquee: CanvasRect): string[] {
  return items.filter((item) => (item.type === "section" ? containsRect(marquee, item) : rectsOverlap(marquee, item))).map((item) => item.id);
}

/**
 * The selection a press on item `id` makes. Shift toggles it. A press on an
 * item already in a larger selection keeps the selection (the drag that may
 * follow moves all of it) and asks to `collapse` to the item alone if the
 * press ends without a drag, as in Figma and Finder.
 */
export function pressSelection(current: ReadonlySet<string>, id: string, shift: boolean): { next: string[]; collapse: boolean } {
  if (shift) return { next: current.has(id) ? [...current].filter((other) => other !== id) : [...current, id], collapse: false };
  if (current.has(id)) return { next: [...current], collapse: current.size > 1 };
  return { next: [id], collapse: false };
}

/**
 * The section a click at `point` lands in: the smallest one holding it (the
 * topmost of equal ones), or null. A section's body lets presses through to
 * the canvas so a marquee can start inside it; a click there picks it.
 */
export function sectionAt(canvas: CanvasFile, point: CanvasPoint): string | null {
  let best: CanvasItem | null = null;
  for (const item of canvas.items) {
    if (item.type !== "section") continue;
    if (point.x < item.x || point.y < item.y || point.x > item.x + item.w || point.y > item.y + item.h) continue;
    if (!best || item.w * item.h <= best.w * best.h) best = item;
  }
  return best?.id ?? null;
}

/** The ids in `selection` that are still on `canvas`, in z-order. */
export function presentIds(canvas: CanvasFile, selection: ReadonlySet<string>): string[] {
  return canvas.items.filter((item) => selection.has(item.id)).map((item) => item.id);
}

/**
 * What moves with the selection: the selected items and everything lying
 * fully inside a selected section (smaller sections and their cards too),
 * each once, in z-order.
 */
export function carriedIds(canvas: CanvasFile, ids: Iterable<string>): string[] {
  const moving = new Set<string>();
  for (const id of ids) {
    const item = canvas.items.find((candidate) => candidate.id === id);
    if (!item) continue;
    moving.add(id);
    if (item.type === "section") for (const inner of itemsInSection(canvas, id)) moving.add(inner.id);
  }
  return canvas.items.filter((item) => moving.has(item.id)).map((item) => item.id);
}

const clampCoord = (value: number) => Math.round(Math.min(CANVAS_COORD_MAX, Math.max(-CANVAS_COORD_MAX, value)));

/** Moves `ids` by (dx, dy) from where they are on `start`, rounded to whole units. */
export function moveChanges(start: CanvasFile, ids: readonly string[], dx: number, dy: number): CanvasChanges {
  const wanted = new Set(ids);
  const changes: Record<string, { x: number; y: number }> = {};
  for (const item of start.items) {
    if (!wanted.has(item.id)) continue;
    changes[item.id] = { x: clampCoord(item.x + dx), y: clampCoord(item.y + dy) };
  }
  return changes;
}

/** The smallest rectangle holding the items `ids`; null when none of them is on the canvas. */
export function selectionBounds(canvas: CanvasFile, ids: Iterable<string>): CanvasRect | null {
  const wanted = new Set(ids);
  return boundsOf(canvas.items.filter((item) => wanted.has(item.id)));
}

export type Corner = "nw" | "ne" | "sw" | "se";

/** Whether resizing keeps the item's proportions: pictures and videos do, so they are never stretched. */
export const keepsAspect = (item: CanvasItem): boolean => item.type === "file" && (item.kind === "video" || item.kind === "image");

/** The smallest an item can be resized to: enough for its title, its text or a usable thumbnail. */
export function minSizeOf(item: CanvasItem): CanvasSize {
  switch (item.type) {
    case "section": return { w: 240, h: 160 };
    case "note": return { w: 120, h: 72 };
    case "link": return { w: 200, h: 96 };
    default: return item.kind === "audio" ? { w: 180, h: 64 } : { w: 96, h: 64 };
  }
}

/**
 * `start` resized by dragging its `corner` by (dx, dy): the opposite corner
 * stays put, the size never goes under `min`. With `aspect` (width ÷ height)
 * the corner follows whichever axis the drag changed more and the other one
 * keeps the proportion, the minimum included.
 */
export function resizeRect(start: CanvasRect, corner: Corner, dx: number, dy: number, options: { min: CanvasSize; aspect?: number }): CanvasRect {
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  let w = start.w + (west ? -dx : dx);
  let h = start.h + (north ? -dy : dy);
  const aspect = options.aspect;
  if (aspect && aspect > 0 && Number.isFinite(aspect)) {
    // The axis that grew (or shrank) more by proportion leads.
    if (Math.abs(w / start.w - 1) >= Math.abs(h / start.h - 1)) h = w / aspect;
    else w = h * aspect;
    const scale = Math.max(1, options.min.w / w, options.min.h / h);
    w *= scale;
    h *= scale;
    const largest = Math.min(1, CANVAS_EXTENT_MAX / w, CANVAS_EXTENT_MAX / h);
    w *= largest;
    h *= largest;
  } else {
    w = Math.min(CANVAS_EXTENT_MAX, Math.max(options.min.w, w));
    h = Math.min(CANVAS_EXTENT_MAX, Math.max(options.min.h, h));
  }
  w = Math.round(w);
  h = Math.round(h);
  return { x: west ? start.x + start.w - w : start.x, y: north ? start.y + start.h - h : start.y, w, h };
}

/** The resize of one item as changes, its proportions kept when it is media. */
export function resizeChanges(start: CanvasItem, corner: Corner, dx: number, dy: number): CanvasChanges {
  const rect = resizeRect(start, corner, dx, dy, { min: minSizeOf(start), aspect: keepsAspect(start) ? start.w / start.h : undefined });
  return { [start.id]: rect };
}

/** How far a ⌘D copy lands from its original, right and down. */
export const DUPLICATE_OFFSET = 24;

/**
 * Copies of the items `ids`, offset so they show, in z-order, ready for
 * session.add (which gives them ids). A copy is the user's own, even of an
 * agent's card, so it does not carry the agent tag.
 */
export function duplicateItems(canvas: CanvasFile, ids: Iterable<string>, offset = DUPLICATE_OFFSET): NewCanvasItem[] {
  const wanted = new Set(ids);
  return canvas.items
    .filter((item) => wanted.has(item.id))
    .map((item) => {
      const copy = JSON.parse(JSON.stringify(item)) as Partial<CanvasItem>;
      delete copy.id;
      delete copy.by;
      return { ...copy, x: clampCoord(item.x + offset), y: clampCoord(item.y + offset) } as NewCanvasItem;
    });
}

/** The default size of a section drawn with a click rather than a drag. */
export const SECTION_CLICK_SIZE: CanvasSize = { w: 640, h: 400 };

/**
 * The section a Section-tool drag from `from` to `to` draws: the rectangle
 * between them, at least the smallest section; a click (a drag under 8
 * units) draws a default-size one with its top-left there.
 */
export function drawnSectionRect(from: CanvasPoint, to: CanvasPoint): CanvasRect {
  const rect = rectFromPoints(from, to);
  if (rect.w < 8 && rect.h < 8) return { x: Math.round(from.x), y: Math.round(from.y), ...SECTION_CLICK_SIZE };
  return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(Math.max(240, rect.w)), h: Math.round(Math.max(160, rect.h)) };
}

/** The label of a step that changes `count` items: "Move note", "Move 3 items". */
export function countLabel(verb: string, count: number, one = "item"): string {
  return count === 1 ? `${verb} ${one}` : `${verb} ${count} items`;
}

/** The noun for one item in a history label. */
export function itemNoun(item: CanvasItem | undefined): string {
  if (!item) return "item";
  if (item.type === "file") return item.kind === "folder" ? "folder" : item.kind === "other" || item.kind === "document" ? "file" : item.kind;
  return item.type;
}
