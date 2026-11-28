/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { applyPatch, describeCanvasPatch, diffCanvas, invertPatch, isEmptyPatch, merge3, patchTouchedIds, rebasePatchInverse } from "./canvas-merge";

import type { CanvasFile, CanvasItem } from "./canvas";

const note = (id: string, fields: Record<string, unknown> = {}): CanvasItem => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: id, ...fields }) as CanvasItem;
const canvas = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const ids = (file: CanvasFile) => file.items.map((item) => item.id);
const find = (file: CanvasFile, id: string) => file.items.find((item) => item.id === id) as Record<string, unknown> | undefined;
const frozen = <T>(value: T): T => {
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) frozen(entry);
    Object.freeze(value);
  }
  return value;
};

describe("diffCanvas / applyPatch / invertPatch", () => {
  const a = canvas(note("n_1"), note("n_2", { color: "yellow" }), note("n_3"));
  const b = { ...canvas(note("n_4"), note("n_2", { x: 10, y: 5, pinned: true }), note("n_1", { text: "edited" })), theme: "dark" } as CanvasFile;

  it("round-trips: apply(a, diff(a, b)) is b and apply(b, invert(diff)) is a", () => {
    const patch = diffCanvas(frozen(a), frozen(b));
    expect(applyPatch(a, patch)).toEqual(b);
    expect(applyPatch(b, invertPatch(patch))).toEqual(a);
  });

  it("records adds, removes, per-field changes, order and top-level fields", () => {
    const patch = diffCanvas(a, b);
    expect(patch.added.map((item) => item.id)).toEqual(["n_4"]);
    expect(patch.removed.map((item) => item.id)).toEqual(["n_3"]);
    expect(patch.changed).toEqual([
      { id: "n_2", fields: { x: { before: 0, after: 10 }, y: { before: 0, after: 5 }, color: { before: "yellow", after: undefined }, pinned: { before: undefined, after: true } } },
      { id: "n_1", fields: { text: { before: "n_1", after: "edited" } } },
    ]);
    expect(patch.order).toEqual({ before: ["n_1", "n_2", "n_3"], after: ["n_4", "n_2", "n_1"] });
    expect(patch.top).toEqual({ theme: { before: undefined, after: "dark" } });
  });

  it("finds nothing between equal canvases, an absent field and an undefined one included", () => {
    expect(isEmptyPatch(diffCanvas(a, structuredClone(a)))).toBe(true);
    expect(isEmptyPatch(diffCanvas(canvas(note("n_1")), canvas(note("n_1", { color: undefined }))))).toBe(true);
  });

  it("does not share mutable values with its inputs", () => {
    const left = canvas(note("n_1", { tags: ["a"] }));
    const right = canvas(note("n_1", { tags: ["a", "b"] }));
    const patch = diffCanvas(left, right);
    const result = applyPatch(left, patch);
    (find(result, "n_1")!.tags as string[]).push("c");
    expect(find(right, "n_1")!.tags).toEqual(["a", "b"]);
    expect(patch.changed[0].fields.tags.after).toEqual(["a", "b"]);
  });
});

