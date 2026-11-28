/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What a CanvasSession (./canvas-session) is made of, without Solid: the
// canvas, its history and gestures, and how it stays in step with
// canvas.json and brief.md on disk. Main and the rest of the app come in as
// options, so all of it is tested with fakes.
//
// Two writers share canvas.json, the page and agents (canvas_edit, or a
// person in a text editor), and both write it whole. So:
// - The page writes with the digest of the version it last read or wrote
//   (CANVAS_WRITE `base`). A write that finds the file moved on gets what is
//   there now instead; that is merged in (merge3, with the version both
//   started from as the base) and the write tried again.
// - What arrives from outside, on a conflict or from the watcher (which
//   leaves out the page's own writes), is merged the same way and becomes
//   ONE undoable step, "Agent: added 3 notes".
// - Only the user's changes are written: opening the page or merging never
//   writes, and an empty canvas never creates the file, so a project the
//   user only looked at stays exactly as it was.
// - Changes are saved 250 ms after the last one (a burst is one write) and at
//   once on flush: blur, leaving the page, quit and a turn sent to an agent
//   all flush, through the project's save participants.
// - Until they are on disk, changes are journaled in localStorage under the
//   project folder, so a crash or a reload loses nothing: the next open
//   merges them back over whatever the file became meanwhile.
// - A canvas.json that cannot be read (invalid JSON from a half-written hand
//   edit, a newer format, too big) leaves the last good canvas on screen and
//   saves nothing until the user picks Reload or Keep my canvas; a flush
//   then fails at once rather than hang a quit or a turn. A newer format's
//   file is never overwritten, and neither is one the page never read
//   while it owes nothing: its canvas is only the empty one it started as.
// - brief.md is written over the version the typing started from, so one an
//   agent wrote meanwhile is a conflict, never lost. The Brief card's typing
//   is held here while its editor is open (openBriefDraft), so leaving waits
//   for it as it does for the canvas.
// - Disk work runs one task at a time, so a read never lands between a write
//   and its answer, and everything waits while a draft's folder moves.

import {
  BRIEF_FILE,
  CANVAS_FILE,
  CANVAS_VERSION,
  applyPatch,
  defaultSize,
  describeCanvasPatch,
  diffCanvas,
  gridLayout,
  gridSize,
  invertPatch,
  isEmptyPatch,
  isSafeWebUrl,
  kindOfPath,
  merge3,
  newItemId,
  parseCanvas,
  patchTouchedIds,
  placeNew,
  relativizePath,
  serializeCanvas,
} from "@diffusionstudio/dapi";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { amendStep, emptyHistory, recordStep, redoStep, undoStep } from "./canvas-history";

import type { CanvasFile, CanvasItem, CanvasLink, CanvasPatch, CanvasPoint } from "@diffusionstudio/dapi";
import type { CanvasFileRead, CanvasFileStatus, CanvasLinkPreview } from "@desktop/canvas-types";
import type { MainRequestMap } from "@desktop/main-channels";
import type { ProjectSaveState } from "@/projects/edits";
import type { CanvasHistory } from "./canvas-history";
import type { CanvasAgentStep, CanvasBrief, CanvasBriefDraft, CanvasChanges, CanvasGesture, CanvasItemFields, CanvasLoadState, CanvasSession, NewCanvasItem } from "./types";

/** How long the canvas rests after a change before it is written. */
export const CANVAS_SAVE_DELAY = 250;

/** Conflicts a save merges and tries again after, before it gives up until the next change. */
export const CANVAS_SAVE_RETRIES = 3;

/** Where pasted and dropped image bytes are saved in the project (outside `assets/`, which the library prunes). */
export const CANVAS_FILES_DIR = "canvas-files";

/** The localStorage key unsaved canvas changes are journaled under, per project folder. */
export const canvasJournalKey = (dir: string): string => `cutroom:pending-canvas:v1:${dir}`;

/**
 * Whether a changed project file (project-relative, as the watcher reports
 * it) is the Canvas's rather than the composition's: canvas.json, brief.md
 * and the pasted images. The editor reloads nothing for these.
 */
export function isCanvasFile(path: string): boolean {
  return path === CANVAS_FILE || path === BRIEF_FILE || path === CANVAS_FILES_DIR || path.startsWith(`${CANVAS_FILES_DIR}/`);
}

type CanvasChannel =
  | typeof MAIN_CHANNELS.CANVAS_READ
  | typeof MAIN_CHANNELS.CANVAS_WRITE
  | typeof MAIN_CHANNELS.CANVAS_BRIEF_READ
  | typeof MAIN_CHANNELS.CANVAS_BRIEF_WRITE
  | typeof MAIN_CHANNELS.CANVAS_SAVE_IMAGE
  | typeof MAIN_CHANNELS.CANVAS_LINK_PREVIEW
  | typeof MAIN_CHANNELS.CANVAS_FILE_STATUS;

/** The part of the main bridge the canvas uses (`mainBridge` is one). */
export type CanvasBridge = {
  call<C extends CanvasChannel>(channel: C, data: MainRequestMap[C]["request"]): Promise<MainRequestMap[C]["response"]>;
};

/** What linking media into the project's library came to. */
export type CanvasImportOutcome = { linked: number; failed: { source: string; error: Error }[] };

/** The media library import queue (./canvas-import), as the session uses it. */
export type CanvasImports = {
  /** Links `sources` (absolute, or project-relative) into `dir`'s library, after whatever is already queued for it. */
  enqueue(dir: string, sources: readonly string[]): Promise<CanvasImportOutcome>;
  /** The files queued or being linked for `dir`. */
  pending(dir: string): number;
  /** Calls `listener` whenever a count changes; returns what stops it. */
  subscribe(listener: () => void): () => void;
};

/** A member of the project's close/quit/turn save barrier (projects/edits.ts). */
export type CanvasSaveParticipant = {
  state(): ProjectSaveState;
  flush(): Promise<void>;
  retry(): Promise<void>;
};

