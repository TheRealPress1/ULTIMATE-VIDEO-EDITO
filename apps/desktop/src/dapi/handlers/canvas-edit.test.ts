/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { CANVAS_SECTION_HEADER, CANVAS_SECTION_PADDING, containsRect, rectsOverlap, toolByName } from "@diffusionstudio/dapi";
import { applyCanvasActions, noteHeight } from "./canvas-edit";

import type { CanvasEditAction, CanvasFile, CanvasItem } from "@diffusionstudio/dapi";
import type { CanvasEditInputs } from "./canvas-edit";

const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const note = (id: string, x: number, y: number, extra: Partial<CanvasItem> = {}): CanvasItem => ({ id, type: "note", x, y, w: 240, h: 180, text: id, ...extra }) as CanvasItem;
const section = (id: string, x: number, y: number, w: number, h: number): CanvasItem => ({ id, type: "section", x, y, w, h, title: id });
const clip = (id: string, x: number, y: number): CanvasItem => ({ id, type: "file", x, y, w: 320, h: 180, path: `/footage/${id}.mov`, kind: "video" });

let seed = 0;
const inputs = (extra: Partial<CanvasEditInputs> = {}): CanvasEditInputs => ({
  files: new Map(),
  previews: new Map(),
  random: () => ((seed = (seed * 9301 + 49297) % 233280) / 233280),
  ...extra,
});
/** Actions as the tool's schema parses them, defaults and all. */
const parse = (...actions: unknown[]): CanvasEditAction[] =>
  toolByName("canvas_edit").input.parse({ project: "/p", actions }).actions;
const run = (canvas: CanvasFile, actions: unknown[], extra?: Partial<CanvasEditInputs>) => applyCanvasActions(canvas, parse(...actions), inputs(extra));
const byId = (canvas: CanvasFile, id: string) => canvas.items.find((item) => item.id === id)!;

