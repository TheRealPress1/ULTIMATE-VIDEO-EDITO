/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The two objects the project Canvas page is built on, and the contract
// between the slices that build it:
// - CanvasSession: the content of one project's canvas.json, its history,
//   and the brief card's brief.md. What a card shows and every change to it
//   go through here; it saves, merges and journals on its own.
// - CanvasView: how this window is looking at it (selection, camera, tool,
//   which card plays or is being edited). Never saved into canvas.json.
// The data model (items, patches, layout) is @diffusionstudio/dapi's
// canvas*.ts; this file only adds what a live page needs on top.

import type { CanvasFile, CanvasItem, CanvasPoint } from "@diffusionstudio/dapi";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * An item to add: any CanvasItem without its id, which the session assigns
 * (a short id from newItemId). Pass `id` only to keep one you already have
 * (a paste of copied cards); a taken id is replaced by a fresh one.
 */
export type NewCanvasItem = DistributiveOmit<CanvasItem, "id"> & { id?: string };

/**
 * Fields to change on one item. `id` and `type` never change; `undefined`
 * removes an optional field (`{ color: undefined }` back to the default).
 * Fields the item's type does not have are stored like unknown fields, so
 * keep to the type's own.
 */
export type CanvasItemFields = Partial<DistributiveOmit<CanvasItem, "id" | "type">>;

/** Field changes by item id, for several items in one step. */
export type CanvasChanges = Readonly<Record<string, CanvasItemFields>>;

/**
 * Whether there is a canvas to draw.
 * - "loading": the first read is on its way; canvas() is empty.
 * - "ready": canvas() is the file (plus unsaved local edits).
 * - "broken": canvas.json on disk cannot be read (invalid JSON, a newer
 *   version, too big). canvas() keeps the last good state and edits still
 *   apply in memory, but nothing is saved until the user picks
 *   reloadFromDisk() or overwriteDisk(); `error` says what is wrong, for the
 *   banner ("canvas.json has an error").
 */
export type CanvasLoadState = { status: "loading" } | { status: "ready" } | { status: "broken"; error: string };

/** A step made by someone else (an agent, or a hand edit to the file) that arrived while the page was open. */
export type CanvasAgentStep = {
  /** The items it added or changed, for the brief glow. */
  ids: string[];
  /** Its history label, such as "Agent: added 3 notes". */
  label: string;
  /** When it arrived (ms since the epoch), so the glow can fade. */
  at: number;
};

/** brief.md as the Brief card shows it. `digest` is the version saveBrief writes over. */
export type CanvasBrief = { text: string | null; digest: string | null; exists: boolean };

/** Typing in the Brief card's editor that the session holds while it is open (CanvasSession.holdBriefDraft). */
export type CanvasBriefDraft = {
  /** Whether there is typing to save. */
  owed(): boolean;
  /** Saves it over the version the typing started from; resolves once it is on disk or the card has said why not. */
  save(): Promise<void>;
};

/**
 * A drag, a resize or any other change made of many small updates that the
 * user means as one: it shows at once and becomes ONE history step (and one
 * save) when committed.
 */
export type CanvasGesture = {
  /**
   * Sets the gesture's changes, replacing the previous call's. `fn` gets the
   * canvas as it was when the gesture began (do not change it) and returns
   * the fields to change per item id, computed from that start, so a long
   * drag never drifts: `(start) => ({ [id]: { x: startX + dx, y: startY + dy } })`.
   */
  update(fn: (start: CanvasFile) => CanvasChanges): void;
  /** Ends the gesture as one history step labelled with its label; a gesture that changed nothing leaves no step. */
  commit(): void;
  /** Ends the gesture and puts every item back where it began. */
  cancel(): void;
};

/**
 * One project's canvas while a page shows it. Reactive: every accessor
 * tracks, so components read it directly. Changes go through the methods,
 * never by changing what canvas() returns.
 *
 * Every change method is one history step with the label given (the Undo
 * menu's "Undo Move 3 items"), applies at once and is saved shortly after.
 * Starting a change while a gesture is open commits the gesture first.
 */
export interface CanvasSession {
  /**
   * The project folder. Follows the project when a draft is saved
   * elsewhere; "" while the folder moves, when saves wait.
   */
  readonly dir: () => string;
  readonly projectId: string;

  state(): CanvasLoadState;

  /** The whole canvas: items in z-order (draw sections first, then the rest in this order). */
  canvas(): CanvasFile;
  /** One item by id (reactive, cheap: an index, not a scan); undefined when it is not on the canvas. */
  item(id: string): CanvasItem | undefined;

  /** Adds items on top, returning their ids in order. */
  add(items: readonly NewCanvasItem[], label: string): string[];
  update(id: string, fields: CanvasItemFields, label: string): void;
  /** Changes several items in one step (a color for the selection, an arrow-key nudge). */
  updateMany(changes: CanvasChanges, label: string): void;
  /** Takes items off the canvas ("Remove from canvas"): the files they show stay where they are. */
  remove(ids: readonly string[], label: string): void;
  /** Moves items to the top of the z-order, keeping their order among themselves. */
  bringToFront(ids: readonly string[], label: string): void;

