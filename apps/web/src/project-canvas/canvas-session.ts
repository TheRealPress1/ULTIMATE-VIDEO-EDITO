/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The CanvasSession the Canvas page runs on (see ./types).
//
// IN MEMORY FOR NOW. The editing model is real: a Solid store that cards
// read fine-grained, ids, gestures, and a patch history whose undo rebases
// (rebasePatchInverse) so it never clobbers newer work. Persistence is not
// here yet: a later slice replaces the marked parts with the load through
// CANVAS_READ, debounced compare-and-swap saves with merge3 on conflict, the
// watcher's external changes, the unsaved-state journal, the save
// participant, the media library import, the image save and link previews.
// Until then the page runs in a browser lab with no main process: nothing
// is read or written, and receiveExternal stands in for the watcher.

import { createMemo, createSignal, getOwner, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import {
  CANVAS_VERSION,
  applyPatch,
  defaultSize,
  describeCanvasPatch,
  diffCanvas,
  gridLayout,
  gridSize,
  isEmptyPatch,
  isSafeWebUrl,
  kindOfPath,
  merge3,
  newItemId,
  patchTouchedIds,
  placeNew,
  rebasePatchInverse,
  relativizePath,
} from "@diffusionstudio/dapi";

import type { CanvasFile, CanvasItem, CanvasPatch, CanvasPoint } from "@diffusionstudio/dapi";
import type { CanvasAgentStep, CanvasBrief, CanvasChanges, CanvasGesture, CanvasLoadState, CanvasSession, NewCanvasItem } from "./types";

/** Steps kept for undo. */
export const CANVAS_HISTORY_MAX = 200;

export type CanvasSessionOptions = {
  projectId: string;
  /** The project folder, followed as it changes (see CanvasSession.dir). */
  dir: () => string;
  /** What the canvas starts as; the lab seeds it here. Until the persistence slice, the file is never read. */
  initial?: CanvasFile;
};

/** What the session's own plumbing calls, apart from the page's contract. */
export type CanvasSessionInternals = {
  /**
   * A new version of canvas.json from outside the page (an agent, a hand
   * edit): merged into what the page shows with merge3, and what it changed
   * becomes ONE undoable step, "Agent: …" unless `label` says otherwise,
   * reported by lastAgentStep. Waits for an open gesture to end. The
   * persistence slice calls this from the watcher; in the lab, call it to
   * play an agent.
   */
  receiveExternal(disk: CanvasFile, label?: string): void;
};

type Step = { patch: CanvasPatch; label: string };

// Uniform in [0, 1) from the platform's cryptographic randomness (the same
// source as crypto.randomUUID), for newItemId.
const random = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

const EMPTY: CanvasFile = { version: CANVAS_VERSION, items: [] };

/**
 * A plain copy of JSON data. Callers hand in values read from the store
 * (a duplicated card, a field copied from another), which are proxies that
 * structuredClone refuses; JSON reads through them.
 */
const plain = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/** `canvas` with `changes` applied: undefined removes a field, id and type stay. */
function withChanges(canvas: CanvasFile, changes: CanvasChanges): CanvasFile {
  if (!Object.keys(changes).length) return canvas;
  const items = canvas.items.map((item) => {
    const fields = Object.hasOwn(changes, item.id) ? changes[item.id] : undefined;
    if (!fields) return item;
    const next: Record<string, unknown> = { ...item };
    for (const [key, value] of Object.entries(fields)) {
      if (key === "id" || key === "type" || key === "__proto__") continue;
      if (value === undefined) delete next[key];
      else next[key] = plain(value);
    }
    return next as CanvasItem;
  });
  return { ...canvas, items };
}

export function createCanvasSession(options: CanvasSessionOptions): CanvasSession & CanvasSessionInternals {
  // `current` is the committed canvas, plain data that is never changed in
  // place; the store mirrors it (or an open gesture's live state) through
  // copies, because reconcile morphs the store's objects in place.
  let current: CanvasFile = plain(options.initial ?? EMPTY);
  // PERSISTENCE SLICE: the version last read from or written to disk, the
  // base of every merge3. In memory it is what the session started from.
  let synced: CanvasFile = current;

  const [store, setStore] = createStore<CanvasFile>(structuredClone(current));
  const show = (canvas: CanvasFile) => setStore(reconcile(structuredClone(canvas), { key: "id" }));
  const index = createMemo(() => new Map(store.items.map((item) => [item.id, item])));

  const [undoSteps, setUndoSteps] = createSignal<readonly Step[]>([]);
  const [redoSteps, setRedoSteps] = createSignal<readonly Step[]>([]);
  const [lastAgentStep, setLastAgentStep] = createSignal<CanvasAgentStep | null>(null);
  const [state, setState] = createSignal<CanvasLoadState>({ status: "ready" });
  const [brief, setBrief] = createSignal<CanvasBrief>({ text: null, digest: null, exists: false });
  const blobUrls = new Set<string>();
  let briefVersion = 0;
  let disposed = false;

  type OpenGesture = { start: CanvasFile; live: CanvasFile; label: string };
  let gesture: OpenGesture | null = null;
  let waiting: { disk: CanvasFile; label?: string } | null = null;

  const pushUndo = (step: Step) => setUndoSteps((steps) => [...steps, step].slice(-CANVAS_HISTORY_MAX));

  /** Makes `next` the canvas as one step; nothing when it changes nothing. */
  const commit = (from: CanvasFile, next: CanvasFile, label: string) => {
    const patch = diffCanvas(from, next);
    current = next;
    show(next);
    if (isEmptyPatch(patch)) return;
    pushUndo({ patch, label });
    setRedoSteps([]);
    // PERSISTENCE SLICE: schedule the debounced save of `current` here.
  };

  const receive = (disk: CanvasFile, label?: string) => {
    const merged = merge3(synced, current, disk);
    synced = disk;
    const patch = diffCanvas(current, merged);
    if (isEmptyPatch(patch)) return;
    const text = label ?? `Agent: ${describeCanvasPatch(patch, merged)}`;
    current = merged;
    show(merged);
    pushUndo({ patch, label: text });
    setRedoSteps([]);
    setLastAgentStep({ ids: patchTouchedIds(patch), label: text, at: Date.now() });
  };

  /** Merges an outside change that arrived during a gesture, now that it is over. */
  const afterGesture = () => {
    const pending = waiting;
    waiting = null;
    if (pending) receive(pending.disk, pending.label);
  };

  /** Ends an open gesture as its step: before any other change, so a change never lands inside one. */
  const settleGesture = () => {
    const open = gesture;
    if (!open) return;
    gesture = null;
    commit(open.start, open.live, open.label);
    afterGesture();
  };

  const change = (next: (canvas: CanvasFile) => CanvasFile, label: string) => {
    if (disposed) return;
    settleGesture();
    commit(current, next(current), label);
  };

  /** Moves the latest step from one stack to the other, rebased on the canvas as it is now; skips steps with nothing left to do. */
  const travel = (from: () => readonly Step[], setFrom: (steps: readonly Step[]) => void, push: (step: Step) => void) => {
    if (disposed) return;
    settleGesture();
    const steps = [...from()];
    while (steps.length) {
      const step = steps.pop()!;
      const patch = rebasePatchInverse(step.patch, current);
      if (isEmptyPatch(patch)) continue;
      setFrom(steps);
      current = applyPatch(current, patch);
      show(current);
      push({ patch, label: step.label });
      return;
    }
    setFrom(steps);
  };

  const add = (items: readonly NewCanvasItem[], label: string): string[] => {
    const taken = new Set(current.items.map((item) => item.id));
    const made = items.map((item) => {
      const id = item.id && !taken.has(item.id) ? item.id : newItemId(random, item.type, taken);
      taken.add(id);
      return { ...plain(item), id } as CanvasItem;
    });
    change((canvas) => ({ ...canvas, items: [...canvas.items, ...made] }), label);
    return made.map((item) => item.id);
  };

  const session: CanvasSession & CanvasSessionInternals = {
    dir: options.dir,
    projectId: options.projectId,
    state,
    canvas: () => store,
    item: (id) => index().get(id),

    add,
    update: (id, fields, label) => change((canvas) => withChanges(canvas, { [id]: fields }), label),
    updateMany: (changes, label) => change((canvas) => withChanges(canvas, changes), label),
    remove: (ids, label) => {
      const gone = new Set(ids);
      change((canvas) => ({ ...canvas, items: canvas.items.filter((item) => !gone.has(item.id)) }), label);
    },
    bringToFront: (ids, label) => {
      const front = new Set(ids);
      change((canvas) => ({ ...canvas, items: [...canvas.items.filter((item) => !front.has(item.id)), ...canvas.items.filter((item) => front.has(item.id))] }), label);
    },

    beginGesture(label): CanvasGesture {
      settleGesture();
      const open: OpenGesture = { start: current, live: current, label };
      gesture = disposed ? null : open;
      const active = () => gesture === open;
      return {
        update(fn) {
          if (!active()) return;
          open.live = withChanges(open.start, fn(open.start));
          show(open.live);
        },
        commit() {
          if (active()) settleGesture();
        },
        cancel() {
          if (!active()) return;
          gesture = null;
          show(current);
          afterGesture();
        },
      };
    },

    undo: () => travel(undoSteps, setUndoSteps, (step) => setRedoSteps((steps) => [...steps, step])),
    redo: () => travel(redoSteps, setRedoSteps, pushUndo),
    canUndo: () => undoSteps().length > 0,
    canRedo: () => redoSteps().length > 0,
    undoLabel: () => undoSteps().at(-1)?.label ?? null,
    redoLabel: () => redoSteps().at(-1)?.label ?? null,

    lastAgentStep,
    // PERSISTENCE SLICE: true while a save is pending or running.
    saving: () => false,
    // PERSISTENCE SLICE: the canvas import queue's count while it links media into assets.yml.
    importing: () => null,

    async addFiles(paths: readonly string[], at?: CanvasPoint) {
      if (!paths.length) return [];
      const dir = options.dir();
      const kinds = paths.map((path) => kindOfPath(path));
      const sizes = kinds.map((kind) => defaultSize(kind));
      const cell = { w: Math.max(...sizes.map((size) => size.w)), h: Math.max(...sizes.map((size) => size.h)) };
      const origin = at ?? placeNew(current, gridSize(paths.length, cell));
      const points = gridLayout(paths.length, cell, origin);
      // PERSISTENCE SLICE: check CANVAS_FILE_STATUS (cloud-only, folders) and
      // queue the media for the library import.
      return add(
        paths.map((path, index) => ({ type: "file", path: relativizePath(path, dir), kind: kinds[index], ...points[index], ...sizes[index] })),
        paths.length === 1 ? "Add file" : `Add ${paths.length} files`,
      );
    },

    async addLink(url: string, at?: CanvasPoint) {
      const address = url.trim();
      if (!isSafeWebUrl(address)) return null;
      const size = defaultSize("link");
      const point = at ?? placeNew(current, size);
      // PERSISTENCE SLICE: fetch CANVAS_LINK_PREVIEW and fill in title,
      // description, image and site as one more change to this card.
      const site = new URL(address).hostname.replace(/^www\./, "");
      return add([{ type: "link", url: address, site, ...point, ...size }], "Add link")[0];
    },

    async addImage(image: Blob, at?: CanvasPoint) {
      const size = defaultSize("image");
      const point = at ?? placeNew(current, size);
      // A blob: URL stands in for the file until the persistence slice saves
      // the bytes with CANVAS_SAVE_IMAGE and stores the path it returns. It
      // lives only as long as this session and must never reach canvas.json.
      const path = URL.createObjectURL(image);
      blobUrls.add(path);
      return add([{ type: "file", path, kind: "image", name: "Pasted image", ...point, ...size }], "Paste image")[0];
    },

    brief,
    async saveBrief(text: string) {
      // PERSISTENCE SLICE: CANVAS_BRIEF_WRITE with the current digest as base.
      setBrief({ text, digest: `memory-${++briefVersion}`, exists: true });
    },

    // PERSISTENCE SLICE: re-read with CANVAS_READ / write with base = disk digest.
    async reloadFromDisk() {
      setState({ status: "ready" });
    },
    async overwriteDisk() {
      setState({ status: "ready" });
    },
    async flush() {},

    dispose() {
      if (disposed) return;
      disposed = true;
      gesture = null;
      waiting = null;
      for (const url of blobUrls) URL.revokeObjectURL(url);
      blobUrls.clear();
    },

    receiveExternal(disk: CanvasFile, label?: string) {
      if (disposed) return;
      if (gesture) waiting = { disk: plain(disk), label };
      else receive(plain(disk), label);
    },
  };

  if (getOwner()) onCleanup(() => session.dispose());
  return session;
}