export type CanvasStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type CanvasCoreOptions = {
  projectId: string;
  /** The project folder; "" while it moves. Follow it with setDir. */
  dir: string;
  /** Main. Without it (a browser with no main process) the canvas lives in memory: nothing is read or written. */
  bridge: CanvasBridge | null;
  /** What a canvas in memory starts as. */
  initial?: CanvasFile;
  /** Where unsaved changes are journaled (localStorage). */
  storage?: CanvasStorage | null;
  /** Watches the project folder (projects/host.ts watchProject). */
  watch?: (dir: string, onChange: (paths: string[]) => void) => () => void;
  /** Joins the project's save barrier (projects/edits.ts registerProjectSaveParticipant). */
  registerParticipant?: (dir: string, participant: CanvasSaveParticipant) => () => void;
  imports?: CanvasImports | null;
  /** Told when linking media into the library failed, with what to say. */
  onImportError?: (message: string) => void;
  /** Uniform in [0, 1), for item ids. */
  random?: () => number;
  now?: () => number;
  /** Called after anything changed, for the reactive layer to catch up. */
  notify?: () => void;
  saveDelay?: number;
};

/** brief.md changed on disk while the user edited it: the newer one is kept and shown, their text was not saved. */
export class CanvasBriefConflict extends Error {
  constructor() {
    super("brief.md changed while you were editing it. The newer version is shown; your text was not saved.");
    this.name = "CanvasBriefConflict";
  }
}

const emptyCanvas = (): CanvasFile => ({ version: CANVAS_VERSION, items: [] });

/** No items and nothing else worth a file: what is never written to a project that has no canvas.json. */
const isBlank = (canvas: CanvasFile): boolean => !canvas.items.length && Object.keys(canvas).every((key) => key === "version" || key === "items");

/**
 * A plain copy of JSON data. Callers hand in values read from the store
 * (a duplicated card, a field copied from another), which are proxies that
 * structuredClone refuses; JSON reads through them.
 */
export const plain = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/** `item` with `fields` set: undefined removes a field, id and type stay. */
function withFields(item: CanvasItem, fields: CanvasItemFields): CanvasItem {
  const next: Record<string, unknown> = { ...item };
  for (const [key, value] of Object.entries(fields)) {
    if (key === "id" || key === "type" || key === "__proto__") continue;
    if (value === undefined) delete next[key];
    else next[key] = plain(value);
  }
  return next as CanvasItem;
}

/** `canvas` with `changes` applied per item id (see withFields); the same canvas when no item is named. */
export function withChanges(canvas: CanvasFile, changes: CanvasChanges): CanvasFile {
  let changed = false;
  const items = canvas.items.map((item) => {
    const fields = Object.hasOwn(changes, item.id) ? changes[item.id] : undefined;
    if (!fields) return item;
    changed = true;
    return withFields(item, fields);
  });
  return changed ? { ...canvas, items } : canvas;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Whether `text` is a canvas.json from a newer format, which this app must never write over. */
export function isNewerCanvas(text: string): boolean {
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ""));
    return typeof data?.version === "number" && data.version > CANVAS_VERSION;
  } catch {
    return false;
  }
}

/** The extension a pasted image's bytes are saved with, by its type. */
export function imageExtension(mime: string): string {
  const known: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/heif": "heif",
    "image/avif": "avif",
    "image/tiff": "tiff",
    "image/bmp": "bmp",
  };
  return known[mime.toLowerCase()] ?? "png";
}

const PREVIEW_TEXT_MAX: Record<"title" | "site" | "description", number> = { title: 300, site: 100, description: 1000 };

/**
 * The fields a link preview fills in on `item`, which was `created` as it
 * is in the step that added it: only fields still as they were made, so a
 * title the user typed while the page answered stays theirs. Text is
 * trimmed and capped; the image must be a safe web address.
 */
export function linkPreviewFields(preview: CanvasLinkPreview, item: CanvasLink, created: CanvasLink): CanvasItemFields {
  const out: Record<string, string> = {};
  const offer = (key: "title" | "site" | "description" | "image", value: unknown) => {
    if (typeof value !== "string") return;
    const text = key === "image" ? value.trim() : value.trim().slice(0, PREVIEW_TEXT_MAX[key]);
    if (!text || (key === "image" && !isSafeWebUrl(text))) return;
    if (item[key] !== created[key] || item[key] === text) return;
    out[key] = text;
  };
  offer("title", preview.title);
  offer("site", preview.site);
  offer("description", preview.description);
  offer("image", preview.image);
  return out as CanvasItemFields;
}

/** brief.md as the Brief card shows it, from what main read. */
const briefOf = (read: CanvasFileRead): CanvasBrief => ({ text: read.digest === null ? null : read.text, digest: read.digest, exists: read.digest !== null });

/**
 * Unsaved changes as journaled: the canvas the page showed, the digest of
 * the version on disk it was made from, and the patch from that version to
 * it. The patch is small and gives the version back (applyPatch with its
 * inverse), so a restore can merge three ways without storing the canvas
 * twice.
 */
type CanvasJournal = { version: 1; projectId: string; digest: string | null; canvas: CanvasFile; patch: CanvasPatch };

/** The journal for `dir`, or null when there is none, it is another project's, or it cannot be read. */
export function readCanvasJournal(storage: CanvasStorage, dir: string, projectId: string): { canvas: CanvasFile; base: CanvasFile; digest: string | null } | null {
  let raw: string | null;
  try {
    raw = storage.getItem(canvasJournalKey(dir));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const journal = JSON.parse(raw) as CanvasJournal;
    if (journal?.version !== 1 || typeof journal.canvas !== "object" || typeof journal.patch !== "object") throw new Error("not a canvas journal");
    if (journal.projectId && projectId && journal.projectId !== projectId) return null;
    const parsed = parseCanvas(JSON.stringify(journal.canvas));
    if (!parsed.ok) throw new Error(parsed.error);
    const patch = journal.patch;
    if (![patch.added, patch.removed, patch.changed].every(Array.isArray)) throw new Error("not a canvas patch");
    const base = applyPatch(parsed.canvas, invertPatch(patch));
    return { canvas: parsed.canvas, base, digest: typeof journal.digest === "string" ? journal.digest : null };
  } catch (error) {
    // Left where it is: the next unsaved change replaces it.
    console.warn("[canvas] the journal of unsaved changes could not be read; ignored", error);
    return null;
  }
}

type Broken = {
  error: string;
  /** The digest of the file that could not be read: what Keep my canvas writes over. Undefined when it could not even be read. */
  digest: string | null | undefined;
  /** A newer format's file: never overwritten. */
  newer: boolean;
};

type OpenGesture = { start: CanvasFile; live: CanvasFile; label: string };

const PASTE_CLOSED = "The canvas closed before the picture was added.";

/** A gesture that does nothing: what beginGesture gives once the session is disposed. */
const INERT_GESTURE: CanvasGesture = { update: () => {}, commit: () => {}, cancel: () => {} };