  /** Starts a gesture; see CanvasGesture. */
  beginGesture(label: string): CanvasGesture;

  /**
   * Undo and redo, by step, up to 200 steps. Undo reverts only what is still
   * as the step left it (rebasePatchInverse): a field changed since, by the
   * user or an agent, keeps its newer value. A step with nothing left to
   * revert is skipped. Agent steps are steps like any other.
   */
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** The label of the step undo() would revert, or null. */
  undoLabel(): string | null;
  redoLabel(): string | null;

  /** The latest step that came from outside the page (see CanvasAgentStep), or null. */
  lastAgentStep(): CanvasAgentStep | null;

  /**
   * Whether anything is still owed to disk: a save waiting or running, a
   * paste or drop on its way in, or the Brief's unsaved typing. Leaving the
   * page waits while it is true.
   */
  saving(): boolean;
  /** saving() without the Brief's typing, for a "Saving…" hint that does not show while someone types. */
  writing?(): boolean;
  /** Why the last save failed ("Could not save: …"), or null; it is tried again with the next change. */
  saveError?(): string | null;
  /** Files being linked into the project's media library ("Linking 3 clips…"), or null. */
  importing(): { count: number } | null;

  /**
   * Adds a file card per path (absolute; a folder's path ends with "/"),
   * several in a grid whose top-left is `at` (the drop point), or at a free
   * spot right of everything without it. Kind and size come from the path.
   * Video, image and audio files are also linked into the project's media
   * library (in place, never copied); cloud-only files and folders are not.
   * Resolves with the new cards' ids.
   */
  addFiles(paths: readonly string[], at?: CanvasPoint): Promise<string[]>;
  /** Adds a link card for an http(s) address, its preview filled in when the page answers. Null for an unsafe address. */
  addLink(url: string, at?: CanvasPoint): Promise<string | null>;
  /** Saves a pasted or dropped image into the project (canvas-files/) and adds a card for it. */
  addImage(image: Blob, at?: CanvasPoint): Promise<string>;

  brief(): CanvasBrief;
  /**
   * Saves brief.md over `base`, the digest of the version the typing started
   * from (brief().digest when it is left out); a newer one on disk is kept
   * and shown instead (the save is refused with CanvasBriefConflict).
   */
  saveBrief(text: string, base?: string | null): Promise<void>;
  /**
   * Holds the Brief card's typing while its editor is open: saving() reports
   * it while it is owed, so leaving waits, and flush() saves it first. The
   * card calls `changed` when owed() may have flipped and `release` when the
   * editor closes.
   */
  holdBriefDraft?(draft: CanvasBriefDraft): { changed(): void; release(): void };

  /** In the "broken" state: drops local edits and reads canvas.json again. */
  reloadFromDisk(): Promise<void>;
  /** In the "broken" state: writes the canvas the page shows over the file on disk (refused when canKeepCanvas() is false). */
  overwriteDisk(): Promise<void>;
  /**
   * In the "broken" state: whether overwriteDisk() has a canvas to keep, one
   * the page read or changed. Not the empty one a page that could not read
   * the file starts with, nor over a newer format's file.
   */
  canKeepCanvas?(): boolean;

  /** Saves now; resolves when what was changed before the call is on disk (fails fast in the "broken" state). */
  flush(): Promise<void>;
  /** Stops watching and saving; called when the page leaves (after a flush). */
  dispose(): void;
}

export type CanvasCamera = {
  /** Screen offset of the canvas origin in CSS pixels: screen = world × zoom + (x, y). */
  x: number;
  y: number;
  /** 1 is 100%; kept between CANVAS_ZOOM_MIN and CANVAS_ZOOM_MAX (canvas-view.ts). */
  zoom: number;
};

/** The toolbar's modes: Select (V), Hand (H), Note (N: click to place one), Section (S: drag to draw one). */
export type CanvasTool = "select" | "hand" | "note" | "section";

/** The one card playing inline, and where in its file (seconds). */
export type CanvasPlaying = { id: string; time: number };

/**
 * How this window looks at a canvas: nothing here is saved into the
 * project. The camera is remembered per project in this app's settings so a
 * canvas reopens where it was left; the rest starts fresh with each page.
 */
export interface CanvasView {
  /** The selected item ids. Ids no longer on the canvas may linger: check with session.item. */
  selection(): ReadonlySet<string>;
  /** Whether one id is selected; tracks only that id, so a card re-renders only when its own state flips. */
  isSelected(id: string): boolean;
  setSelection(ids: Iterable<string>): void;

  camera(): CanvasCamera;
  /** Moves the camera (zoom clamped); remembered shortly after the last move. */
  setCamera(camera: CanvasCamera): void;

  tool(): CanvasTool;
  setTool(tool: CanvasTool): void;

  playing(): CanvasPlaying | null;
  setPlaying(playing: CanvasPlaying | null): void;

  /** The note or title being typed into, or null. */
  editing(): string | null;
  setEditing(id: string | null): void;

  /** Remembers the camera now and stops; called when the page leaves. */
  dispose(): void;
}
