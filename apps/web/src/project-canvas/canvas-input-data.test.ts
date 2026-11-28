/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { MEDIA_PATHS_DRAG_TYPE } from "@/components/sidebar-left/media-browser-data";

import {
  NOTE_TEXT_MAX,
  acceptsDrag,
  canvasKeyAction,
  classifyText,
  classifyTransfer,
  isEmptyInput,
  isOwnDrag,
  keyDecision,
  keyOnCanvas,
  nextShuttleRate,
  viewerKeyAction,
} from "./canvas-input-data";

import type { KeyInput, TransferLike } from "./canvas-input-data";

function transfer(data: Record<string, string>, files: File[] = []): TransferLike {
  const types = [...Object.keys(data), ...(files.length ? ["Files"] : [])];
  return { types, files, getData: (type) => data[type] ?? "" };
}

const paths = new Map<File, string>();
const fileAt = (name: string, path?: string, type = "") => {
  const file = new File(["x"], name, { type });
  if (path) paths.set(file, path);
  return file;
};
const pathOf = (file: File) => paths.get(file);

const key = (value: string, fields: Partial<KeyInput> = {}): KeyInput => ({ key: value, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...fields });
const cmd = (value: string, fields: Partial<KeyInput> = {}) => key(value, { metaKey: true, ...fields });

describe("canvas drops and pastes", () => {
  it("takes files by path, marking dropped folders, and never a picture of a file too", () => {
    const clip = fileAt("a.mov", "/Volumes/Card/a.mov");
    const folder = fileAt("Selects", "/Users/me/Selects");
    const input = classifyTransfer(transfer({ "text/uri-list": "file:///Volumes/Card/a.mov" }, [clip, folder]), pathOf, (index) => index === 1);
    expect(input).toEqual({ paths: ["/Volumes/Card/a.mov", "/Users/me/Selects/"], images: [], urls: [], text: null });
  });

  it("takes pictures without a path (an image dragged out of a page) and skips other pathless files", () => {
    const picture = fileAt("still.png", undefined, "image/png");
    const other = fileAt("blob.bin", undefined, "application/octet-stream");
    const input = classifyTransfer(transfer({ "text/plain": "https://example.com/still.png" }, [picture, other]), pathOf);
    expect(input.images).toEqual([picture]);
    expect(input.urls).toEqual([]);
  });

  it("takes Media tab drags by their paths", () => {
    const input = classifyTransfer(transfer({ [MEDIA_PATHS_DRAG_TYPE]: "/Volumes/A/1.mov\n/Volumes/A/2.mov\nrelative.mov" }), pathOf);
    expect(input.paths).toEqual(["/Volumes/A/1.mov", "/Volumes/A/2.mov"]);
  });

  it("leaves the app's own asset and folder drags alone", () => {
    for (const type of ["application/x-asset-id", "application/x-folder-path"]) {
      const drag = transfer({ [type]: "a1", "text/plain": "hello" });
      expect(isOwnDrag(drag.types)).toBe(true);
      expect(acceptsDrag(drag.types)).toBe(false);
      expect(isEmptyInput(classifyTransfer(drag, pathOf))).toBe(true);
    }
    expect(acceptsDrag(["Files"])).toBe(true);
    expect(acceptsDrag(["text/html"])).toBe(false);
    expect(isEmptyInput(classifyTransfer(null, pathOf))).toBe(true);
  });

  it("turns web addresses into links, from a uri-list or from text that is only addresses", () => {
    expect(classifyText("# comment\nhttps://youtu.be/abc\nhttps://youtu.be/abc", "")).toEqual({ urls: ["https://youtu.be/abc"], text: null });
    expect(classifyText("", "  https://vimeo.com/1\nhttp://example.com/a  \n")).toEqual({ urls: ["https://vimeo.com/1", "http://example.com/a"], text: null });
  });

  it("keeps anything else as the text of a note, cut to the longest note", () => {
    expect(classifyText("", "Open on the lake. https://youtu.be/abc")).toEqual({ urls: [], text: "Open on the lake. https://youtu.be/abc" });
    expect(classifyText("", "   ")).toEqual({ urls: [], text: null });
    expect(classifyText("", "x".repeat(NOTE_TEXT_MAX + 50)).text).toHaveLength(NOTE_TEXT_MAX);
  });

  it("never makes a link of an unsafe address", () => {
    for (const address of ["javascript:alert(1)", "file:///etc/passwd", "https://user:secret@example.com/", "data:text/html,hi"]) {
      expect(classifyText(address, "").urls).toEqual([]);
      expect(classifyText("", address)).toEqual({ urls: [], text: address });
    }
  });
});