export class CanvasCore {
  readonly projectId: string;
  private dirValue: string;
  private readonly bridge: CanvasBridge | null;
  private readonly options: CanvasCoreOptions;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly saveDelay: number;

  /** The committed canvas: plain data, never changed in place. */
  private current: CanvasFile;
  /** The version last read from or written to disk: the base of every merge. */
  private synced: CanvasFile;
  /** That version's digest; null for "no file"; undefined before the first read answered. */
  private digest: string | null | undefined;
  private loaded = false;
  private status: CanvasLoadState;
  private broken: Broken | null = null;
  private saveError: string | null = null;
  private savedAt = 0;

  private history: CanvasHistory = emptyHistory();
  private gesture: OpenGesture | null = null;
  private gestureWaiters: (() => void)[] = [];
  private waitingExternal: { disk: CanvasFile; label?: string } | null = null;
  private lastAgent: CanvasAgentStep | null = null;

  /** Local changes made, and the count of them on disk: unequal while something is owed. */
  private revision = 0;
  private savedRevision = 0;
  private writing = false;

  private briefState: CanvasBrief = { text: null, digest: null, exists: false };
  /** The page's own brief writes, from the digest each replaced to the one it made, so a save queued behind another builds on it. */
  private readonly briefLineage = new Map<string | null, string | null>();
  private briefSaves = 0;
  private briefVersion = 0;
  /** The Brief card's typing while its editor is open (holdBriefDraft). */
  private briefDraft: CanvasBriefDraft | null = null;
  /** Pastes and drops still waiting on main before they add their cards: what they add is owed too. */
  private readonly adds = new Set<Promise<unknown>>();

  private queue: Promise<void> = Promise.resolve();
  private queuedDrain: Promise<void> | null = null;
  private queuedRefresh: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirWaiters: { resolve: () => void; reject: (error: Error) => void }[] = [];
  private stopWatch: (() => void) | undefined;
  private unregister: (() => void) | undefined;
  /** The last folder the canvas had: where its journal and save participant are while it moves. */
  private home = "";
  private readonly stopImports: (() => void) | undefined;
  private readonly blobUrls = new Set<string>();
  private disposed = false;

  // The project's save barrier (leaving, quitting, sending a turn) must not be
  // held hostage by a canvas.json someone else broke: what is owed here is in
  // the journal and comes back on the next open, and the page says so with its
  // own pill. Only a real failed write blocks. The Brief's typing is not
  // brief.md's, so it is still saved.
  private readonly participant: CanvasSaveParticipant = {
    state: () => (this.broken ? { status: "saved", ...(this.savedAt ? { savedAt: this.savedAt } : {}) } : this.saveState()),
    flush: () => (this.broken ? this.saveDraft() : this.flush()),
    retry: () => this.retry(),
  };

  constructor(options: CanvasCoreOptions) {
    this.options = options;
    this.projectId = options.projectId;
    this.dirValue = options.dir;
    this.bridge = options.initial ? null : options.bridge;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.saveDelay = options.saveDelay ?? CANVAS_SAVE_DELAY;
    this.current = plain(options.initial ?? emptyCanvas());
    this.synced = this.current;
    this.status = this.bridge ? { status: "loading" } : { status: "ready" };
    this.stopImports = this.bridge ? options.imports?.subscribe(() => this.notify()) : undefined;
    if (!this.bridge) return;
    if (this.dirValue) this.settleIn();
    void this.enqueue(() => this.load()).catch((error) => console.warn("[canvas] load failed", error));
  }

  // ---------------------------------------------------------------------------
  // Reading

  /** What to draw: an open gesture's live state, else the committed canvas. */
  view(): CanvasFile {
    return this.gesture?.live ?? this.current;
  }

  state(): CanvasLoadState {
    return this.status;
  }

  /** Whether anything is owed to disk: what writesPending() reports, or the Brief's typing. Leaving the page waits on it. */
  saving(): boolean {
    return this.writesPending() || !!this.briefDraft?.owed();
  }

  /**
   * Whether a save is waiting or running, or a paste or drop is on its way
   * in. The Brief's typing is left out, as a note's is: this is what the
   * "Saving…" hint and the project's save state show.
   */
  writesPending(): boolean {
    const busy = this.writing || this.briefSaves > 0 || this.adds.size > 0;
    if (!this.bridge || this.broken || this.saveError) return busy;
    return this.dirty() || busy;
  }

  /** Why the last save failed (it is tried again with the next change), or null. */
  saveErrorMessage(): string | null {
    return this.saveError;
  }

  importing(): { count: number } | null {
    const count = this.bridge && this.dirValue ? (this.options.imports?.pending(this.dirValue) ?? 0) : 0;
    return count ? { count } : null;
  }

  brief(): CanvasBrief {
    return this.briefState;
  }

  lastAgentStep(): CanvasAgentStep | null {
    return this.lastAgent;
  }

  canUndo(): boolean {
    return this.history.undo.length > 0;
  }

  canRedo(): boolean {
    return this.history.redo.length > 0;
  }

  /** The label of the step undo() would revert, or null. */
  undoLabel(): string | null {
    return this.history.undo.at(-1)?.label ?? null;
  }

  redoLabel(): string | null {
    return this.history.redo.at(-1)?.label ?? null;
  }

  /** The page's part in the project's save state (projectSaveState). */
  saveState(): ProjectSaveState {
    if (this.broken && this.dirty()) return { status: "error", error: this.brokenMessage() };
    if (this.saveError) return { status: "error", error: this.saveError };
    if (this.writesPending()) return { status: "saving" };
    return { status: "saved", ...(this.savedAt ? { savedAt: this.savedAt } : {}) };
  }

  private dirty(): boolean {
    return this.revision !== this.savedRevision;
  }

  // ---------------------------------------------------------------------------
  // Changing

  /** Adds items on top as one step; returns their ids and the step's id. */
  private insert(items: readonly NewCanvasItem[], label: string): { ids: string[]; step: number | null } {
    if (this.disposed) return { ids: [], step: null };
    this.settleGesture();
    const taken = new Set(this.current.items.map((item) => item.id));
    const made = items.map((item) => {
      const id = item.id && !taken.has(item.id) ? item.id : newItemId(this.random, item.type, taken);
      taken.add(id);
      return { ...plain(item), id } as CanvasItem;
    });
    const step = this.commit(this.current, { ...this.current, items: [...this.current.items, ...made] }, label);
    return { ids: made.map((item) => item.id), step };
  }

