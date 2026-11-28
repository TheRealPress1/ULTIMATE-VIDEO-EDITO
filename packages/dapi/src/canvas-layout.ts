/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where things go on a canvas, shared by the Canvas page (drops, pastes,
// new notes) and canvas_edit (an agent adding cards without coordinates), so
// an agent's card lands where a person would have put it: beside the card it
// is about, inside the section it belongs to, never on top of another card.
// Sections are areas, not cards: they hold items and never block a spot.
// Canvas units throughout (CSS pixels at 100% zoom). Pure.

import type { CanvasFile, CanvasItem, CanvasItemType, CanvasSection, FileKind } from "./canvas";

export type CanvasPoint = { x: number; y: number };
export type CanvasSize = { w: number; h: number };
export type CanvasRect = CanvasPoint & CanvasSize;

/** The space kept between cards placed for you. */
export const CANVAS_GAP = 40;

/** The space kept inside a section's left, right and bottom edges. */
export const CANVAS_SECTION_PADDING = 40;

/** The space kept at the top of a section for its title strip. */
export const CANVAS_SECTION_HEADER = 64;

const right = (rect: CanvasRect) => rect.x + rect.w;
const bottom = (rect: CanvasRect) => rect.y + rect.h;
const area = (rect: CanvasRect) => rect.w * rect.h;

/** The smallest rectangle holding every one of `rects`; null for none. */
export function boundsOf(rects: readonly CanvasRect[]): CanvasRect | null {
  if (!rects.length) return null;
  let left = Infinity;
  let top = Infinity;
  let far = -Infinity;
  let low = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    far = Math.max(far, right(rect));
    low = Math.max(low, bottom(rect));
  }
  return { x: left, y: top, w: far - left, h: low - top };
}

/** Whether `inner` lies fully inside `outer` (edges may touch). */
export function containsRect(outer: CanvasRect, inner: CanvasRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);
}

/** Whether `a` and `b` overlap, or come closer than `gap`; rectangles that only touch do not overlap. */
export function rectsOverlap(a: CanvasRect, b: CanvasRect, gap = 0): boolean {
  return a.x < right(b) + gap && b.x < right(a) + gap && a.y < bottom(b) + gap && b.y < bottom(a) + gap;
}

/**
 * The items fully inside section `sectionId`, in z-order: what moves with it.
 * Includes smaller sections inside it (and so their items). Empty when the
 * id is not a section.
 */
export function itemsInSection(canvas: CanvasFile, sectionId: string): CanvasItem[] {
  const section = canvas.items.find((item) => item.id === sectionId);
  if (!section || section.type !== "section") return [];
  return canvas.items.filter((item) => item.id !== sectionId && containsRect(section, item));
}

/**
 * The section that holds item `itemId`: the smallest one it lies fully
 * inside (the topmost of equal ones), or null when none does.
 */
export function sectionOf(canvas: CanvasFile, itemId: string): CanvasSection | null {
  const item = canvas.items.find((candidate) => candidate.id === itemId);
  if (!item) return null;
  let best: CanvasSection | null = null;
  for (const candidate of canvas.items) {
    if (candidate.type !== "section" || candidate.id === itemId || !containsRect(candidate, item)) continue;
    if (!best || area(candidate) <= area(best)) best = candidate;
  }
  return best;
}

export type PlaceOptions = {
  /** Beside this item: to its right, top-aligned with it, further right past whatever is in the way. */
  near?: string;
  /** Inside this section: rows from its top-left, left to right, below its title strip. */
  in?: string;
  /** Here (the new item's top-left), or the nearest free spot to its right. */
  at?: CanvasPoint;
  /** The space to keep from other cards; CANVAS_GAP by default. 0 allows touching. */
  gap?: number;
};

/**
 * A top-left for a new item of `size` that overlaps no card (sections do not
 * count: an item may sit in one). `in` wins over `near` (which then only
 * sets where the search starts, when it lies in that section), `near` over
 * `at`; with none of them, or ids that are not on the canvas, the spot is to
 * the right of everything, top-aligned with it ({x: 0, y: 0} on an empty
 * canvas).
 *
 * A section too full for the item gets it in a new row under its content,
 * which may hang out of the section's bottom: grow the section if it must
 * hold it.
 */
