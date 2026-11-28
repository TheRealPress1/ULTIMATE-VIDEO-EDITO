/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Canvas page makes of what comes in: a drop or a paste becomes
// file paths, pictures, web links or a note, and a key press becomes one of
// the surface's commands (or the viewer's, while it is open). Pure, so the
// rules are tested without a browser: the surface hands in the event's
// parts and acts on the answer.

import { isSafeWebUrl } from "@diffusionstudio/dapi";

import { MEDIA_PATHS_DRAG_TYPE, droppedMediaPaths } from "@/components/sidebar-left/media-browser-data";

import type { CanvasTool } from "./types";

// The app's own drags (components/sidebar-left/folder-item.tsx): a library
// asset or folder dragged from the Project panel. The Canvas shows files
// where they are, and an asset is already in the project; neither is a drop
// to take.
const ASSET_DRAG_TYPE = "application/x-asset-id";
const FOLDER_DRAG_TYPE = "application/x-folder-path";

/** The longest note a drop or paste of text makes; the rest of a huge paste is cut. */
export const NOTE_TEXT_MAX = 20_000;

/** The parts of a DataTransfer (a drop's or a paste's) the classifier reads. */
export type TransferLike = {
  readonly types: readonly string[];
  readonly files?: ArrayLike<File> | null;
  getData(type: string): string;
};

/** What came in, in the order the page adds it: files by path, then pictures, then links, then a note. */
export type CanvasInput = { paths: string[]; images: Blob[]; urls: string[]; text: string | null };

const NOTHING: CanvasInput = { paths: [], images: [], urls: [], text: null };

export const isEmptyInput = (input: CanvasInput): boolean => !input.paths.length && !input.images.length && !input.urls.length && !input.text;

/** Whether a drag is one of the app's own (a library asset or folder), which the Canvas leaves alone. */
export const isOwnDrag = (types: readonly string[]): boolean => types.includes(ASSET_DRAG_TYPE) || types.includes(FOLDER_DRAG_TYPE);

/** Whether a drag carries anything the Canvas takes: files, Media tab paths, links or text. */
export function acceptsDrag(types: readonly string[]): boolean {
  if (isOwnDrag(types)) return false;
  return ["Files", MEDIA_PATHS_DRAG_TYPE, "text/uri-list", "text/plain"].some((type) => types.includes(type));
}

/**
 * Links and text from a drag's or a paste's text. `text/uri-list` (a link
 * dragged from a browser) gives its http(s) addresses; plain text that is
 * nothing but http(s) addresses, one per line, gives those; any other text
 * is a note. Addresses that are not safe web addresses (`file:`,
 * `javascript:`, one with a password) are never links: as plain text they
 * stay text.
 */
export function classifyText(uriList: string, plain: string): { urls: string[]; text: string | null } {
  const listed = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && isSafeWebUrl(line));
  if (listed.length) return { urls: unique(listed), text: null };

  const trimmed = plain.trim();
  if (!trimmed) return { urls: [], text: null };
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.every((line) => isSafeWebUrl(line))) return { urls: unique(lines), text: null };
  return { urls: [], text: trimmed.slice(0, NOTE_TEXT_MAX) };
}

const unique = (values: readonly string[]) => [...new Set(values)];

/**
 * What a drop brings. The app's own drags bring nothing. Media tab drags
 * bring their paths. Files bring their paths, through `pathOf` (the
 * desktop's getPathForFile); `isDirectory(index)` marks a dropped folder,
 * whose path gets the trailing "/" a folder card's path has. A file with no
 * path (an image dragged out of a browser page) is a picture when it is an
 * image, and is skipped otherwise. Without files, the text decides.
 */