  add(items: readonly NewCanvasItem[], label: string): string[] {
    return this.insert(items, label).ids;
  }

  /** Any change as one step: `next` gets the canvas as it is, an open gesture committed first. */
  change(next: (canvas: CanvasFile) => CanvasFile, label: string): void {
    if (this.disposed) return;
    this.settleGesture();
    this.commit(this.current, next(this.current), label);
  }

  update(id: string, fields: CanvasItemFields, label: string): void {
    this.change((canvas) => withChanges(canvas, { [id]: fields }), label);
  }

  updateMany(changes: CanvasChanges, label: string): void {
    this.change((canvas) => withChanges(canvas, changes), label);
  }

  remove(ids: readonly string[], label: string): void {
    const gone = new Set(ids);
    this.change((canvas) => ({ ...canvas, items: canvas.items.filter((item) => !gone.has(item.id)) }), label);
  }

  bringToFront(ids: readonly string[], label: string): void {
    const front = new Set(ids);
    this.change((canvas) => ({ ...canvas, items: [...canvas.items.filter((item) => !front.has(item.id)), ...canvas.items.filter((item) => front.has(item.id))] }), label);
  }

  beginGesture(label: string): CanvasGesture {
    this.settleGesture();
    if (this.disposed) return INERT_GESTURE;
    const open: OpenGesture = { start: this.current, live: this.current, label };
    this.gesture = open;
    const active = () => this.gesture === open;
    return {
      update: (fn) => {
        if (!active()) return;
        open.live = withChanges(open.start, fn(open.start));
        this.notify();
      },
      commit: () => {
        if (active()) this.settleGesture();
      },
      cancel: () => {
        if (!active()) return;
        this.gesture = null;
        this.notify();
        this.gestureEnded();
      },
    };
  }

  undo(): void {
    this.travel(undoStep);
  }

  redo(): void {
    this.travel(redoStep);
  }

  private travel(move: typeof undoStep): void {
    if (this.disposed) return;
    this.settleGesture();
    const result = move(this.history, this.current);
    this.history = result.history;
    if (!result.step) return this.notify();
    this.current = result.canvas;
    this.touched();
  }

  /** Makes `next` the canvas as one step (none when it changes nothing); returns the step's id. */
  private commit(from: CanvasFile, next: CanvasFile, label: string): number | null {
    const patch = diffCanvas(from, next);
    this.current = next;
    if (isEmptyPatch(patch)) {
      this.notify();
      return null;
    }
    const recorded = recordStep(this.history, patch, label);
    this.history = recorded.history;
    this.touched();
    return recorded.id;
  }

  /** The canvas changed here: it is owed to disk. */
  private touched(): void {
    this.revision++;
    this.journal();
    this.scheduleSave();
    this.notify();
  }

  /** Ends an open gesture as its step, before any other change, so a change never lands inside one. */
  private settleGesture(): void {
    const open = this.gesture;
    if (!open) return;
    this.gesture = null;
    this.commit(open.start, open.live, open.label);
    this.gestureEnded();
  }

  private gestureEnded(): void {
    for (const run of this.gestureWaiters.splice(0)) run();
  }

  /** Runs `run` now, or when the open gesture ends: what comes from outside never lands inside a drag. */
  private afterGesture(run: () => void): void {
    if (this.gesture) this.gestureWaiters.push(run);
    else run();
  }

  private untilNoGesture(): Promise<void> {
    return new Promise((resolve) => this.afterGesture(resolve));
  }

  /**
   * Merges `theirs`, a version of the canvas from outside, into what the
   * page shows: what it changed becomes one step, reported by lastAgentStep.
   * Never writes; changes still owed are saved over it as they would have
   * been. `digest` is the version's, undefined when it did not come from disk.
   */
  private absorb(theirs: CanvasFile, digest: string | null | undefined, label?: string): void {
    const merged = merge3(this.synced, this.current, theirs);
    this.synced = theirs;
    if (digest !== undefined) this.digest = digest;
    const patch = diffCanvas(this.current, merged);
    this.current = merged;
    if (!isEmptyPatch(patch)) {
      const text = label ?? `Agent: ${describeCanvasPatch(patch, merged)}`;
      this.history = recordStep(this.history, patch, text).history;
      this.lastAgent = { ids: patchTouchedIds(patch), label: text, at: this.now() };
    }
    this.journal();
    this.notify();
  }

  /** A canvas from outside the page, without its digest: what the lab plays an agent with. */
  receiveExternal(disk: CanvasFile, label?: string): void {
    if (this.disposed) return;
    this.waitingExternal = { disk: plain(disk), label };
    this.afterGesture(() => {
      const waiting = this.waitingExternal;
      this.waitingExternal = null;
      if (waiting) this.absorb(waiting.disk, undefined, waiting.label);
    });
  }

  // ---------------------------------------------------------------------------
  // Adding files, links and images

  async addFiles(paths: readonly string[], at?: CanvasPoint): Promise<string[]> {
    if (!paths.length || this.disposed) return [];
    return this.arriving(() => this.addFilesNow(paths, at));
  }

  private async addFilesNow(paths: readonly string[], at?: CanvasPoint): Promise<string[]> {
    const statuses = await this.fileStatus(paths);
    // The page went while main answered: no card, so nothing to link either.
    if (this.disposed) return [];
    const dir = this.dirValue;
    const entries = paths.map((path, index) => {
      const status = statuses[index];
      // A folder dropped from Finder comes without the "/" that makes its card a folder.
      const stored = status?.directory && !path.endsWith("/") ? `${path}/` : path;
      return { path: stored, kind: kindOfPath(stored), status };
    });
    const sizes = entries.map((entry) => defaultSize(entry.kind));
    const cell = { w: Math.max(...sizes.map((size) => size.w)), h: Math.max(...sizes.map((size) => size.h)) };
    const origin = at ?? placeNew(this.current, gridSize(entries.length, cell));
    const points = gridLayout(entries.length, cell, origin);
    const ids = this.add(
      entries.map((entry, index) => ({ type: "file", path: relativizePath(entry.path, dir), kind: entry.kind, ...points[index], ...sizes[index] })),
      entries.length === 1 ? "Add file" : `Add ${entries.length} files`,
    );
    // Only media the library can take, and only where reading it costs
    // nothing: a cloud-only file would be downloaded whole to be hashed, a
    // folder would be linked file by file, and a path main could not stat is
    // left alone.
    const media = entries.filter((entry) => (entry.kind === "video" || entry.kind === "image" || entry.kind === "audio") && entry.status?.exists && !entry.status.cloud && !entry.status.directory);
    if (ids.length) this.link(media.map((entry) => entry.path), dir);
    return ids;
  }

