/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import {
  CANVAS_GAP,
  CANVAS_SECTION_HEADER,
  CANVAS_SECTION_PADDING,
  boundsOf,
  containsRect,
  defaultSize,
  gridLayout,
  gridSize,
  itemsInSection,
  placeNew,
  rectsOverlap,
  sectionOf,
} from "./canvas-layout";

import type { CanvasFile, CanvasItem } from "./canvas";
import type { CanvasRect, CanvasSize } from "./canvas-layout";

const note = (id: string, x: number, y: number, w = 100, h = 100): CanvasItem => ({ id, type: "note", x, y, w, h, text: "" });
const section = (id: string, x: number, y: number, w: number, h: number): CanvasItem => ({ id, type: "section", x, y, w, h, title: id });
const canvas = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const cards = (file: CanvasFile) => file.items.filter((item) => item.type !== "section");
const at = (point: { x: number; y: number }, size: CanvasSize): CanvasRect => ({ ...point, ...size });

/** A small deterministic random so a failure can be replayed. */
function seeded(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

describe("bounds and containment", () => {
  it("bounds every rectangle", () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([note("a", 10, 20, 30, 40), note("b", -5, 100, 10, 10)])).toEqual({ x: -5, y: 20, w: 45, h: 90 });
  });

  it("treats touching rectangles as apart unless a gap is asked for", () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    expect(rectsOverlap(a, { x: 100, y: 0, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap(a, { x: 100, y: 0, w: 10, h: 10 }, 1)).toBe(true);
    expect(rectsOverlap(a, { x: 99, y: 99, w: 10, h: 10 })).toBe(true);
    expect(containsRect(a, { x: 0, y: 0, w: 100, h: 100 })).toBe(true);
    expect(containsRect(a, { x: 1, y: 1, w: 100, h: 10 })).toBe(false);
  });
});

describe("sections", () => {
  const file = canvas(
    section("s_big", 0, 0, 2000, 2000),
    section("s_small", 100, 100, 500, 500),
    note("n_in_small", 150, 200),
    note("n_in_big", 1000, 1000),
    note("n_across", 550, 150),
    note("n_out", 3000, 0),
  );

  it("holds the items fully inside, smaller sections and their items included", () => {
    expect(itemsInSection(file, "s_small").map((item) => item.id)).toEqual(["n_in_small"]);
    expect(itemsInSection(file, "s_big").map((item) => item.id)).toEqual(["s_small", "n_in_small", "n_in_big", "n_across"]);
    expect(itemsInSection(file, "n_out")).toEqual([]);
    expect(itemsInSection(file, "missing")).toEqual([]);
  });

  it("names the smallest section holding an item", () => {
    expect(sectionOf(file, "n_in_small")?.id).toBe("s_small");
    expect(sectionOf(file, "n_across")?.id).toBe("s_big");
    expect(sectionOf(file, "s_small")?.id).toBe("s_big");
    expect(sectionOf(file, "n_out")).toBeNull();
    expect(sectionOf(file, "s_big")).toBeNull();
  });
});