export function placeNew(canvas: CanvasFile, size: CanvasSize, options: PlaceOptions = {}): CanvasPoint {
  const gap = Math.max(0, options.gap ?? CANVAS_GAP);
  const cards = canvas.items.filter((item) => item.type !== "section");
  const find = (id: string | undefined) => (id === undefined ? undefined : canvas.items.find((item) => item.id === id));
  const near = find(options.near);
  const section = find(options.in);

  if (section?.type === "section") {
    const inner = {
      x: section.x + CANVAS_SECTION_PADDING,
      y: section.y + CANVAS_SECTION_HEADER,
      w: Math.max(0, section.w - 2 * CANVAS_SECTION_PADDING),
      h: Math.max(0, section.h - CANVAS_SECTION_HEADER - CANVAS_SECTION_PADDING),
    };
    const start = near && near.id !== section.id && containsRect(section, near) ? { x: right(near) + gap, y: near.y } : inner;
    return scanRows(cards, size, start, inner, gap);
  }
  if (near) return scanRight(cards, size, { x: right(near) + gap, y: near.y }, gap);
  if (options.at) return scanRight(cards, size, options.at, gap);
  const bounds = boundsOf(canvas.items);
  return bounds ? { x: right(bounds) + gap, y: bounds.y } : { x: 0, y: 0 };
}

/** The first free spot from `start` rightwards along its row. */
function scanRight(cards: readonly CanvasRect[], size: CanvasSize, start: CanvasPoint, gap: number): CanvasPoint {
  let x = start.x;
  for (;;) {
    const rect = { x, y: start.y, ...size };
    const blocking = cards.filter((card) => rectsOverlap(rect, card, gap));
    if (!blocking.length) return { x, y: start.y };
    // Past the furthest card in the way; each step passes at least one card, so this ends.
    x = Math.max(...blocking.map((card) => right(card) + gap));
  }
}

/**
 * The first free spot in rows across `inner`, starting at `start` in the
 * first row and at `inner`'s left edge after. A row ends where the item no
 * longer fits before `inner`'s right edge; the next starts below the cards
 * that were in the way. An item wider than `inner` takes the first free spot
 * at its left edge.
 */
function scanRows(cards: readonly CanvasRect[], size: CanvasSize, start: CanvasPoint, inner: CanvasRect, gap: number): CanvasPoint {
  const limit = right(inner);
  let y = start.y;
  let rowStart = start.x;
  for (;;) {
    let x = rowStart;
    let next = Infinity;
    for (;;) {
      const rect = { x, y, ...size };
      const blocking = cards.filter((card) => rectsOverlap(rect, card, gap));
      if (!blocking.length) {
        if (x + size.w <= limit || x === inner.x) return { x, y };
        break;
      }
      // Every card in the way reaches below `y`, so the next row is lower.
      next = Math.min(next, ...blocking.map((card) => bottom(card) + gap));
      x = Math.max(...blocking.map((card) => right(card) + gap));
      if (x + size.w > limit) break;
    }
    y = Number.isFinite(next) ? next : y + size.h + gap;
    rowStart = inner.x;
  }
}

export type GridOptions = {
  /** Cards per row; by default about as many as rows (ceil of the square root). */
  columns?: number;
  /** The space between cells; CANVAS_GAP by default. */
  gap?: number;
};

const columnsFor = (n: number, options: GridOptions) =>
  Math.max(1, Math.min(n, Math.floor(options.columns ?? Math.ceil(Math.sqrt(n)))));

/**
 * Top-lefts for `n` cards in a grid of `cell`-sized cells from `origin`, row
 * by row: where a multi-file drop lands. Use the largest card's size as the
 * cell; smaller cards sit at their cell's top-left.
 */
export function gridLayout(n: number, cell: CanvasSize, origin: CanvasPoint, options: GridOptions = {}): CanvasPoint[] {
  const count = Math.max(0, Math.floor(n));
  const gap = options.gap ?? CANVAS_GAP;
  const columns = columnsFor(count, options);
  return Array.from({ length: count }, (_, index) => ({
    x: origin.x + (index % columns) * (cell.w + gap),
    y: origin.y + Math.floor(index / columns) * (cell.h + gap),
  }));
}

/** The size of the grid gridLayout makes, for finding it a free spot with placeNew. */
export function gridSize(n: number, cell: CanvasSize, options: GridOptions = {}): CanvasSize {
  const count = Math.max(0, Math.floor(n));
  if (!count) return { w: 0, h: 0 };
  const gap = options.gap ?? CANVAS_GAP;
  const columns = columnsFor(count, options);
  const rows = Math.ceil(count / columns);
  return { w: columns * cell.w + (columns - 1) * gap, h: rows * cell.h + (rows - 1) * gap };
}

const SIZES: Record<Exclude<CanvasItemType, "file"> | FileKind, CanvasSize> = {
  note: { w: 240, h: 180 },
  section: { w: 960, h: 600 },
  link: { w: 320, h: 260 },
  video: { w: 320, h: 180 },
  image: { w: 240, h: 180 },
  audio: { w: 280, h: 80 },
  document: { w: 200, h: 260 },
  folder: { w: 200, h: 140 },
  other: { w: 200, h: 140 },
};

/**
 * The size a new item starts at, by item type or, for file cards, by kind
 * ("file" alone is "other"). Media cards are resized to their aspect once
 * it is known.
 */
export function defaultSize(kind: CanvasItemType | FileKind): CanvasSize {
  return { ...(kind === "file" ? SIZES.other : SIZES[kind]) };
}