  /**
   * Runs a paste or drop that waits on main before it adds its cards, so
   * saving() reports it and flush waits for it: leaving the page meanwhile
   * would otherwise lose the cards it was about to add.
   */
  private arriving<T>(run: () => Promise<T>): Promise<T> {
    const adding = run();
    this.adds.add(adding);
    this.notify();
    const settled = () => {
      this.adds.delete(adding);
      this.notify();
    };
    adding.then(settled, settled);
    return adding;
  }

  async addLink(url: string, at?: CanvasPoint): Promise<string | null> {
    const address = url.trim();
    if (!isSafeWebUrl(address) || this.disposed) return null;
    const size = defaultSize("link");
    const point = at ?? placeNew(this.current, size);
    const site = new URL(address).hostname.replace(/^www\./, "");
    const created = { type: "link", url: address, site, ...point, ...size } as const;
    const { ids, step } = this.insert([created], "Add link");
    const id = ids[0];
    if (!this.bridge || !id) return id ?? null;

    let preview: CanvasLinkPreview;
    try {
      preview = await this.bridge.call(MAIN_CHANNELS.CANVAS_LINK_PREVIEW, { url: address });
    } catch (error) {
      console.warn("[canvas] no preview for the link", error);
      return id;
    }
    this.afterGesture(() => this.fillPreview(id, step, { ...created, id } as CanvasLink, preview));
    return id;
  }

  /** Folds a link's preview into the card and into the step that added it, so one undo takes both away. */
  private fillPreview(id: string, step: number | null, created: CanvasLink, preview: CanvasLinkPreview): void {
    if (this.disposed) return;
    const item = this.current.items.find((entry) => entry.id === id);
    const fields = linkPreviewFields(preview, (item ?? created) as CanvasLink, created);
    if (!Object.keys(fields).length) return;
    const fill = (entry: CanvasItem) => (entry.id === id ? withFields(entry, fields) : entry);
    if (step !== null) this.history = amendStep(this.history, step, (patch) => ({ ...patch, added: patch.added.map(fill), removed: patch.removed.map(fill) }));
    if (!item) return this.notify();
    this.current = withChanges(this.current, { [id]: fields });
    this.touched();
  }

  async addImage(image: Blob, at?: CanvasPoint): Promise<string> {
    const size = defaultSize("image");
    if (!this.bridge) {
      // In memory a blob: URL stands in for the file. It lives as long as
      // the session and never reaches canvas.json (nothing is written).
      const path = URL.createObjectURL(image);
      this.blobUrls.add(path);
      return this.add([{ type: "file", path, kind: "image", name: "Pasted image", ...(at ?? placeNew(this.current, size)), ...size }], "Paste image")[0];
    }
    const bridge = this.bridge;
    return this.arriving(async () => {
      if (!this.dirValue) await this.waitForDir();
      const dir = this.dirValue;
      const data = new Uint8Array(await image.arrayBuffer());
      // Each wait is a chance for the page to have gone: nothing goes into a project whose canvas is not there to show it.
      if (this.disposed) throw new Error(PASTE_CLOSED);
      const { path } = await bridge.call(MAIN_CHANNELS.CANVAS_SAVE_IMAGE, { dir, data, ext: imageExtension(image.type) });
      if (this.disposed) throw new Error(PASTE_CLOSED);
      // Relative to the folder it was saved into: right even if that folder moved meanwhile.
      const stored = relativizePath(path, dir);
      const [id] = this.add([{ type: "file", path: stored, kind: "image", ...(at ?? placeNew(this.current, size)), ...size }], "Paste image");
      if (id) this.link([path], dir);
      return id;
    });
  }

  /** One status per path, in order; none for any when main could not say. */
  private async fileStatus(paths: readonly string[]): Promise<(CanvasFileStatus | undefined)[]> {
    if (!this.bridge) return [];
    try {
      return await this.bridge.call(MAIN_CHANNELS.CANVAS_FILE_STATUS, { paths: [...paths] });
    } catch (error) {
      console.warn("[canvas] could not check the dropped files", error);
      return [];
    }
  }

  /** Queues `paths` (absolute) for the media library of `dir`, past what it already has under assets/. */
  private link(paths: readonly string[], dir: string): void {
    const imports = this.options.imports;
    if (!this.bridge || !imports || !dir || !paths.length) return;
    const sources = paths.map((path) => relativizePath(path, dir)).filter((source) => source !== "assets" && !source.startsWith("assets/"));
    if (!sources.length) return;
    void imports.enqueue(dir, sources).then(
      (outcome) => {
        if (outcome.failed.length) this.options.onImportError?.(`${outcome.failed.length === 1 ? "1 file was" : `${outcome.failed.length} files were`} not linked into the media library: ${outcome.failed[0].error.message}`);
      },
      (error) => this.options.onImportError?.(`The media library could not be updated: ${messageOf(error)}`),
    );
  }

  // ---------------------------------------------------------------------------
  // The brief

  /**
   * Writes brief.md over `base`, the version the typing started from. Not
   * the one brief() shows by the time Save is pressed: the watcher moves
   * that to whatever an agent wrote meanwhile, which would then be written
   * over unseen.
   */
  saveBrief(text: string, base: string | null = this.briefState.digest): Promise<void> {
    if (!this.bridge) {
      this.briefState = { text, digest: `memory-${++this.briefVersion}`, exists: true };
      this.notify();
      return Promise.resolve();
    }
    this.briefSaves++;
    this.notify();
    const run = this.enqueue(async () => {
      if (!this.dirValue) await this.waitForDir();
      const dir = this.dirValue;
      const result = await this.bridge!.call(MAIN_CHANNELS.CANVAS_BRIEF_WRITE, { dir, text, base: this.ownBriefDigest(base) });
      if (result.status === "ok") {
        const replaced = this.ownBriefDigest(base);
        if (replaced !== result.digest) this.briefLineage.set(replaced, result.digest);
        this.briefState = briefOf({ text, digest: result.digest });
        return;
      }
      this.briefState = briefOf(result);
      throw new CanvasBriefConflict();
    });
    return run.finally(() => {
      this.briefSaves--;
      this.notify();
    });
  }

