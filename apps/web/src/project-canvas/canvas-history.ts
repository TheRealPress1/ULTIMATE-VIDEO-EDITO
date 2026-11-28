/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas page's undo history. A step is what the user meant as one
// change (a drag of five cards, a paste, a color for the selection) or what
// arrived from outside as one (an agent's edit), kept as the patch it made
// rather than a snapshot of the canvas: a snapshot would put back everything
// else too, the agent's notes merged in since included. Undo applies the
// step's inverse rebased on the canvas as it is now (rebasePatchInverse), so
// a field changed since keeps its newer value, and the step it pushes on the
// other stack is that rebased patch, so redo rebases in turn. Pure data:
// every function returns a new history and leaves its input alone.

import { applyPatch, isEmptyPatch, rebasePatchInverse } from "@diffusionstudio/dapi";

import type { CanvasFile, CanvasPatch } from "@diffusionstudio/dapi";

/** Steps kept for undo; the oldest go first. */
export const CANVAS_HISTORY_MAX = 200;

/**
 * One step. `id` stays with the step as it moves between the stacks, so a
 * change that finishes later (a link's preview) can be folded into it.
 */
export type CanvasHistoryStep = { id: number; patch: CanvasPatch; label: string };

export type CanvasHistory = {
  /** Oldest first; the last is what undo reverts. */
  readonly undo: readonly CanvasHistoryStep[];
  /** Oldest first; the last is what redo re-applies. */
  readonly redo: readonly CanvasHistoryStep[];
  /** The id the next step gets. */
  readonly next: number;
};

export const emptyHistory = (): CanvasHistory => ({ undo: [], redo: [], next: 1 });

/**
 * `history` with `patch` as a new step on top: the redo stack is dropped,
 * as after any new change, and the oldest step goes past `max`. A patch that
 * changes nothing is no step (`id` null).
 */
export function recordStep(history: CanvasHistory, patch: CanvasPatch, label: string, max = CANVAS_HISTORY_MAX): { history: CanvasHistory; id: number | null } {
  if (isEmptyPatch(patch)) return { history, id: null };
  const id = history.next;
  return { history: { undo: [...history.undo, { id, patch, label }].slice(-max), redo: [], next: id + 1 }, id };
}

/** What undoStep and redoStep did: `step` is null when nothing was left to do. */
export type CanvasTravel = { history: CanvasHistory; canvas: CanvasFile; step: CanvasHistoryStep | null };

/**
 * Takes the latest step off `from`, applies what is left of its inverse to
 * `current` and puts that on `to`. A step with nothing left to revert (every
 * field it changed has changed again since, every item it added is gone) is
 * dropped and the one under it tried, so one ⌘Z always does something
 * visible when anything can be done.
 */
function travel(from: readonly CanvasHistoryStep[], to: readonly CanvasHistoryStep[], current: CanvasFile, max: number) {
  const steps = [...from];
  while (steps.length) {
    const step = steps.pop()!;
    const patch = rebasePatchInverse(step.patch, current);
    if (isEmptyPatch(patch)) continue;
    const moved = { id: step.id, patch, label: step.label };
    return { from: steps, to: [...to, moved].slice(-max), canvas: applyPatch(current, patch), step: moved };
  }
  return { from: steps, to, canvas: current, step: null };
}

/** Reverts the latest step on `current`. */
export function undoStep(history: CanvasHistory, current: CanvasFile, max = CANVAS_HISTORY_MAX): CanvasTravel {
  const result = travel(history.undo, history.redo, current, max);
  return { history: { ...history, undo: result.from, redo: result.to }, canvas: result.canvas, step: result.step };
}

/** Re-applies the latest undone step on `current`. */
export function redoStep(history: CanvasHistory, current: CanvasFile, max = CANVAS_HISTORY_MAX): CanvasTravel {
  const result = travel(history.redo, history.undo, current, max);
  return { history: { ...history, undo: result.to, redo: result.from }, canvas: result.canvas, step: result.step };
}

/**
 * `history` with step `id`'s patch replaced by `amend(patch)`, on whichever
 * stack it is; unchanged when the step is gone (dropped past the limit, or
 * skipped). An undone step's patch is the inverse of what it did, so `amend`
 * must handle both directions.
 */
export function amendStep(history: CanvasHistory, id: number, amend: (patch: CanvasPatch) => CanvasPatch): CanvasHistory {
  const fix = (steps: readonly CanvasHistoryStep[]) => (steps.some((step) => step.id === id) ? steps.map((step) => (step.id === id ? { ...step, patch: amend(step.patch) } : step)) : steps);
  const undo = fix(history.undo);
  const redo = fix(history.redo);
  return undo === history.undo && redo === history.redo ? history : { ...history, undo, redo };
}

export const undoLabel = (history: CanvasHistory): string | null => history.undo.at(-1)?.label ?? null;
export const redoLabel = (history: CanvasHistory): string | null => history.redo.at(-1)?.label ?? null;
