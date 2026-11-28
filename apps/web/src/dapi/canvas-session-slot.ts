/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The editor's neighbour slot (see ./session): the project Canvas page
// publishes its project here while it is mounted, so tool handlers can tell
// "the user is on this project's Canvas" from "no project is open". Editor
// tools still need the editor; with only this slot set, requireEditorSession
// says so and asks before `open` takes the user there, and `context` reports
// the Canvas view and its project folder.

import { createSignal, untrack } from "solid-js";

import type { Accessor } from "solid-js";

/** The project the Canvas page shows. `dir` follows the folder when a draft is saved elsewhere. */
export type OpenCanvas = {
  dir: () => string;
  projectId: string;
};

const [slot, setSlot] = createSignal<OpenCanvas | null>(null);

/** The Canvas page's project; null anywhere else (the editor, the dashboard). */
export const canvasSession: Accessor<OpenCanvas | null> = slot;

/**
 * Set by the Canvas page while it is mounted. Returns what takes it down
 * again (call it on cleanup): that clears the slot only while it still
 * holds this page's project, so a page leaving after the next one arrived
 * leaves the newcomer's in place. `setCanvasSession(null)` clears it
 * whatever it holds.
 */
export function setCanvasSession(next: OpenCanvas | null): () => void {
  setSlot(() => next);
  return () => {
    if (untrack(slot) === next) setSlot(null);
  };
}