  /** Holds the Brief card's typing while its editor is open (CanvasSession.holdBriefDraft). */
  holdBriefDraft(draft: CanvasBriefDraft): { changed(): void; release(): void } {
    this.briefDraft = draft;
    this.notify();
    return {
      changed: () => {
        if (this.briefDraft === draft) this.notify();
      },
      release: () => {
        if (this.briefDraft !== draft) return;
        this.briefDraft = null;
        this.notify();
      },
    };
  }

  /** Saves the Brief's typing, when there is any. */
  private saveDraft(): Promise<void> {
    const draft = this.briefDraft;
    return draft?.owed() ? draft.save() : Promise.resolve();
  }

  /** `base` past the page's own writes since: a save queued behind another builds on it instead of conflicting with it. */
  private ownBriefDigest(base: string | null): string | null {
    const seen = new Set<string | null>();
    while (this.briefLineage.has(base) && !seen.has(base)) {
      seen.add(base);
      base = this.briefLineage.get(base)!;
    }
    return base;
  }

  private async readBrief(): Promise<void> {
    const dir = this.dirValue;
    if (!dir || !this.bridge) return;
    try {
      const read = await this.bridge.call(MAIN_CHANNELS.CANVAS_BRIEF_READ, { dir });
      if (dir !== this.dirValue || read.digest === this.briefState.digest) return;
      this.briefState = briefOf(read);
      this.notify();
    } catch (error) {
      console.warn("[canvas] could not read brief.md", error);
    }
  }

  // ---------------------------------------------------------------------------
  // Disk

  /** Runs `task` after every earlier one, however they ended. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private waitForDir(): Promise<void> {
    if (this.dirValue) return Promise.resolve();
    return new Promise((resolve, reject) => this.dirWaiters.push({ resolve, reject }));
  }

  private async load(): Promise<void> {
    await this.waitForDir();
    const dir = this.dirValue;
    let read: CanvasFileRead;
    try {
      read = await this.bridge!.call(MAIN_CHANNELS.CANVAS_READ, { dir });
    } catch (error) {
      this.breakOn({ error: `canvas.json could not be read: ${messageOf(error)}`, digest: undefined, newer: false });
      this.restoreJournal();
      return;
    }
    const disk = this.parseDisk(read);
    if (disk) {
      // Changes made while the file was on its way merge over it, as they would over an agent's.
      this.current = this.dirty() ? merge3(emptyCanvas(), this.current, disk) : disk;
      this.synced = disk;
      this.digest = read.digest;
      this.loaded = true;
    }
    this.restoreJournal();
    this.notify();
    await this.readBrief();
  }

  /**
   * Brings back what the journal kept from a session that ended before it
   * saved, merged over the file as it is now, as one step (so ⌘Z drops it)
   * that is saved like any change. With the file unreadable it is shown and
   * kept until the user picks.
   */
  private restoreJournal(): void {
    const storage = this.options.storage;
    if (!storage || !this.dirValue) return;
    const journal = readCanvasJournal(storage, this.dirValue, this.projectId);
    if (!journal) return;
    const restored = this.broken ? journal.canvas : journal.digest === this.digest ? merge3(this.synced, journal.canvas, this.current) : merge3(journal.base, journal.canvas, this.current);
    if (this.broken && !this.loaded) this.synced = journal.base;
    if (isEmptyPatch(diffCanvas(this.current, restored))) {
      this.journal();
      return;
    }
    this.commit(this.current, restored, "Restore unsaved changes");
  }

  /** The canvas in what main read, or null (and the broken state) when it cannot be read. */
  private parseDisk(read: { text: string | null; digest: string | null }): CanvasFile | null {
    if (read.text === null) {
      this.mend();
      return emptyCanvas();
    }
    const parsed = parseCanvas(read.text);
    if (parsed.ok) {
      this.mend();
      return parsed.canvas;
    }
    this.breakOn({ error: parsed.error, digest: read.digest, newer: isNewerCanvas(read.text) });
    return null;
  }

  private breakOn(broken: Broken): void {
    this.broken = broken;
    this.status = { status: "broken", error: broken.error };
    this.notify();
  }

  /** Leaves the broken state: the file can be read again. What was changed meanwhile is saved from here. */
  private mend(): void {
    if (this.status.status !== "ready") this.status = { status: "ready" };
    if (!this.broken) return;
    this.broken = null;
    if (this.dirty()) this.scheduleSave();
  }

  private brokenMessage(): string {
    return `canvas.json has an error, so your canvas changes are not saved: ${this.broken?.error ?? ""} Reload the file, or keep your canvas to write it over the file.`;
  }

  /** Reads canvas.json again after the watcher saw it change, and merges what someone else wrote. */
  private refresh(): Promise<void> {
    this.queuedRefresh ??= this.enqueue(async () => {
      this.queuedRefresh = null;
      const dir = this.dirValue;
      if (!dir || (!this.loaded && !this.broken)) return;
      let read: CanvasFileRead;
      try {
        read = await this.bridge!.call(MAIN_CHANNELS.CANVAS_READ, { dir });
      } catch (error) {
        console.warn("[canvas] could not read canvas.json again", error);
        return;
      }
      if (dir !== this.dirValue) return;
      if (this.broken ? read.digest === this.broken.digest : read.digest === this.digest) return;
      const disk = this.parseDisk(read);
      if (!disk) return;
      await this.untilNoGesture();
      if (this.loaded) return this.absorb(disk, read.digest);
      // The file could not be read when the page opened and can now: it
      // arrives as the page's starting point, not as someone's step (undoing
      // that would empty the canvas).
      this.current = merge3(this.synced, this.current, disk);
      this.synced = disk;
      this.digest = read.digest;
      this.loaded = true;
      this.journal();
      this.notify();
    });
    return this.queuedRefresh;
  }

  private onDiskChange(paths: readonly string[]): void {
    if (this.disposed) return;
    if (paths.includes(CANVAS_FILE)) void this.refresh();
    if (paths.includes(BRIEF_FILE)) void this.enqueue(() => this.readBrief());
  }

