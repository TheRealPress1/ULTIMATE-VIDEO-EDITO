/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The editor's Canvas over its lifetime: closed as the editor comes up, the
// editor covered (and the tools told) exactly while it is open, one canvas
// made on the first open and kept until the editor goes, and the surface
// the project reopens on following it. On the reactive build of Solid
// (vitest.solid.config.ts), so effects really run.

import { createRoot } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import { canvasOverlayOpen, closeCanvasOverlay, followCanvasOverlay, openCanvasOverlay } from "./canvas-overlay-state";

import type { ProjectSurface } from "./surface-preference";

type Held = { id: number };

/** An editor mounted with the overlay, recording what the overlay asks of it. */
function mountEditor() {
  const log: string[] = [];
  const surfaces: ProjectSurface[] = [];
  let made = 0;
  let current!: () => Held | undefined;
  const unmount = createRoot((dispose) => {
    current = followCanvasOverlay<Held>({
      make: () => {
        made++;
        log.push(`make ${made}`);
        return { id: made };
      },
      opened: (held) => {
        log.push(`cover ${held.id}`);
        return () => log.push(`uncover ${held.id}`);
      },
      remember: (surface) => surfaces.push(surface),
      release: (held) => log.push(`release ${held.id}`),
    });
    return dispose;
  });
  return { log, surfaces, made: () => made, current: () => current(), unmount };
}

afterEach(closeCanvasOverlay);

describe("the Canvas over the editor", () => {
  it("is closed as an editor comes up, even when one before it left it open", () => {
    openCanvasOverlay();
    const editor = mountEditor();
    expect(canvasOverlayOpen()).toBe(false);
    expect(editor.log).toEqual([]);
    editor.unmount();
  });

  it("covers the editor while open, and only then", () => {
    const editor = mountEditor();
    openCanvasOverlay();
    expect(editor.log).toEqual(["make 1", "cover 1"]);
    expect(editor.current()).toEqual({ id: 1 });
    closeCanvasOverlay();
    expect(editor.log).toEqual(["make 1", "cover 1", "uncover 1"]);
    expect(editor.current()).toBeUndefined();
    editor.unmount();
  });

  it("keeps the canvas it made across closing and opening again, so its undo history is still there", () => {
    const editor = mountEditor();
    openCanvasOverlay();
    const first = editor.current();
    closeCanvasOverlay();
    openCanvasOverlay();
    expect(editor.current()).toBe(first);
    expect(editor.made()).toBe(1);
    editor.unmount();
  });

  it("makes nothing for an editor whose Canvas never opens", () => {
    const editor = mountEditor();
    editor.unmount();
    expect(editor.made()).toBe(0);
    expect(editor.log).toEqual([]);
  });

  it("uncovers the editor, closes and releases its canvas as the editor goes while it is open", () => {
    const editor = mountEditor();
    openCanvasOverlay();
    editor.unmount();
    expect(editor.log).toEqual(["make 1", "cover 1", "uncover 1", "release 1"]);
    expect(canvasOverlayOpen()).toBe(false);
  });

  it("releases the canvas once the editor goes, though it was closed by then", () => {
    const editor = mountEditor();
    openCanvasOverlay();
    closeCanvasOverlay();
    editor.unmount();
    expect(editor.log).toEqual(["make 1", "cover 1", "uncover 1", "release 1"]);
  });

  it("remembers the Canvas as the project's surface while open and the editor once closed, but not as the editor goes", () => {
    const editor = mountEditor();
    expect(editor.surfaces).toEqual([]);
    openCanvasOverlay();
    closeCanvasOverlay();
    openCanvasOverlay();
    editor.unmount();
    expect(editor.surfaces).toEqual(["canvas", "edit", "canvas"]);
  });
});
