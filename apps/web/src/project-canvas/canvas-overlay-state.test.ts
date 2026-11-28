/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The top bar's tabs: in the editor, Canvas covers the editor in place and
// Edit and Board take it away again; on the Canvas page, which has no
// editor, Edit and Board open one.

import { afterEach, describe, expect, it } from "vitest";

import { canvasOverlayOpen, closeCanvasOverlay, currentTab, openCanvasOverlay, tabAction } from "./canvas-overlay-state";

import type { TabPlace } from "./canvas-overlay-state";

const editor = (overrides: Partial<TabPlace> = {}): TabPlace => ({ onCanvasPage: false, overlayOpen: false, workspace: "edit", ...overrides });
const canvasPage = (overrides: Partial<TabPlace> = {}): TabPlace => ({ onCanvasPage: true, overlayOpen: false, workspace: "edit", ...overrides });

afterEach(closeCanvasOverlay);

describe("the Canvas over the editor", () => {
  it("is closed until opened, and closed again by closing it", () => {
    expect(canvasOverlayOpen()).toBe(false);
    openCanvasOverlay();
    expect(canvasOverlayOpen()).toBe(true);
    openCanvasOverlay();
    expect(canvasOverlayOpen()).toBe(true);
    closeCanvasOverlay();
    expect(canvasOverlayOpen()).toBe(false);
  });
});

describe("the tab shown as current", () => {
  it("is the editor's workspace while nothing covers it", () => {
    expect(currentTab(editor())).toBe("edit");
    expect(currentTab(editor({ workspace: "board" }))).toBe("board");
  });

  it("is Canvas while the Canvas covers the editor, whatever workspace is under it", () => {
    expect(currentTab(editor({ overlayOpen: true }))).toBe("canvas");
    expect(currentTab(editor({ overlayOpen: true, workspace: "board" }))).toBe("canvas");
  });

  it("is Canvas on the Canvas page", () => {
    expect(currentTab(canvasPage({ workspace: "board" }))).toBe("canvas");
  });
});

describe("picking a tab", () => {
  it("opens the Canvas over the editor rather than leaving it", () => {
    expect(tabAction("canvas", editor())).toEqual({ type: "open-overlay" });
    expect(tabAction("canvas", editor({ workspace: "board" }))).toEqual({ type: "open-overlay" });
  });

  it("closes the Canvas for Edit and Board, onto the workspace picked", () => {
    expect(tabAction("edit", editor({ overlayOpen: true }))).toEqual({ type: "workspace", workspace: "edit", close: true });
    expect(tabAction("board", editor({ overlayOpen: true }))).toEqual({ type: "workspace", workspace: "board", close: true });
  });

  it("switches workspaces in the editor with nothing to close", () => {
    expect(tabAction("board", editor())).toEqual({ type: "workspace", workspace: "board", close: false });
  });

  it("does nothing for the tab already shown", () => {
    expect(tabAction("edit", editor())).toEqual({ type: "stay" });
    expect(tabAction("canvas", editor({ overlayOpen: true }))).toEqual({ type: "stay" });
    expect(tabAction("canvas", canvasPage())).toEqual({ type: "stay" });
  });

  it("opens the editor on the workspace picked from the Canvas page", () => {
    expect(tabAction("edit", canvasPage())).toEqual({ type: "open-editor", workspace: "edit" });
    expect(tabAction("board", canvasPage())).toEqual({ type: "open-editor", workspace: "board" });
  });
});
