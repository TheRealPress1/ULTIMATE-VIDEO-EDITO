/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Whether the editor's Canvas is open: the project's planning Canvas drawn
// over the editor (components/project-canvas/canvas-overlay.tsx), which
// keeps running under it, so going back to Edit is instant and its undo
// history, playhead and timeline are as they were. The top bar's tabs open
// and close it; the overlay closes it as an editor comes up. The Canvas page
// (`/canvas/<id>`, a project opened from Home or the sidebar) has no editor
// under it and is not this.

import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";

import type { Accessor } from "solid-js";
import type { Workspace } from "@/context/layout";
import type { ProjectSurface } from "./surface-preference";

const [open, setOpen] = createSignal(false);

/** Whether the Canvas covers the editor. */
export const canvasOverlayOpen: Accessor<boolean> = open;

export function openCanvasOverlay(): void {
  setOpen(true);
}

export function closeCanvasOverlay(): void {
  setOpen(false);
}

/** What the editor's Canvas does as it comes and goes (see followCanvasOverlay). */
export type CanvasOverlayHooks<T> = {
  /** What the Canvas runs on (its session and view), made the first time it opens. */
  make(): T;
  /** The Canvas opened on `held`: covers the editor; returns what uncovers it as the Canvas closes. */
  opened(held: T): () => void;
  /** The surface the project reopens on, as the Canvas opens and closes. */
  remember(surface: ProjectSurface): void;
  /** The editor is going: `held` is the Canvas's last, to save and let go of. */
  release(held: T): void;
};

/**
 * The editor's Canvas, for as long as the calling editor is mounted. It
 * starts closed (a freshly opened editor shows Edit) and closes as the
 * editor goes. What it runs on is made once, on the first open, and kept
 * until then, so a trip to Edit and back finds the same canvas with its
 * undo history. Returns what the Canvas runs on while it is open.
 */
export function followCanvasOverlay<T>(hooks: CanvasOverlayHooks<T>): Accessor<T | undefined> {
  let held: T | undefined;
  closeCanvasOverlay();
  onCleanup(() => {
    closeCanvasOverlay();
    const leaving = held;
    held = undefined;
    if (leaving !== undefined) hooks.release(leaving);
  });

  const current = createMemo(() => {
    if (!open()) return undefined;
    held ??= hooks.make();
    return held;
  });

  createEffect(() => {
    const shown = current();
    if (shown !== undefined) onCleanup(hooks.opened(shown));
  });

  // Not as the editor comes up: that is the editor's to say (WorkspaceTabs).
  // Nor as it goes, on the Canvas: that is where the project was left.
  createEffect(on(open, (isOpen) => hooks.remember(isOpen ? "canvas" : "edit"), { defer: true }));

  return current;
}

/** A tab of the top bar: the Canvas, or one of the editor's workspaces. */
export type WorkspaceTab = "canvas" | Workspace;

/** Where the top bar is: the Canvas page, or the editor with its Canvas open or not. */
export type TabPlace = { onCanvasPage: boolean; overlayOpen: boolean; workspace: Workspace };

/** The tab shown as the current one: Canvas on the Canvas page and while it covers the editor, else the editor's workspace. */
export const currentTab = (place: TabPlace): WorkspaceTab => (place.onCanvasPage || place.overlayOpen ? "canvas" : place.workspace);

/** What picking a tab does. */
export type TabAction =
  /** The tab already shown. */
  | { type: "stay" }
  /** The editor's Canvas: drawn over the editor, which stays as it is. */
  | { type: "open-overlay" }
  /** In the editor: show `workspace`, first closing the Canvas over it when `close`. */
  | { type: "workspace"; workspace: Workspace; close: boolean }
  /** On the Canvas page, which has no editor: pick `workspace`, then open the editor on it. */
  | { type: "open-editor"; workspace: Workspace };

export function tabAction(tab: WorkspaceTab, place: TabPlace): TabAction {
  if (tab === currentTab(place)) return { type: "stay" };
  // The Canvas page shows only the Canvas, so any other pick is a workspace.
  if (place.onCanvasPage) return tab === "canvas" ? { type: "stay" } : { type: "open-editor", workspace: tab };
  if (tab === "canvas") return { type: "open-overlay" };
  return { type: "workspace", workspace: tab, close: place.overlayOpen };
}