describe("canvas keys", () => {
  it("maps the command keys", () => {
    expect(canvasKeyAction(cmd("z"))).toEqual({ type: "undo" });
    expect(canvasKeyAction(cmd("Z", { shiftKey: true }))).toEqual({ type: "redo" });
    expect(canvasKeyAction(cmd("=", { code: "Equal" }))).toEqual({ type: "zoom-in" });
    expect(canvasKeyAction(cmd("+", { shiftKey: true, code: "Equal" }))).toEqual({ type: "zoom-in" });
    expect(canvasKeyAction(cmd("-", { code: "Minus" }))).toEqual({ type: "zoom-out" });
    expect(canvasKeyAction(cmd("0", { code: "Digit0" }))).toEqual({ type: "zoom-reset" });
    expect(canvasKeyAction(cmd("1", { code: "Digit1" }))).toEqual({ type: "fit" });
    expect(canvasKeyAction(cmd("2", { code: "Digit2" }))).toEqual({ type: "fit-selection" });
    expect(canvasKeyAction(cmd("a"))).toEqual({ type: "select-all" });
    expect(canvasKeyAction(cmd("d"))).toEqual({ type: "duplicate" });
    expect(canvasKeyAction(cmd("r"))).toEqual({ type: "swallow" });
    expect(canvasKeyAction(cmd("R", { shiftKey: true }))).toEqual({ type: "swallow" });
  });

  it("leaves paste, copy and other command keys to the page", () => {
    expect(canvasKeyAction(cmd("v"))).toBeNull();
    expect(canvasKeyAction(cmd("c"))).toBeNull();
    expect(canvasKeyAction(cmd("k"))).toBeNull();
    expect(canvasKeyAction(key(" "))).toBeNull();
    // Ctrl on a Mac is not the command key.
    expect(canvasKeyAction(key("z", { ctrlKey: true }))).toBeNull();
    expect(canvasKeyAction(key("z", { ctrlKey: true }), false)).toEqual({ type: "undo" });
    expect(canvasKeyAction(key("y", { ctrlKey: true }), false)).toEqual({ type: "redo" });
  });

  it("maps the plain keys: tools, removal, nudges, open, escape", () => {
    expect(canvasKeyAction(key("v"))).toEqual({ type: "tool", tool: "select" });
    expect(canvasKeyAction(key("H", { shiftKey: true }))).toBeNull();
    expect(canvasKeyAction(key("h"))).toEqual({ type: "tool", tool: "hand" });
    expect(canvasKeyAction(key("n"))).toEqual({ type: "tool", tool: "note" });
    expect(canvasKeyAction(key("s"))).toEqual({ type: "tool", tool: "section" });
    expect(canvasKeyAction(key("Backspace"))).toEqual({ type: "remove" });
    expect(canvasKeyAction(key("Delete"))).toEqual({ type: "remove" });
    expect(canvasKeyAction(key("ArrowLeft"))).toEqual({ type: "nudge", dx: -1, dy: 0 });
    expect(canvasKeyAction(key("ArrowDown", { shiftKey: true }))).toEqual({ type: "nudge", dx: 0, dy: 10 });
    expect(canvasKeyAction(key("Enter"))).toEqual({ type: "open" });
    expect(canvasKeyAction(key("Escape"))).toEqual({ type: "escape" });
    expect(canvasKeyAction(key("q"))).toBeNull();
  });

  it("keeps page zoom and reload from the window wherever the focus is, acting only outside text fields", () => {
    const anywhere = { editable: false, onCanvas: false, viewerOpen: false };
    expect(keyDecision({ type: "zoom-in" }, anywhere)).toEqual({ prevent: true, act: true });
    expect(keyDecision({ type: "zoom-reset" }, { ...anywhere, editable: true })).toEqual({ prevent: true, act: false });
    expect(keyDecision({ type: "swallow" }, { ...anywhere, editable: true })).toEqual({ prevent: true, act: false });
    expect(keyDecision({ type: "swallow" }, anywhere)).toEqual({ prevent: true, act: false });
  });

  it("acts on the selection only with the focus on the canvas and the viewer closed", () => {
    const onCanvas = { editable: false, onCanvas: true, viewerOpen: false };
    expect(keyDecision({ type: "remove" }, onCanvas)).toEqual({ prevent: true, act: true });
    expect(keyDecision({ type: "remove" }, { ...onCanvas, onCanvas: false })).toEqual({ prevent: false, act: false });
    expect(keyDecision({ type: "nudge", dx: 1, dy: 0 }, { ...onCanvas, viewerOpen: true })).toEqual({ prevent: false, act: false });
    // Undo and fit work from anywhere on the page.
    expect(keyDecision({ type: "undo" }, { ...onCanvas, onCanvas: false })).toEqual({ prevent: true, act: true });
    expect(keyDecision({ type: "fit" }, { ...onCanvas, viewerOpen: true })).toEqual({ prevent: true, act: true });
  });

  it("counts focus on the page itself as the canvas's only after a press on the surface", () => {
    expect(keyOnCanvas("surface", false)).toBe(true);
    // A card's button that went away leaves the focus on the body: still the canvas.
    expect(keyOnCanvas("page", true)).toBe(true);
    // A click on the chat's transcript or the sidebar's background leaves it there too: Delete and the arrows are that panel's.
    expect(keyOnCanvas("page", false)).toBe(false);
    expect(keyOnCanvas("elsewhere", true)).toBe(false);
  });

  it("leaves a text field its own keys, undo included", () => {
    const typing = { editable: true, onCanvas: true, viewerOpen: false };
    for (const action of [{ type: "undo" }, { type: "remove" }, { type: "select-all" }, { type: "escape" }] as const) {
      expect(keyDecision(action, typing)).toEqual({ prevent: false, act: false });
    }
    expect(keyDecision(null, typing)).toEqual({ prevent: false, act: false });
  });

  it("maps the viewer's editor keys", () => {
    expect(viewerKeyAction(key(" "))).toEqual({ type: "toggle" });
    expect(viewerKeyAction(key("j"))).toEqual({ type: "shuttle", direction: -1 });
    expect(viewerKeyAction(key("K"))).toEqual({ type: "stop" });
    expect(viewerKeyAction(key("l"))).toEqual({ type: "shuttle", direction: 1 });
    expect(viewerKeyAction(key("ArrowRight"))).toEqual({ type: "step", frames: 1 });
    expect(viewerKeyAction(key("ArrowLeft", { shiftKey: true }))).toEqual({ type: "seek", seconds: -1 });
    expect(viewerKeyAction(key("i"))).toEqual({ type: "mark-in" });
    expect(viewerKeyAction(key("o"))).toEqual({ type: "mark-out" });
    expect(viewerKeyAction(key("≈", { altKey: true, code: "KeyX" }))).toEqual({ type: "clear-marks" });
    expect(viewerKeyAction(key("Escape"))).toEqual({ type: "close" });
    expect(viewerKeyAction(cmd("z"))).toBeNull();
  });

  it("shuttles like an editor: again doubles up to 8×, the other way starts over", () => {
    expect(nextShuttleRate(0, 1)).toBe(1);
    expect(nextShuttleRate(1, 1)).toBe(2);
    expect(nextShuttleRate(4, 1)).toBe(8);
    expect(nextShuttleRate(8, 1)).toBe(8);
    expect(nextShuttleRate(4, -1)).toBe(-1);
    expect(nextShuttleRate(-1, -1)).toBe(-2);
    expect(nextShuttleRate(-2, 1)).toBe(1);
  });
});
