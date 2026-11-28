/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Canvas does to the editor it covers (canvas-overlay.tsx): the
// engine hears none of its keys or pastes, and nothing plays on under it,
// where the user can no longer see or stop it. The rest of the editor (its
// world, its undo history, the playhead) is left exactly as it was. And
// media dropped on the Canvas is linked into the editor's own library.

import { Playback, stopPlayback } from "@diffusionstudio/runtime";

import { Keys } from "@/engine/traits";
import { suspendEngineInput } from "@/engine/input/suspend";

import type { World } from "koota";
import type { LiveCanvasLibrary } from "@/project-canvas/canvas-import";

/** Stops whatever plays in `world`: the scenes, and media placed on the stage on its own, each with a playhead of its own. */
export function stopAllPlayback(world: World): void {
  for (const entity of world.query(Playback)) {
    if (entity.get(Playback)?.playing) stopPlayback(world, entity);
  }
}

/**
 * Pauses every video and audio element under `root` but those in `except`:
 * the editor's previews (a Footage passage, the inspector's asset preview)
 * play outside the world's Playback, and an element plays on inert and hidden.
 */
export function pauseMedia(root: ParentNode, except?: Node | null): void {
  for (const media of root.querySelectorAll<HTMLMediaElement>("video, audio")) {
    if (!except?.contains(media)) media.pause();
  }
}

/**
 * Covers the editor drawing `world`, its elements under `root` past the
 * Canvas's own (`canvas`): its engine's keys and pastes are suspended (what
 * it holds down forgotten), and its playback and media stopped where they
 * are. The returned function gives the engine its keys back; what played
 * stays stopped, for Space to start again.
 */
export function coverEditor(world: World, root?: ParentNode | null, canvas?: Node | null): () => void {
  const release = suspendEngineInput(world.get(Keys));
  stopAllPlayback(world);
  if (root) pauseMedia(root, canvas);
  return release;
}

/** The editor under the Canvas, as the Canvas links media into its library. */
export type CoveredEditor = {
  /** The folder the editor shows; "" while it moves. */
  dir(): string;
  /** Its library, once it attached one. */
  library(): (LiveCanvasLibrary & { load(): Promise<void> }) | null | undefined;
  /** Settles once the editor loaded `dir`, or failed to. */
  loaded(dir: string): Promise<unknown>;
};

/**
 * The editor's library, for a Canvas batch for `dir` to link into
 * (project-canvas/canvas-import.ts createEditorCanvasImports). Only after
 * the editor's own load: a link while a library reads assets.yml makes it
 * throw what it read away, and the editor would mount on an empty library.
 * Then read again from assets.yml, as a batch's own library would be, in
 * case that load failed before it reached the library.
 */
export async function coveredLibrary(editor: CoveredEditor, dir: string): Promise<LiveCanvasLibrary> {
  await editor.loaded(dir).catch(() => {});
  const library = editor.library();
  if (!library || editor.dir() !== dir) throw new Error("The editor no longer shows this project.");
  await library.load();
  return library;
}