  private scheduleSave(): void {
    if (!this.bridge || this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // A failure shows in the save state and is tried again with the next change.
      void this.save().catch(() => {});
    }, this.saveDelay);
  }

  /** Queues a drain, unless one is already waiting to start. */
  private save(): Promise<void> {
    this.queuedDrain ??= this.enqueue(async () => {
      this.queuedDrain = null;
      await this.drain();
    });
    return this.queuedDrain;
  }

  /** Writes until nothing is owed: compare-and-swap, merging and trying again on a conflict. */
  private async drain(): Promise<void> {
    let conflicts = 0;
    while (this.dirty()) {
      if (this.broken) throw new Error(this.brokenMessage());
      if (!this.dirValue) {
        await this.waitForDir();
        continue;
      }
      const dir = this.dirValue;
      const snapshot = this.current;
      const revision = this.revision;
      if (this.digest === null && isBlank(snapshot)) {
        // No file and nothing to put in one: the folder is left as it was.
        this.synced = snapshot;
        this.saved(revision);
        continue;
      }
      let text: string;
      try {
        text = serializeCanvas(snapshot, { projectDir: dir });
      } catch (error) {
        throw this.failSave(error);
      }
      this.writing = true;
      let result: MainRequestMap[typeof MAIN_CHANNELS.CANVAS_WRITE]["response"];
      try {
        result = await this.bridge!.call(MAIN_CHANNELS.CANVAS_WRITE, { dir, text, base: this.digest ?? null });
      } catch (error) {
        throw this.failSave(error);
      } finally {
        this.writing = false;
      }
      if (result.status === "ok") {
        this.synced = snapshot;
        this.digest = result.digest;
        this.saveError = null;
        this.saved(revision);
        continue;
      }
      const disk = this.parseDisk(result);
      if (!disk) throw new Error(this.brokenMessage());
      await this.untilNoGesture();
      this.absorb(disk, result.digest);
      if (++conflicts > CANVAS_SAVE_RETRIES) {
        throw this.failSave(new Error("canvas.json kept changing while it was being saved (is another app writing it?). Your changes are kept and saved with your next change."));
      }
    }
  }

  /** `revision` is on disk: clean when nothing was changed since it was taken. */
  private saved(revision: number): void {
    if (this.revision === revision) this.savedRevision = revision;
    if (!this.dirty()) this.savedAt = this.now();
    this.journal();
    this.notify();
  }

  private failSave(error: unknown): Error {
    this.saveError = messageOf(error);
    this.notify();
    return error instanceof Error ? error : new Error(this.saveError);
  }

  /** Keeps the journal in step: what is owed while something is, nothing once it is on disk. */
  private journal(): void {
    const storage = this.options.storage;
    // While the folder moves, under the folder it came from.
    const dir = this.dirValue || this.home;
    if (!storage || !this.bridge || !dir) return;
    const key = canvasJournalKey(dir);
    try {
      if (!this.dirty()) return storage.removeItem(key);
      const journal: CanvasJournal = { version: 1, projectId: this.projectId, digest: this.digest ?? null, canvas: this.current, patch: diffCanvas(this.synced, this.current) };
      storage.setItem(key, JSON.stringify(journal));
    } catch (error) {
      // The save itself is a quarter of a second away; a full storage costs only the crash insurance.
      console.warn("[canvas] could not journal unsaved changes", error);
    }
  }

  // ---------------------------------------------------------------------------
  // The page's controls

  /**
   * Saves now; resolves when everything changed before the call is on disk
   * (a paste on its way, the Brief's typing and a brief save in flight
   * included). Fails at once while canvas.json cannot be read and changes
   * are owed, so a quit or a turn is not held up.
   */
  flush(): Promise<void> {
    if (this.adds.size) return Promise.allSettled([...this.adds]).then(() => this.flush());
    const draft = this.saveDraft();
    if (!this.bridge) return draft;
    this.settleGesture();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.broken && this.dirty()) {
      const error = new Error(this.brokenMessage());
      return draft.then(() => Promise.reject(error));
    }
    const brief = this.briefSaves ? this.queue : Promise.resolve();
    return Promise.all([draft, this.dirty() ? this.save() : Promise.resolve(), brief]).then(() => {});
  }

  /** The save barrier's Retry: reads a broken file again, then saves what is owed. */
  async retry(): Promise<void> {
    if (!this.bridge) return;
    this.saveError = null;
    this.notify();
    if (this.broken) {
      await this.refresh();
      if (this.broken && this.dirty()) throw new Error(this.brokenMessage());
    }
    return this.flush();
  }

  /** Drops what was changed here and shows canvas.json as it is, as one step (⌘Z brings the changes back). */
  reloadFromDisk(): Promise<void> {
    if (!this.bridge) {
      this.status = { status: "ready" };
      this.notify();
      return Promise.resolve();
    }
    this.settleGesture();
    return this.enqueue(async () => {
      await this.waitForDir();
      const dir = this.dirValue;
      const read = await this.bridge!.call(MAIN_CHANNELS.CANVAS_READ, { dir });
      const disk = this.parseDisk(read);
      if (!disk) throw new Error(`canvas.json still has an error: ${this.broken?.error ?? ""}`);
      await this.untilNoGesture();
      if (this.loaded) this.history = recordStep(this.history, diffCanvas(this.current, disk), "Reload canvas.json").history;
      this.current = disk;
      this.synced = disk;
      this.digest = read.digest;
      this.loaded = true;
      this.savedRevision = this.revision;
      this.saveError = null;
      this.journal();
      this.notify();
    });
  }

  /**
   * Whether Keep my canvas has a canvas to write over the broken file: one
   * the page read, or changed (a restored journal counts). A page that
   * could not read the file when it opened shows only the empty canvas it
   * started as, and keeping that would wipe the file.
   */
  canKeepCanvas(): boolean {
    const broken = this.broken;
    return !!broken && !broken.newer && broken.digest !== undefined && (this.loaded || this.dirty());
  }

  /** Writes the canvas the page shows over a canvas.json that cannot be read (never over a newer format's, nor with nothing to keep). */
  overwriteDisk(): Promise<void> {
    if (!this.bridge) {
      this.status = { status: "ready" };
      this.notify();
      return Promise.resolve();
    }
    const broken = this.broken;
    if (!broken) return this.flush();
    if (broken.newer) return Promise.reject(new Error(`${broken.error} It is never written over.`));
    if (broken.digest === undefined) return Promise.reject(new Error(`${broken.error} Reload the file first.`));
    this.settleGesture();
    if (!this.canKeepCanvas()) return Promise.reject(new Error(`${broken.error} The Canvas never read this file, so it has no canvas of yours to keep over it. Fix the file, then reload it.`));
    return this.enqueue(async () => {
      // Fixed meanwhile (the watcher merged it): nothing to write over.
      if (!this.broken || this.broken.digest !== broken.digest) return this.drain();
      this.broken = null;
      this.status = { status: "ready" };
      this.digest = broken.digest;
      this.loaded = true;
      // The page's canvas is owed to disk even with nothing changed since the error.
      this.revision++;
      this.saveError = null;
      this.notify();
      await this.drain();
    });
  }

  /**
   * Follows the project folder: "" while it moves, the new one after. While
   * it moves nothing watches it (main lets go of it) and saves and reads
   * wait; the journal and the save participant stay with the old folder
   * until the new one is known, so a quit meanwhile still waits for them.
   */
  setDir(next: string): void {
    if (next === this.dirValue || this.disposed) return;
    this.dirValue = next;
    if (this.bridge) {
      this.stopWatch?.();
      this.stopWatch = undefined;
      if (next) {
        this.settleIn();
        for (const waiter of this.dirWaiters.splice(0)) waiter.resolve();
        // The files moved with the folder; read them where they are now, in case anything changed on the way.
        if (this.loaded) {
          void this.refresh();
          void this.enqueue(() => this.readBrief());
        }
      }
    }
    this.notify();
  }

  /** Watches the folder the canvas is in, and moves the journal and the save participant there. */
  private settleIn(): void {
    const dir = this.dirValue;
    this.stopWatch = this.options.watch?.(dir, (paths) => this.onDiskChange(paths));
    if (dir === this.home) return this.journal();
    this.unregister?.();
    this.unregister = this.options.registerParticipant?.(dir, this.participant);
    const from = this.home;
    this.home = dir;
    // On the way in, the journal there is the last session's, for load to restore.
    if (!from) return;
    try {
      this.options.storage?.removeItem(canvasJournalKey(from));
    } catch {
      // Left over, it is ignored: a journal is only read for the folder it names.
    }
    this.journal();
  }

  /**
   * Stops watching. What is still owed is written on the way out (the page
   * flushes first, so normally nothing is), and the save barrier waits for
   * it; what cannot be written stays in the journal for the next open.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gesture = null;
    this.gestureEnded();
    this.waitingExternal = null;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopWatch?.();
    this.stopWatch = undefined;
    this.stopImports?.();
    for (const waiter of this.dirWaiters.splice(0)) waiter.reject(new Error("The canvas closed while its project folder was moving; unsaved changes are kept for the next time it opens."));
    for (const url of this.blobUrls) URL.revokeObjectURL(url);
    this.blobUrls.clear();
    const unregister = this.unregister;
    this.unregister = undefined;
    if (this.bridge && this.dirty() && !this.broken && this.dirValue) void this.save().catch(() => {}).finally(() => unregister?.());
    else unregister?.();
  }

  private notify(): void {
    if (!this.disposed) this.options.notify?.();
  }
}

// ---------------------------------------------------------------------------
// The Brief card's typing

/** What the Brief card is told about its typing while it is open and as it closes. */
export type BriefDraftEvents = {
  /** brief.md moved on under the typing: `text`, the user's, was not saved. `open` is whether it is still in the editor. */
  onConflict(text: string, open: boolean): void;
  /** Saving `text` failed some other way; while `open`, it is tried again with the next save. */
  onError(error: unknown, text: string, open: boolean): void;
};