export function classifyTransfer(
  transfer: TransferLike | null | undefined,
  pathOf: (file: File) => string | null | undefined,
  isDirectory: (index: number) => boolean = () => false,
): CanvasInput {
  if (!transfer || isOwnDrag(transfer.types)) return { ...NOTHING };

  const media = droppedMediaPaths(transfer);
  if (media.length) return { ...NOTHING, paths: unique(media) };

  const paths: string[] = [];
  const images: Blob[] = [];
  const files = transfer.files ? Array.from(transfer.files) : [];
  files.forEach((file, index) => {
    const path = pathOf(file) || null;
    if (path) paths.push(isDirectory(index) && !path.endsWith("/") ? `${path}/` : path);
    else if (file.type.startsWith("image/")) images.push(file);
  });
  // A copied or dragged file also reads as a picture of itself and as its
  // file:// address: the file is what was meant.
  if (paths.length) return { ...NOTHING, paths: unique(paths) };
  if (images.length) return { ...NOTHING, images };

  const read = (type: string) => (transfer.types.includes(type) ? transfer.getData(type) : "");
  return { ...NOTHING, ...classifyText(read("text/uri-list"), read("text/plain")) };
}

// ---------------------------------------------------------------------------
// Keys

/** The parts of a KeyboardEvent the key tables read. */
export type KeyInput = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export type CanvasKeyAction =
  | { type: "undo" }
  | { type: "redo" }
  | { type: "zoom-in" }
  | { type: "zoom-out" }
  | { type: "zoom-reset" }
  | { type: "fit" }
  | { type: "fit-selection" }
  | { type: "select-all" }
  | { type: "escape" }
  | { type: "remove" }
  | { type: "duplicate" }
  | { type: "nudge"; dx: number; dy: number }
  | { type: "tool"; tool: CanvasTool }
  | { type: "open" }
  // A key the page must keep from the browser and the menu (⌘R reloads the window).
  | { type: "swallow" };

/** How far an arrow nudges, and with Shift. */
export const NUDGE = 1;
export const NUDGE_SHIFT = 10;

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const TOOL_KEYS: Record<string, CanvasTool> = { v: "select", h: "hand", n: "note", s: "section" };

/**
 * The Canvas's key table. `mac` picks ⌘ (else ctrl) as the command key.
 * ⌘V is not here: a paste must reach the page as a paste event, which a
 * handled keydown would cancel. Space is not either: it acts on its
 * release (a tap plays, a hold pans), which a table of presses cannot say.
 */
export function canvasKeyAction(event: KeyInput, mac = true): CanvasKeyAction | null {
  const mod = mac ? event.metaKey : event.ctrlKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const code = event.code ?? "";

  if (mod && !event.altKey) {
    if (key === "z") return event.shiftKey ? { type: "redo" } : { type: "undo" };
    if (!mac && key === "y") return { type: "redo" };
    if (key === "=" || key === "+" || code === "Equal" || code === "NumpadAdd") return { type: "zoom-in" };
    if (key === "-" || key === "_" || code === "Minus" || code === "NumpadSubtract") return { type: "zoom-out" };
    if (event.shiftKey) return key === "r" ? { type: "swallow" } : null;
    if (code === "Digit0" || code === "Numpad0" || key === "0") return { type: "zoom-reset" };
    if (code === "Digit1" || code === "Numpad1" || key === "1") return { type: "fit" };
    if (code === "Digit2" || code === "Numpad2" || key === "2") return { type: "fit-selection" };
    if (key === "a") return { type: "select-all" };
    if (key === "d") return { type: "duplicate" };
    if (key === "r") return { type: "swallow" };
    return null;
  }
  if (mod || event.ctrlKey || event.metaKey) return null;

  if (key === "Escape") return { type: "escape" };
  if (key === "Delete" || key === "Backspace") return event.altKey ? null : { type: "remove" };
  if (key === "Enter") return event.altKey || event.shiftKey ? null : { type: "open" };
  const arrow = ARROWS[key];
  if (arrow && !event.altKey) {
    const step = event.shiftKey ? NUDGE_SHIFT : NUDGE;
    return { type: "nudge", dx: arrow[0] * step, dy: arrow[1] * step };
  }
  if (!event.shiftKey && !event.altKey && TOOL_KEYS[key]) return { type: "tool", tool: TOOL_KEYS[key] };
  return null;
}

/** Where a key press happened, for keyDecision. */
export type KeyContext = {
  /** In a text field (a note being typed in, the chat's composer). */
  editable: boolean;
  /** On the canvas or the page itself, not in another panel (the sidebar, the chat). */
  onCanvas: boolean;
  viewerOpen: boolean;
};

/** Where a key press's target is: in the surface, the page itself (the body), or another panel. */
export type KeyPlace = "surface" | "page" | "elsewhere";

