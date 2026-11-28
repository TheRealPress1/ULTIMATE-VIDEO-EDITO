/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The canvas undo history: steps as patches, undo that reverts only what is
// still as the step left it, the 200-step limit, and amending a step.

import { applyPatch, diffCanvas } from "@diffusionstudio/dapi";
import { describe, expect, it } from "vitest";

import { CANVAS_HISTORY_MAX, amendStep, emptyHistory, recordStep, redoLabel, redoStep, undoLabel, undoStep } from "./canvas-history";

import type { CanvasFile, CanvasItem } from "@diffusionstudio/dapi";
import type { CanvasHistory } from "./canvas-history";

const note = (id: string, fields: Record<string, unknown> = {}): CanvasItem => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: id, ...fields }) as CanvasItem;
const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const ids = (canvas: CanvasFile) => canvas.items.map((item) => item.id);

/** Applies `next` to `current` as a recorded step, like the session does. */
function step(state: { history: CanvasHistory; canvas: CanvasFile }, next: CanvasFile, label: string) {
  const recorded = recordStep(state.history, diffCanvas(state.canvas, next), label);
  return { history: recorded.history, canvas: next, id: recorded.id };
}

describe("canvas history", () => {
  it("records a step per change, none for a change that changes nothing, and drops redo on a new step", () => {
    let state = { history: emptyHistory(), canvas: canvasOf(note("a")) };
    state = step(state, state.canvas, "Nothing");
    expect(state.history.undo).toHaveLength(0);

    state = step(state, canvasOf(note("a", { x: 100 })), "Move");
    state = step(state, canvasOf(note("a", { x: 100, text: "Hook" })), "Edit");
    expect(undoLabel(state.history)).toBe("Edit");

    const undone = undoStep(state.history, state.canvas);
    expect(undone.canvas.items[0]).toMatchObject({ x: 100, text: "a" });
    expect(redoLabel(undone.history)).toBe("Edit");
    const fresh = step({ history: undone.history, canvas: undone.canvas }, canvasOf(note("a", { x: 100, color: "red" })), "Color");
    expect(fresh.history.redo).toEqual([]);
    expect(fresh.history.undo.map((entry) => entry.label)).toEqual(["Move", "Color"]);
  });

  it("undoes and redoes a step, its id kept across the stacks", () => {
    let state = { history: emptyHistory(), canvas: canvasOf(note("a")) };
    const added = step(state, canvasOf(note("a"), note("b"), note("c")), "Add 2 notes");
    state = added;
    const undone = undoStep(state.history, state.canvas);
    expect(ids(undone.canvas)).toEqual(["a"]);
    expect(undone.step?.id).toBe(added.id);
    const redone = redoStep(undone.history, undone.canvas);
    expect(ids(redone.canvas)).toEqual(["a", "b", "c"]);
    expect(redone.history.undo.at(-1)?.id).toBe(added.id);
    expect(redone.history.redo).toEqual([]);
  });

  it("never clobbers what changed since: an agent's edit survives undoing the user's step", () => {
    let state = { history: emptyHistory(), canvas: canvasOf(note("a"), note("b")) };
    state = step(state, canvasOf(note("a", { x: 100, y: 50 }), note("b")), "Move");
    // Merged in afterwards without a step of its own: the agent recoloured a and wrote in b.
    const merged = canvasOf(note("a", { x: 100, y: 50, color: "green" }), note("b", { text: "agent" }), note("agent_1"));
    const undone = undoStep(state.history, merged);
    expect(undone.canvas.items).toEqual([note("a", { color: "green" }), note("b", { text: "agent" }), note("agent_1")]);
  });

  it("keeps a field that changed again since, and skips a step with nothing left to revert", () => {
    let state = { history: emptyHistory(), canvas: canvasOf(note("a")) };
    state = step(state, canvasOf(note("a", { text: "first" })), "Edit");
    state = step(state, canvasOf(note("a", { text: "first", x: 40, y: 40 })), "Move");
    // Someone else moved it again: the move has nothing left to undo, so ⌘Z reverts the edit.
    const moved = canvasOf(note("a", { text: "first", x: 900, y: 900 }));
    const undone = undoStep(state.history, moved);
    expect(undone.step?.label).toBe("Edit");
    expect(undone.canvas.items[0]).toMatchObject({ text: "a", x: 900, y: 900 });
    expect(undone.history.undo).toEqual([]);
    expect(undone.history.redo.map((entry) => entry.label)).toEqual(["Edit"]);

    const nothing = undoStep(undone.history, undone.canvas);
    expect(nothing.step).toBeNull();
    expect(nothing.canvas).toBe(undone.canvas);
  });

  it(`keeps the latest ${CANVAS_HISTORY_MAX} steps`, () => {
    let state = { history: emptyHistory(), canvas: canvasOf(note("a")) };
    for (let n = 1; n <= CANVAS_HISTORY_MAX + 5; n++) state = step(state, canvasOf(note("a", { x: n })), `Move ${n}`);
    expect(state.history.undo).toHaveLength(CANVAS_HISTORY_MAX);
    expect(state.history.undo[0].label).toBe("Move 6");
    expect(undoLabel(state.history)).toBe(`Move ${CANVAS_HISTORY_MAX + 5}`);
  });

  it("amends a step where it is, so a late detail joins the step that made the item", () => {
    const link = { id: "l1", type: "link", x: 0, y: 0, w: 320, h: 120, url: "https://example.com/" } as CanvasItem;
    const titled = { ...link, title: "Example" } as CanvasItem;
    const addTitle = (patch: ReturnType<typeof diffCanvas>) => ({
      ...patch,
      added: patch.added.map((item) => (item.id === "l1" ? { ...item, title: "Example" } : item)),
      removed: patch.removed.map((item) => (item.id === "l1" ? { ...item, title: "Example" } : item)),
    });

    const state = step({ history: emptyHistory(), canvas: canvasOf() }, canvasOf(link), "Add link");
    const amended = amendStep(state.history, state.id!, addTitle);
    // Undo removes the titled card as one step: the title is part of the add.
    const undone = undoStep(amended, canvasOf(titled));
    expect(undone.canvas.items).toEqual([]);
    // Amended while undone, redo brings the title back with the card.
    const plainUndo = undoStep(state.history, canvasOf(link));
    const redone = redoStep(amendStep(plainUndo.history, state.id!, addTitle), plainUndo.canvas);
    expect(redone.canvas.items).toEqual([titled]);

    expect(amendStep(state.history, 999, addTitle)).toBe(state.history);
    expect(applyPatch(canvasOf(), amended.undo[0].patch).items).toEqual([titled]);
  });
});