/** The Brief card's editor, as it hands its typing to the session (openBriefDraft). */
export type BriefDraft = {
  /** Save and ⌘Enter: writes the typing; true once it is on disk (or there was nothing to write). */
  save(): Promise<boolean>;
  /** Blur: writes the typing when there is some, unless brief.md already moved on under it. */
  commit(): Promise<void>;
  /** Called on every input, so the session knows when there is typing to save. */
  input(): void;
  /** Cancel and Escape: the typing is dropped. */
  cancel(): void;
  /** The editor went any other way (a press on the canvas, another note, the page leaving): the typing is written. */
  close(): void;
};

/**
 * The Brief card's typing from the moment its editor opens, kept the way a
 * note's is: Save writes it, and so do blur and the editor closing any way
 * but Cancel; the session holds it meanwhile, so leaving the page waits for
 * it. Every write is over the version the typing started from, so a
 * brief.md an agent wrote meanwhile makes it a conflict, never an
 * overwrite: the text stays in the editor and the card says so. `read`
 * gives the editor's text.
 */
export function openBriefDraft(session: Pick<CanvasSession, "brief" | "saveBrief" | "holdBriefDraft">, read: () => string, events: BriefDraftEvents): BriefDraft {
  const shown = session.brief();
  const base = shown.digest;
  /** The text on disk from this typing: at first, what it started from. */
  let saved = shown.text ?? "";
  let conflict = false;
  let closed = false;
  // Writes go one at a time, so a blur just before Save does not write twice.
  let chain: Promise<boolean> = Promise.resolve(true);

  // Once brief.md moved on, writing again could only conflict again: the
  // card has said so, and only an explicit Save tries.
  const owed = () => !closed && !conflict && read() !== saved;
  const hold = session.holdBriefDraft?.({ owed, save: () => commit() });
  let wasOwed = false;
  const changed = () => {
    if (owed() === wasOwed) return;
    wasOwed = !wasOwed;
    hold?.changed();
  };

  const writeNow = async (): Promise<boolean> => {
    const text = read();
    if (text === saved) return true;
    try {
      await session.saveBrief(text, base);
      saved = text;
      conflict = false;
      return true;
    } catch (error) {
      if (error instanceof CanvasBriefConflict) {
        conflict = true;
        events.onConflict(text, !closed);
      } else events.onError(error, text, !closed);
      return false;
    } finally {
      changed();
    }
  };
  const write = (step: () => Promise<boolean> = writeNow): Promise<boolean> => (chain = chain.then(step, step));

  const commit = (): Promise<void> => (owed() ? write().then(() => {}) : Promise.resolve());

  return {
    save: () => (closed ? Promise.resolve(false) : write()),
    commit,
    input: changed,
    cancel: () => {
      closed = true;
      hold?.release();
    },
    close: () => {
      if (closed) return;
      closed = true;
      hold?.release();
      void write(async () => {
        if (read() === saved) return true;
        // Gone with the editor unless the card hands it back.
        if (conflict) {
          events.onConflict(read(), false);
          return false;
        }
        return writeNow();
      });
    },
  };
}