describe("merge3", () => {
  const base = canvas(note("n_1"), note("n_2"), note("n_3"));

  it("merges different fields of one item from both sides", () => {
    const mine = canvas(note("n_1", { text: "mine" }), note("n_2"), note("n_3"));
    const theirs = canvas(note("n_1", { color: "green" }), note("n_2"), note("n_3"));
    expect(find(merge3(base, mine, theirs), "n_1")).toMatchObject({ text: "mine", color: "green" });
  });

  it("takes mine when both changed the same field", () => {
    const mine = canvas(note("n_1", { text: "mine" }), note("n_2"), note("n_3"));
    const theirs = canvas(note("n_1", { text: "theirs" }), note("n_2"), note("n_3"));
    expect(find(merge3(base, mine, theirs), "n_1")!.text).toBe("mine");
  });

  it("moves a position as one: mine's x/y together, never mine's x with theirs' y", () => {
    const mine = canvas(note("n_1", { x: 500 }), note("n_2"), note("n_3"));
    const theirs = canvas(note("n_1", { x: 0, y: 900 }), note("n_2"), note("n_3"));
    expect(find(merge3(base, mine, theirs), "n_1")).toMatchObject({ x: 500, y: 0 });
  });

  it("keeps a modified item the other side deleted, both ways", () => {
    const modifiedMine = canvas(note("n_1", { text: "kept" }), note("n_2"), note("n_3"));
    const deletedTheirs = canvas(note("n_2"), note("n_3"));
    expect(find(merge3(base, modifiedMine, deletedTheirs), "n_1")!.text).toBe("kept");

    const deletedMine = canvas(note("n_2"), note("n_3"));
    const modifiedTheirs = canvas(note("n_1", { text: "agent" }), note("n_2"), note("n_3"));
    expect(find(merge3(base, deletedMine, modifiedTheirs), "n_1")!.text).toBe("agent");
  });

  it("deletes an item one side removed and the other left alone", () => {
    expect(ids(merge3(base, canvas(note("n_2"), note("n_3")), base))).toEqual(["n_2", "n_3"]);
    expect(ids(merge3(base, base, canvas(note("n_1"), note("n_3"))))).toEqual(["n_1", "n_3"]);
    expect(ids(merge3(base, canvas(note("n_1")), canvas(note("n_1"))))).toEqual(["n_1"]);
  });

  it("keeps items both sides added, mine on top", () => {
    const mine = canvas(...base.items, note("n_mine"));
    const theirs = canvas(...base.items, note("n_agent_1"), note("n_agent_2"));
    expect(ids(merge3(base, mine, theirs))).toEqual(["n_1", "n_2", "n_3", "n_agent_1", "n_agent_2", "n_mine"]);
  });

  it("follows theirs' order when theirs reordered", () => {
    const mine = canvas(...base.items, note("n_mine"));
    const theirs = canvas(note("n_3"), note("n_1"), note("n_2"));
    expect(ids(merge3(base, mine, theirs))).toEqual(["n_3", "n_1", "n_2", "n_mine"]);
  });

  it("keeps mine's reorder when only mine reordered (bring to front survives an agent's new note)", () => {
    const mine = canvas(note("n_2"), note("n_3"), note("n_1"));
    const theirs = canvas(...base.items, note("n_agent"));
    expect(ids(merge3(base, mine, theirs))).toEqual(["n_2", "n_3", "n_1", "n_agent"]);
  });

  it("takes theirs' order when both reordered", () => {
    const mine = canvas(note("n_2"), note("n_3"), note("n_1"));
    const theirs = canvas(note("n_3"), note("n_2"), note("n_1"));
    expect(ids(merge3(base, mine, theirs))).toEqual(["n_3", "n_2", "n_1"]);
  });

  it("is mine when theirs did nothing and theirs when mine did nothing", () => {
    const changed = canvas(note("n_1", { text: "x" }), note("n_3"), { ...note("s_1"), type: "section", title: "A" } as CanvasItem);
    expect(merge3(base, changed, base)).toEqual(changed);
    expect(merge3(base, base, changed)).toEqual(changed);
  });

  it("merges unknown fields like known ones, top level included", () => {
    const mine = { ...canvas(note("n_1", { pinned: true }), note("n_2"), note("n_3")), theme: "dark" } as CanvasFile;
    const theirs = { ...canvas(note("n_1", { tags: ["a"] }), note("n_2"), note("n_3")), grid: 20 } as CanvasFile;
    const merged = merge3(base, mine, theirs);
    expect(find(merged, "n_1")).toMatchObject({ pinned: true, tags: ["a"] });
    expect(merged).toMatchObject({ theme: "dark", grid: 20 });
  });

  it("takes an item whole from the side that changed its type", () => {
    const section = { id: "n_1", type: "section", x: 0, y: 0, w: 960, h: 600, title: "Now a section" } as CanvasItem;
    const theirs = canvas(note("n_1", { text: "agent" }), note("n_2"), note("n_3"));
    expect(find(merge3(base, canvas(section, note("n_2"), note("n_3")), theirs), "n_1")).toEqual(section);
  });

  it("does not change its inputs", () => {
    const mine = frozen(canvas(note("n_1", { text: "mine" }), note("n_2")));
    const theirs = frozen(canvas(note("n_1", { color: "red" }), note("n_3"), note("n_4")));
    expect(() => merge3(frozen(base), mine, theirs)).not.toThrow();
  });
});

