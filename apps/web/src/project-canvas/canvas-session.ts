/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The CanvasSession the Canvas page runs on (see ./types): the canvas, its
// history and its saving (CanvasCore in ./canvas-session-data, plain and
// tested on its own) behind Solid accessors, wired to the app: main, the
// project watcher, the save barrier, the media import queue, localStorage
// for the journal. The canvas is mirrored into a store that cards read
// fine-grained, so a card re-renders only when its own item changed; the
// rest are memos over the core, refreshed whenever it says something did.

import { batch, createComputed, createMemo, createSignal, getOwner, on, onCleanup, untrack } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { toast } from "somoto";
import { CANVAS_VERSION } from "@diffusionstudio/dapi";

import { mainBridge } from "@/lib/ipc";
import { registerProjectSaveParticipant } from "@/projects/edits";
import { isDesktop, watchProject } from "@/projects/host";

import { canvasImports } from "./canvas-import";
import { CanvasCore, plain } from "./canvas-session-data";

import type { CanvasFile } from "@diffusionstudio/dapi";
import type { CanvasBridge, CanvasImports, CanvasStorage } from "./canvas-session-data";
import type { CanvasLoadState, CanvasSession } from "./types";

export { CANVAS_HISTORY_MAX } from "./canvas-history";

export type CanvasSessionOptions = {
  projectId: string;
  /** The project folder, followed as it changes (see CanvasSession.dir). */
  dir: () => string;
  /**
   * With it, the session runs in memory, starting from it: canvas.json is
   * never read or written (the browser lab, tests). Without it the canvas is
   * the project's file.
   */
  initial?: CanvasFile;
  /** Main; the app's when it runs in the desktop app, none (in memory) otherwise. */
  bridge?: CanvasBridge | null;
  /** Where unsaved changes are journaled; localStorage by default. */
  storage?: CanvasStorage | null;
  /** The media library import queue; the app's (./canvas-import) by default. */
  imports?: CanvasImports | null;
  /** How long the canvas rests after a change before it is written (ms). */
  saveDelay?: number;
};

/** What the session's own plumbing calls, apart from the page's contract. */
export type CanvasSessionInternals = {
  /**
   * A version of the canvas from outside the page, merged in with merge3 as
   * ONE undoable step, "Agent: …" unless `label` says otherwise, reported by
   * lastAgentStep. Waits for an open gesture to end. The watcher does this
   * for canvas.json on its own; in the lab, call it to play an agent.
   */
  receiveExternal(disk: CanvasFile, label?: string): void;
};

// Uniform in [0, 1) from the platform's cryptographic randomness (the same
// source as crypto.randomUUID), for newItemId.
const random = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

const sameLoadState = (a: CanvasLoadState, b: CanvasLoadState) => a.status === b.status && (a.status !== "broken" || (b.status === "broken" && a.error === b.error));

function defaultStorage(): CanvasStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function createCanvasSession(options: CanvasSessionOptions): CanvasSession & CanvasSessionInternals {
  const bridge = options.bridge !== undefined ? options.bridge : typeof window !== "undefined" && isDesktop() ? mainBridge : null;

  const [version, setVersion] = createSignal(0);
  const [store, setStore] = createStore<CanvasFile>(structuredClone(plain(options.initial ?? { version: CANVAS_VERSION, items: [] })));
  let shown: CanvasFile | undefined;
  let core: CanvasCore | undefined;

  // The store mirrors the core's canvas through copies: reconcile morphs the
  // store's objects in place, and the core's are never changed.
  const reflect = () => {
    if (!core) return;
    const next = core.view();
    batch(() => {
      if (next !== shown) {
        shown = next;
        setStore(reconcile(structuredClone(next), { key: "id" }));
      }
      setVersion((count) => count + 1);
    });
  };

  core = new CanvasCore({
    projectId: options.projectId,
    dir: untrack(options.dir),
    bridge,
    initial: options.initial,
    storage: options.storage !== undefined ? options.storage : defaultStorage(),
    watch: (dir, onChange) => watchProject(dir, onChange),
    // The barrier reads the state reactively (projectSaveState), so it tracks the core's changes too.
    registerParticipant: (dir, participant) =>
      registerProjectSaveParticipant(dir, {
        state: () => (version(), participant.state()),
        flush: participant.flush,
        retry: participant.retry,
      }),
    imports: options.imports !== undefined ? options.imports : canvasImports,
    onImportError: (message) => toast.error("Some media was not linked", { description: message }),
    random,
    saveDelay: options.saveDelay,
    notify: reflect,
  });
  const live = core;
  shown = live.view();

  const index = createMemo(() => new Map(store.items.map((item) => [item.id, item])));
  const tracked = <T>(read: () => T, equals?: (a: T, b: T) => boolean) => createMemo(() => (version(), read()), undefined, equals ? { equals } : undefined);
  const state = tracked(() => live.state(), sameLoadState);
  const saving = tracked(() => live.saving());
  const writing = tracked(() => live.writesPending());
  const saveError = tracked(() => live.saveErrorMessage());
  const importing = tracked(() => live.importing(), (a, b) => a?.count === b?.count);
  const brief = tracked(() => live.brief());
  const lastAgentStep = tracked(() => live.lastAgentStep());
  const canUndo = tracked(() => live.canUndo());
  const canRedo = tracked(() => live.canRedo());
  const undoLabel = tracked(() => live.undoLabel());
  const redoLabel = tracked(() => live.redoLabel());
  const canKeepCanvas = tracked(() => live.canKeepCanvas());

  // Saves wait for the canvas to rest; leaving the window should not.
  const onBlur = () => void live.flush().catch(() => {});
  const listening = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (listening) window.addEventListener("blur", onBlur);

  let disposed = false;
  const session: CanvasSession & CanvasSessionInternals = {
    dir: options.dir,
    projectId: options.projectId,
    state,
    canvas: () => store,
    item: (id) => index().get(id),

    add: (items, label) => live.add(items, label),
    update: (id, fields, label) => live.update(id, fields, label),
    updateMany: (changes, label) => live.updateMany(changes, label),
    remove: (ids, label) => live.remove(ids, label),
    bringToFront: (ids, label) => live.bringToFront(ids, label),
    beginGesture: (label) => live.beginGesture(label),

    undo: () => live.undo(),
    redo: () => live.redo(),
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,

    lastAgentStep,
    saving,
    writing,
    saveError,
    importing,

    addFiles: (paths, at) => live.addFiles(paths, at),
    addLink: (url, at) => live.addLink(url, at),
    addImage: (image, at) => live.addImage(image, at),

    brief,
    saveBrief: (text, base) => live.saveBrief(text, base),
    holdBriefDraft: (draft) => live.holdBriefDraft(draft),

    reloadFromDisk: () => live.reloadFromDisk(),
    overwriteDisk: () => live.overwriteDisk(),
    canKeepCanvas,
    flush: () => live.flush(),

    dispose() {
      if (disposed) return;
      disposed = true;
      if (listening) window.removeEventListener("blur", onBlur);
      live.dispose();
    },

    receiveExternal: (disk, label) => live.receiveExternal(disk, label),
  };

  if (getOwner()) {
    // A draft saved elsewhere: "" while its folder moves (the core lets go
    // of it and holds its saves), then the new folder.
    createComputed(on(options.dir, (dir) => live.setDir(dir), { defer: true }));
    onCleanup(() => session.dispose());
  }
  return session;
}