describe("placeNew", () => {
  const size = { w: 100, h: 100 };

  it("puts the first item at the origin and the next to the right of everything, top-aligned", () => {
    expect(placeNew(canvas(), size)).toEqual({ x: 0, y: 0 });
    expect(placeNew(canvas(note("a", 0, 50), note("b", 200, -30, 50, 50)), size)).toEqual({ x: 250 + CANVAS_GAP, y: -30 });
  });

  it("goes right of `near`, past whatever is in the way", () => {
    const file = canvas(note("a", 0, 0), note("b", 140, 0), note("c", 280, 50));
    expect(placeNew(file, size, { near: "a" })).toEqual({ x: 280 + 100 + CANVAS_GAP, y: 0 });
    expect(placeNew(canvas(note("a", 0, 0)), size, { near: "a" })).toEqual({ x: 100 + CANVAS_GAP, y: 0 });
  });

  it("lands on `at` when it is free and moves right when it is not", () => {
    const file = canvas(note("a", 0, 0));
    expect(placeNew(file, size, { at: { x: 500, y: 500 } })).toEqual({ x: 500, y: 500 });
    expect(placeNew(file, size, { at: { x: 50, y: 50 } })).toEqual({ x: 100 + CANVAS_GAP, y: 50 });
    expect(placeNew(file, size, { at: { x: 50, y: 50 }, gap: 0 })).toEqual({ x: 100, y: 50 });
  });

  it("fills a section row by row below its title, and never blocks on the section itself", () => {
    const s = section("s", 0, 0, 2 * CANVAS_SECTION_PADDING + 2 * size.w + CANVAS_GAP, 1000);
    const first = placeNew(canvas(s), size, { in: "s" });
    expect(first).toEqual({ x: CANVAS_SECTION_PADDING, y: CANVAS_SECTION_HEADER });
    const one = canvas(s, note("a", first.x, first.y));
    const second = placeNew(one, size, { in: "s" });
    expect(second).toEqual({ x: CANVAS_SECTION_PADDING + size.w + CANVAS_GAP, y: CANVAS_SECTION_HEADER });
    const two = canvas(s, note("a", first.x, first.y), note("b", second.x, second.y));
    expect(placeNew(two, size, { in: "s" })).toEqual({ x: CANVAS_SECTION_PADDING, y: CANVAS_SECTION_HEADER + size.h + CANVAS_GAP });
    for (const file of [one, two]) expect(sectionOf({ ...file, items: [...file.items, note("new", ...Object.values(placeNew(file, size, { in: "s" })) as [number, number])] }, "new")?.id).toBe("s");
  });

  it("starts beside `near` inside a section and wraps at its edge", () => {
    const s = section("s", 0, 0, 600, 1000);
    const file = canvas(s, note("a", 40, 64), note("b", 440, 64));
    expect(placeNew(file, size, { in: "s", near: "a" })).toEqual({ x: 180, y: 64 });
    // Right of b there is no room before the section's edge: the next row.
    expect(placeNew(file, size, { in: "s", near: "b" })).toEqual({ x: CANVAS_SECTION_PADDING, y: 64 + 100 + CANVAS_GAP });
  });

  it("gives an item wider than the section the first free spot at its left edge", () => {
    const s = section("s", 0, 0, 300, 300);
    expect(placeNew(canvas(s), { w: 1000, h: 50 }, { in: "s" })).toEqual({ x: CANVAS_SECTION_PADDING, y: CANVAS_SECTION_HEADER });
  });

  it("ignores ids that are not there", () => {
    expect(placeNew(canvas(note("a", 0, 0)), size, { near: "nope", in: "nope" })).toEqual({ x: 100 + CANVAS_GAP, y: 0 });
    expect(placeNew(canvas(note("a", 0, 0)), size, { in: "a" })).toEqual({ x: 100 + CANVAS_GAP, y: 0 });
  });

  it("never overlaps a card, whatever the canvas (randomized)", () => {
    const random = seeded(7);
    for (let round = 0; round < 300; round++) {
      const items: CanvasItem[] = [section("s", Math.floor(random() * 400), Math.floor(random() * 400), 200 + Math.floor(random() * 900), 200 + Math.floor(random() * 900))];
      const count = Math.floor(random() * 40);
      for (let index = 0; index < count; index++) {
        items.push(note(`n_${index}`, Math.floor(random() * 1600) - 200, Math.floor(random() * 1600) - 200, 20 + Math.floor(random() * 300), 20 + Math.floor(random() * 300)));
      }
      const file = canvas(...items);
      const want = { w: 20 + Math.floor(random() * 400), h: 20 + Math.floor(random() * 300) };
      const near = count ? `n_${Math.floor(random() * count)}` : undefined;
      const options = [{}, { near }, { in: "s" }, { in: "s", near }, { at: { x: Math.floor(random() * 1000), y: Math.floor(random() * 1000) } }, { at: { x: 0, y: 0 }, gap: 0 }];
      for (const option of options) {
        const spot = placeNew(file, want, option);
        const gap = "gap" in option ? 0 : CANVAS_GAP;
        for (const card of cards(file)) expect(rectsOverlap(at(spot, want), card, gap), `round ${round} ${JSON.stringify(option)}`).toBe(false);
      }
    }
  });
});

describe("grids", () => {
  it("lays cards out row by row, about square", () => {
    const cell = { w: 320, h: 180 };
    expect(gridLayout(0, cell, { x: 0, y: 0 })).toEqual([]);
    expect(gridLayout(1, cell, { x: 10, y: 20 })).toEqual([{ x: 10, y: 20 }]);
    const four = gridLayout(4, cell, { x: 0, y: 0 });
    expect(four).toEqual([{ x: 0, y: 0 }, { x: 360, y: 0 }, { x: 0, y: 220 }, { x: 360, y: 220 }]);
    expect(gridLayout(5, cell, { x: 0, y: 0 }).map((point) => point.y)).toEqual([0, 0, 0, 220, 220]);
    expect(gridLayout(3, cell, { x: 0, y: 0 }, { columns: 3, gap: 0 })).toEqual([{ x: 0, y: 0 }, { x: 320, y: 0 }, { x: 640, y: 0 }]);
  });

  it("measures the grid it makes", () => {
    const cell = { w: 100, h: 50 };
    for (const n of [1, 2, 3, 5, 10]) {
      const points = gridLayout(n, cell, { x: 0, y: 0 });
      expect(boundsOf(points.map((point) => ({ ...point, ...cell }))), `n=${n}`).toEqual({ x: 0, y: 0, ...gridSize(n, cell) });
    }
    expect(gridSize(0, cell)).toEqual({ w: 0, h: 0 });
  });

  it("gives every kind a positive default size, and a copy", () => {
    for (const kind of ["note", "section", "file", "link", "video", "image", "audio", "document", "folder", "other"] as const) {
      const size = defaultSize(kind);
      expect(size.w > 0 && size.h > 0, kind).toBe(true);
    }
    defaultSize("note").w = 1;
    expect(defaultSize("note").w).toBe(240);
  });
});