/**
 * Whether a key press is on the canvas (KeyContext.onCanvas). The body
 * counts only when the last press was on the surface (focus falls there
 * when a card's button goes away): a click on the chat's transcript or the
 * sidebar's background leaves the focus on the body too, and the keys
 * pressed next are meant for that panel, not for the selected cards.
 */
export function keyOnCanvas(place: KeyPlace, lastPressOnSurface: boolean): boolean {
  return place === "surface" || (place === "page" && lastPressOnSurface);
}

// Page zoom (⌘= ⌘- ⌘0, the View menu's) and reload (⌘R) would act on the
// whole window, the editor's zoom included and unsaved canvas edits lost,
// so they are kept from the browser and the menu wherever the focus is.
const GUARDED = new Set<CanvasKeyAction["type"]>(["zoom-in", "zoom-out", "zoom-reset", "swallow"]);
// What acts on the selection only acts with the focus on the canvas: Delete
// in the sidebar or the chat must not take cards off it, nor while the
// viewer holds the keys.
const ON_CANVAS = new Set<CanvasKeyAction["type"]>(["select-all", "escape", "remove", "duplicate", "nudge", "tool", "open"]);

/**
 * What the page does with a key press it found an action for: `prevent`
 * keeps it from the browser and the menu (and from Electron's Undo, which
 * would otherwise run too), `act` runs the action. Text fields keep their
 * keys, except the guarded ones.
 */
export function keyDecision(action: CanvasKeyAction | null, context: KeyContext): { prevent: boolean; act: boolean } {
  if (!action) return { prevent: false, act: false };
  if (GUARDED.has(action.type)) return { prevent: true, act: !context.editable && action.type !== "swallow" };
  if (context.editable) return { prevent: false, act: false };
  if (ON_CANVAS.has(action.type) && (!context.onCanvas || context.viewerOpen)) return { prevent: false, act: false };
  return { prevent: true, act: true };
}

export type ViewerKeyAction =
  | { type: "toggle" }
  | { type: "shuttle"; direction: 1 | -1 }
  | { type: "stop" }
  | { type: "step"; frames: number }
  | { type: "seek"; seconds: number }
  | { type: "start" }
  | { type: "end" }
  | { type: "mark-in" }
  | { type: "mark-out" }
  | { type: "clear-marks" }
  | { type: "close" };

/**
 * The large viewer's keys, an editor's: Space plays and pauses, J/K/L
 * shuttle back, stop and forward, ←/→ step a frame (Shift: a second), Home
 * and End (↑/↓ too) go to the ends, I and O mark, ⌥X clears the marks, Esc
 * closes. Command-key presses are left to the canvas table (undo, zoom).
 */
export function viewerKeyAction(event: KeyInput): ViewerKeyAction | null {
  if (event.metaKey || event.ctrlKey) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.altKey) return key === "x" || event.code === "KeyX" ? { type: "clear-marks" } : null;
  switch (key) {
    case " ": return { type: "toggle" };
    case "j": return { type: "shuttle", direction: -1 };
    case "k": return { type: "stop" };
    case "l": return { type: "shuttle", direction: 1 };
    case "ArrowLeft": return event.shiftKey ? { type: "seek", seconds: -1 } : { type: "step", frames: -1 };
    case "ArrowRight": return event.shiftKey ? { type: "seek", seconds: 1 } : { type: "step", frames: 1 };
    case "Home": case "ArrowUp": return { type: "start" };
    case "End": case "ArrowDown": return { type: "end" };
    case "i": return { type: "mark-in" };
    case "o": return { type: "mark-out" };
    case "Escape": return { type: "close" };
    default: return null;
  }
}

/** The fastest J or L shuttles, as a multiple of real time. */
export const SHUTTLE_MAX = 8;

/**
 * The shuttle rate after a J (-1) or L (1) press, from `rate` (0 when
 * stopped, negative going backwards): the same way again doubles it up to
 * SHUTTLE_MAX, the other way starts over at real time in that direction.
 */
export function nextShuttleRate(rate: number, direction: 1 | -1): number {
  if (rate !== 0 && Math.sign(rate) === direction) return direction * Math.min(SHUTTLE_MAX, Math.abs(rate) * 2);
  return direction;
}