describe("canvas_edit actions", () => {
  it("adds agent notes where a person would put them, never on top of a card", () => {
    const start = canvasOf(note("a", 0, 0), note("b", 300, 0));
    const { canvas, results, touched } = run(start, [{ action: "add_note", text: "Open on the shoe" }, { action: "add_note", text: "Beside a", near: "a" }]);
    const [first, second] = results.map((result) => byId(canvas, result.id));
    expect(first).toMatchObject({ type: "note", by: "agent", text: "Open on the shoe", x: 580, y: 0 });
    // Right of `a`, past `b` and the note just added.
    expect(second!.x).toBeGreaterThan(first!.x);
    for (const card of canvas.items) for (const other of canvas.items) if (card !== other) expect(rectsOverlap(card, other)).toBe(false);
    expect(touched).toEqual(results.map((result) => result.id));
    expect(results[0]!.id).toMatch(/^n_[0-9a-z]{6}$/);
    // The canvas it was given is left as read.
    expect(start.items).toHaveLength(2);
  });

  it("grows a long note to fit, and keeps a short one at the default size", () => {
    expect(noteHeight("Short", 240)).toBe(180);
    const long = Array(30).fill("- a shot on the list").join("\n");
    expect(noteHeight(long, 240)).toBeGreaterThan(500);
    const { canvas, results } = run(canvasOf(), [{ action: "add_note", text: long }, { action: "add_note", text: "Sized", w: 400, h: 90 }]);
    expect(byId(canvas, results[0]!.id).h).toBe(noteHeight(long, 240));
    expect(byId(canvas, results[1]!.id)).toMatchObject({ w: 400, h: 90 });
  });

  it("places into a section below its title and grows the section when it is full", () => {
    const start = canvasOf(section("s", 0, 0, 500, 300));
    const { canvas, results } = run(start, [
      { action: "add_note", text: "one", section: "s" },
      { action: "add_note", text: "two", section: "s" },
      { action: "add_note", text: "three", section: "s" },
    ]);
    const box = byId(canvas, "s");
    const first = byId(canvas, results[0]!.id);
    expect(first).toMatchObject({ x: CANVAS_SECTION_PADDING, y: CANVAS_SECTION_HEADER });
    for (const result of results) expect(containsRect(box, byId(canvas, result.id)), result.id).toBe(true);
    expect(box.h).toBeGreaterThan(300);
    expect(box.w).toBe(500);
  });

  it("lets later actions name an item made earlier in the same call by the id it was given", () => {
    const { canvas } = run(canvasOf(clip("a", 0, 0)), [
      { action: "add_section", id: "moments", title: "Moments", at: { x: 0, y: 400 } },
      { action: "add_note", id: "why", text: "Why these", section: "moments" },
      { action: "add_note", text: "Beside why", near: "why" },
    ]);
    expect(containsRect(byId(canvas, "moments"), byId(canvas, "why"))).toBe(true);
    expect(() => run(canvasOf(note("taken", 0, 0)), [{ action: "add_note", id: "taken", text: "again" }])).toThrow(/already on the canvas/);
  });

  it("draws a section around existing items so they become its content", () => {
    const start = canvasOf(clip("a", 100, 100), clip("b", 500, 100), note("c", 2000, 2000));
    const { canvas, results } = run(start, [{ action: "add_section", title: "Footage", around: ["a", "b"], color: "blue" }]);
    const box = byId(canvas, results[0]!.id);
    expect(box).toMatchObject({ type: "section", title: "Footage", color: "blue", by: "agent", x: 100 - CANVAS_SECTION_PADDING, y: 100 - CANVAS_SECTION_HEADER });
    expect(containsRect(box, byId(canvas, "a")) && containsRect(box, byId(canvas, "b"))).toBe(true);
    expect(containsRect(box, byId(canvas, "c"))).toBe(false);
  });

  it("moves a section with what lies inside it, and nothing else", () => {
    const start = canvasOf(section("s", 0, 0, 800, 400), clip("in", 40, 64), clip("out", 1000, 64));
    const { canvas, touched } = run(start, [{ action: "move", id: "s", x: 100, y: 1000 }]);
    expect(byId(canvas, "s")).toMatchObject({ x: 100, y: 1000 });
    expect(byId(canvas, "in")).toMatchObject({ x: 140, y: 1064 });
    expect(byId(canvas, "out")).toMatchObject({ x: 1000, y: 64 });
    expect(touched.sort()).toEqual(["in", "s"]);
  });

  it("moves an item into a section, never into itself", () => {
    const start = canvasOf(section("s", 0, 0, 800, 400), section("inner", 40, 64, 300, 200), note("n", 2000, 0));
    const { canvas } = run(start, [{ action: "move", id: "n", section: "s" }]);
    expect(containsRect(byId(canvas, "s"), byId(canvas, "n"))).toBe(true);
    expect(() => run(start, [{ action: "move", id: "s", section: "inner" }])).toThrow(/cannot move into itself/);
  });

  it("resizes, recolors notes and sections only, and updates only notes", () => {
    const start = canvasOf(note("n", 0, 0, { color: "yellow" }), section("s", 0, 400, 600, 300), clip("c", 800, 0));
    const { canvas } = run(start, [
      { action: "resize", id: "c", w: 640, h: 360 },
      { action: "set_color", id: "s", color: "green" },
      { action: "set_color", id: "n", color: "default" },
      { action: "update_note", id: "n", text: "Rewritten" },
    ]);
    expect(byId(canvas, "c")).toMatchObject({ w: 640, h: 360 });
    expect(byId(canvas, "s")).toMatchObject({ color: "green" });
    expect(byId(canvas, "n")).toMatchObject({ text: "Rewritten" });
    expect(byId(canvas, "n")).not.toHaveProperty("color");
    expect(() => run(start, [{ action: "set_color", id: "c", color: "red" }])).toThrow(/only notes and sections have a color/);
    expect(() => run(start, [{ action: "update_note", id: "s", text: "x" }])).toThrow(/not a note/);
  });

  it("removes only the agent's own items unless forced, and says which action failed", () => {
    const start = canvasOf(note("mine", 0, 0), note("agents", 300, 0, { by: "agent" }));
    const { canvas, removed } = run(start, [{ action: "remove", id: "agents" }]);
    expect(removed).toEqual(["agents"]);
    expect(canvas.items.map((item) => item.id)).toEqual(["mine"]);
    expect(() => run(start, [{ action: "add_note", text: "ok" }, { action: "remove", id: "mine" }])).toThrow(/^actions\[1\] \(remove\): "mine" is the user's note.*Nothing was changed\.$/);
    expect(run(start, [{ action: "remove", id: "mine", force: true }]).removed).toEqual(["mine"]);
  });

  it("names a missing item and a non-section by what they are", () => {
    const start = canvasOf(note("n", 0, 0));
    expect(() => run(start, [{ action: "move", id: "gone", x: 0, y: 0 }])).toThrow(/No item "gone" is on the canvas/);
    expect(() => run(start, [{ action: "add_note", text: "x", near: "gone" }])).toThrow(/No item "gone"/);
    expect(() => run(start, [{ action: "add_note", text: "x", section: "n" }])).toThrow(/"n" is a note, not a section/);
  });

  it("makes file cards and moments from what the handler found, and moments only of media", () => {
    const files = new Map([
      ["/footage/a.mov", { path: "/footage/a.mov", kind: "video" as const }],
      ["/stills/b.png", { path: "/stills/b.png", kind: "image" as const }],
      ["/footage/day 1", { path: "/footage/day 1/", kind: "folder" as const }],
    ]);
    const { canvas, results } = run(canvasOf(), [
      { action: "add_file", path: "/footage/a.mov", name: "The jump", in: 12.5, out: 18 },
      { action: "add_file", path: "/footage/day 1" },
    ], { files });
    expect(byId(canvas, results[0]!.id)).toMatchObject({ type: "file", path: "/footage/a.mov", kind: "video", name: "The jump", in: 12.5, out: 18, by: "agent", w: 320, h: 180 });
    expect(byId(canvas, results[1]!.id)).toMatchObject({ path: "/footage/day 1/", kind: "folder" });
    expect(() => run(canvasOf(), [{ action: "add_file", path: "/stills/b.png", in: 1 }], { files })).toThrow(/moment of a video or audio file; \/stills\/b.png is a image/);
  });

  it("fills a link card from the preview fetched beforehand, keeping only http(s) images", () => {
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const previews = new Map([
      [url, { title: "  Never   Gonna\nGive You Up ", site: "YouTube", description: "x".repeat(2000), image: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", platform: "youtube" as const }],
      ["https://example.com/", { title: "Example", image: "javascript:alert(1)" }],
    ]);
    const { canvas, results, warnings } = run(canvasOf(), [
      { action: "add_link", url },
      { action: "add_link", url: "https://example.com/", title: "My title" },
      { action: "add_link", url: "https://quiet.example/" },
    ], { previews });
    const [video, page, quiet] = results.map((result) => byId(canvas, result.id));
    expect(video).toMatchObject({ type: "link", url, title: "Never Gonna Give You Up", site: "YouTube", image: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", by: "agent" });
    expect((video as { description: string }).description).toHaveLength(600);
    expect(video).not.toHaveProperty("platform");
    expect(page).toMatchObject({ title: "My title" });
    expect(page).not.toHaveProperty("image");
    expect(quiet).not.toHaveProperty("title");
    expect(warnings).toEqual(["actions[2]: https://quiet.example/ gave no title or preview image; the card shows the address."]);
  });

  it("keeps fields it does not know on the items it changes", () => {
    const start = canvasOf({ ...note("n", 0, 0), future: { rating: 5 } } as unknown as CanvasItem);
    const { canvas } = run(start, [{ action: "move", id: "n", x: 10, y: 20 }]);
    expect(byId(canvas, "n")).toMatchObject({ x: 10, y: 20, future: { rating: 5 } });
  });
});
