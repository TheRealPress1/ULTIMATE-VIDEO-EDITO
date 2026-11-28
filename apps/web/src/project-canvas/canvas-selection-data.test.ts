/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import {
  carriedIds,
  countLabel,
  drawnSectionRect,
  duplicateItems,
  itemNoun,
  keepsAspect,
  marqueeHits,
  minSizeOf,
  moveChanges,
  presentIds,
  pressSelection,
  sectionAt,
  rectFromPoints,
  resizeChanges,
  resizeRect,
  selectionBounds,
} from "./canvas-selection-data";

import type { CanvasFile, CanvasItem } from "@diffusionstudio/dapi";

const note = (id: string, x: number, y: number, fields: Record<string, unknown> = {}): CanvasItem => ({ id, type: "note", x, y, w: 100, h: 80, text: id, ...fields }) as CanvasItem;
const section = (id: string, x: number, y: number, w: number, h: number): CanvasItem => ({ id, type: "section", x, y, w, h, title: id });
const video = (id: string, x: number, y: number, w = 320, h = 180): CanvasItem => ({ id, type: "file", x, y, w, h, path: `/clips/${id}.mov`, kind: "video" });
const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });

describe("canvas selection", () => {
  it("spans a rect between two corners whichever way the drag went", () => {
    expect(rectFromPoints({ x: 50, y: 10 }, { x: 10, y: 40 })).toEqual({ x: 10, y: 10, w: 40, h: 30 });
  });

  it("marquees the cards it touches and only the sections it covers", () => {
    const items = [section("s", 0, 0, 1000, 600), note("a", 100, 100), note("b", 500, 500), note("c", 2000, 2000)];
    // Drawn inside the section, over one note and the edge of another.
    expect(marqueeHits(items, { x: 50, y: 50, w: 500, h: 500 })).toEqual(["a", "b"]);
    expect(marqueeHits(items, { x: -10, y: -10, w: 1100, h: 700 })).toEqual(["s", "a", "b"]);
    // Touching is not overlapping.
    expect(marqueeHits(items, { x: 200, y: 100, w: 10, h: 10 })).toEqual([]);
  });

  it("picks on press: replace, shift toggles, a press inside a selection keeps it until released", () => {
    expect(pressSelection(new Set(["a"]), "b", false)).toEqual({ next: ["b"], collapse: false });
    expect(pressSelection(new Set(["a"]), "b", true)).toEqual({ next: ["a", "b"], collapse: false });
    expect(pressSelection(new Set(["a", "b"]), "b", true)).toEqual({ next: ["a"], collapse: false });
    expect(pressSelection(new Set(["a", "b"]), "b", false)).toEqual({ next: ["a", "b"], collapse: true });
    expect(pressSelection(new Set(["b"]), "b", false)).toEqual({ next: ["b"], collapse: false });
  });

  it("finds the smallest section under a click", () => {
    const canvas = canvasOf(section("outer", 0, 0, 1000, 1000), section("inner", 100, 100, 400, 400), note("n", 120, 120));
    expect(sectionAt(canvas, { x: 150, y: 150 })).toBe("inner");
    expect(sectionAt(canvas, { x: 900, y: 900 })).toBe("outer");
    expect(sectionAt(canvas, { x: 1200, y: 10 })).toBeNull();
  });

  it("keeps only the selected ids still on the canvas, in z-order", () => {
    expect(presentIds(canvasOf(note("a", 0, 0), note("b", 0, 0)), new Set(["gone", "b", "a"]))).toEqual(["a", "b"]);
  });

  it("carries what lies fully inside a moving section, nested sections included, once each", () => {
    const canvas = canvasOf(
      section("outer", 0, 0, 1000, 1000),
      section("inner", 100, 100, 400, 400),
      note("deep", 150, 150),
      note("half", 950, 950),
      note("free", 2000, 0),
    );
    expect(carriedIds(canvas, ["outer"])).toEqual(["outer", "inner", "deep"]);
    expect(carriedIds(canvas, ["inner", "deep"])).toEqual(["inner", "deep"]);
    // A card alone never drags its section along.
    expect(carriedIds(canvas, ["deep"])).toEqual(["deep"]);
    expect(carriedIds(canvas, ["free", "missing"])).toEqual(["free"]);
  });

  it("moves from the start positions, rounded and kept on the canvas", () => {
    const start = canvasOf(note("a", 10, 20), note("b", 0, 0));
    expect(moveChanges(start, ["a"], 5.4, -2.6)).toEqual({ a: { x: 15, y: 17 } });
    expect(moveChanges(start, ["a"], 5e9, 0)).toEqual({ a: { x: 1_000_000, y: 20 } });
    expect(moveChanges(start, ["missing"], 1, 1)).toEqual({});
  });

  it("bounds a selection", () => {
    expect(selectionBounds(canvasOf(note("a", 0, 0), note("b", 200, 100)), ["a", "b"])).toEqual({ x: 0, y: 0, w: 300, h: 180 });
    expect(selectionBounds(canvasOf(), ["a"])).toBeNull();
  });

  it("resizes from any corner, the opposite one staying put, never under the minimum", () => {
    const start = { x: 100, y: 100, w: 200, h: 100 };
    const min = { w: 50, h: 40 };
    expect(resizeRect(start, "se", 50, 20, { min })).toEqual({ x: 100, y: 100, w: 250, h: 120 });
    expect(resizeRect(start, "nw", 50, 20, { min })).toEqual({ x: 150, y: 120, w: 150, h: 80 });
    expect(resizeRect(start, "ne", -500, -100, { min })).toEqual({ x: 100, y: 0, w: 50, h: 200 });
    expect(resizeRect(start, "sw", 500, -500, { min })).toEqual({ x: 250, y: 100, w: 50, h: 40 });
  });

  it("keeps a video's proportions, following the axis dragged more, minimum included", () => {
    const clip = video("v", 0, 0, 320, 180);
    expect(keepsAspect(clip)).toBe(true);
    expect(keepsAspect(note("n", 0, 0))).toBe(false);
    const wider = resizeChanges(clip, "se", 160, 0).v as { w: number; h: number };
    expect(wider).toMatchObject({ x: 0, y: 0, w: 480, h: 270 });
    const taller = resizeChanges(clip, "se", 0, 90).v as { w: number; h: number };
    expect(taller).toMatchObject({ w: 480, h: 270 });
    // From the top-left the bottom-right corner stays.
    expect(resizeChanges(clip, "nw", 160, 0).v).toEqual({ x: 160, y: 90, w: 160, h: 90 });
    const tiny = resizeChanges(clip, "se", -1000, -1000).v as { w: number; h: number };
    expect(tiny.w / tiny.h).toBeCloseTo(16 / 9, 1);
    expect(tiny.h).toBeGreaterThanOrEqual(minSizeOf(clip).h);
    // A note stretches freely.
    expect(resizeChanges(note("n", 0, 0), "se", 100, 0).n).toEqual({ x: 0, y: 0, w: 200, h: 80 });
  });

  it("duplicates offset, without ids or the agent tag, keeping unknown fields", () => {
    const canvas = canvasOf(note("a", 0, 0, { by: "agent", color: "yellow", extra: { keep: true } }), note("b", 10, 10));
    const copies = duplicateItems(canvas, ["b", "a"]);
    expect(copies).toEqual([
      { type: "note", x: 24, y: 24, w: 100, h: 80, text: "a", color: "yellow", extra: { keep: true } },
      { type: "note", x: 34, y: 34, w: 100, h: 80, text: "b" },
    ]);
    // A copy, never the stored object itself.
    (copies[0] as unknown as { extra: { keep: boolean } }).extra.keep = false;
    expect((canvas.items[0] as unknown as { extra: { keep: boolean } }).extra.keep).toBe(true);
  });

  it("draws a section from a drag, or a default one from a click", () => {
    expect(drawnSectionRect({ x: 10, y: 10 }, { x: 12, y: 13 })).toEqual({ x: 10, y: 10, w: 640, h: 400 });
    expect(drawnSectionRect({ x: 500, y: 400 }, { x: 100, y: 100 })).toEqual({ x: 100, y: 100, w: 400, h: 300 });
    expect(drawnSectionRect({ x: 0, y: 0 }, { x: 100, y: 20 })).toEqual({ x: 0, y: 0, w: 240, h: 160 });
  });

  it("names steps by what they change", () => {
    expect(countLabel("Move", 1, "note")).toBe("Move note");
    expect(countLabel("Move", 3)).toBe("Move 3 items");
    expect(itemNoun(video("v", 0, 0))).toBe("video");
    expect(itemNoun({ id: "d", type: "file", x: 0, y: 0, w: 1, h: 1, path: "a.pdf", kind: "document" })).toBe("file");
    expect(itemNoun(undefined)).toBe("item");
  });
});