describe("rebasePatchInverse", () => {
  it("undoes a step on the canvas it made, exactly", () => {
    const before = canvas(note("n_1"), note("n_2"), note("n_3"));
    const after = canvas(note("n_3"), note("n_1", { x: 50, y: 60, text: "moved" }), note("n_4"));
    const undo = rebasePatchInverse(diffCanvas(before, after), after);
    expect(applyPatch(after, undo)).toEqual(before);
  });

  it("skips fields changed later and keeps later items", () => {
    // The agent moved and recolored n_1; the user then recolored it again and added n_9.
    const before = canvas(note("n_1"), note("n_2"));
    const agent = canvas(note("n_1", { x: 300, y: 300, color: "green" }), note("n_2"));
    const later = canvas(note("n_1", { x: 300, y: 300, color: "red" }), note("n_2"), note("n_9"));
    const undone = applyPatch(later, rebasePatchInverse(diffCanvas(before, agent), later));
    expect(find(undone, "n_1")).toMatchObject({ x: 0, y: 0, color: "red" });
    expect(ids(undone)).toEqual(["n_1", "n_2", "n_9"]);
  });

  it("reverts a position as one: a later horizontal move keeps the whole later position", () => {
    const before = canvas(note("n_1"));
    const step = canvas(note("n_1", { x: 100, y: 100 }));
    const later = canvas(note("n_1", { x: 400, y: 100 }));
    expect(isEmptyPatch(rebasePatchInverse(diffCanvas(before, step), later))).toBe(true);
  });

  it("removes an item the step added only while it is as the step left it", () => {
    const before = canvas(note("n_1"));
    const step = canvas(note("n_1"), note("n_agent"), note("n_agent_2"));
    const later = canvas(note("n_1"), note("n_agent", { text: "the user's words now" }), note("n_agent_2"));
    const undone = applyPatch(later, rebasePatchInverse(diffCanvas(before, step), later));
    expect(ids(undone)).toEqual(["n_1", "n_agent"]);
  });

  it("brings back a removed item above the item that was below it, even after a reorder", () => {
    const before = canvas(note("n_1"), note("n_2"), note("n_3"));
    const step = canvas(note("n_1"), note("n_3"));
    const reordered = canvas(note("n_3"), note("n_1"));
    expect(ids(applyPatch(reordered, rebasePatchInverse(diffCanvas(before, step), reordered)))).toEqual(["n_3", "n_1", "n_2"]);
    const untouched = canvas(note("n_1"), note("n_3"), note("n_new"));
    expect(ids(applyPatch(untouched, rebasePatchInverse(diffCanvas(before, step), untouched)))).toEqual(["n_1", "n_2", "n_3", "n_new"]);
  });

  it("does not bring back an item whose id is in use again", () => {
    const before = canvas(note("n_1"));
    const step = canvas();
    const later = canvas(note("n_1", { text: "new one" }));
    const undone = applyPatch(later, rebasePatchInverse(diffCanvas(before, step), later));
    expect(find(undone, "n_1")!.text).toBe("new one");
  });

  it("leaves an item removed since removed", () => {
    const before = canvas(note("n_1"), note("n_2"));
    const step = canvas(note("n_1", { text: "edited" }), note("n_2"));
    const later = canvas(note("n_2"));
    expect(ids(applyPatch(later, rebasePatchInverse(diffCanvas(before, step), later)))).toEqual(["n_2"]);
  });

  it("returns a patch whose own rebase is the redo", () => {
    const before = canvas(note("n_1"), note("n_2"));
    const step = canvas(note("n_2", { text: "x" }), note("n_3"));
    const undo = rebasePatchInverse(diffCanvas(before, step), step);
    const undone = applyPatch(step, undo);
    expect(undone).toEqual(before);
    expect(applyPatch(undone, rebasePatchInverse(undo, undone))).toEqual(step);
  });
});

describe("describeCanvasPatch", () => {
  it("says what a step did", () => {
    const before = canvas(note("n_1"), note("n_2"));
    const after = canvas(note("n_1", { x: 5, y: 5 }), note("n_2", { text: "x" }), note("n_3"), note("n_4"), { id: "l_1", type: "link", x: 0, y: 0, w: 1, h: 1, url: "https://a.b" });
    const patch = diffCanvas(before, after);
    expect(describeCanvasPatch(patch, after)).toBe("added 2 notes, added 1 link, changed 1 note, moved 1 note");
    expect(describeCanvasPatch(patch)).toBe("added 2 notes, added 1 link, changed 1 item, moved 1 item");
    expect(patchTouchedIds(patch)).toEqual(["n_3", "n_4", "l_1", "n_1", "n_2"]);
    expect(describeCanvasPatch(diffCanvas(before, canvas(note("n_2"), note("n_1"))))).toBe("reordered items");
  });
});
