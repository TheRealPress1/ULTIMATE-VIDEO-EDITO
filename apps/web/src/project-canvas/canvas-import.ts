/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Media dropped on the Canvas is linked into the project's media library
// (assets.yml, folder "Canvas"), in place, so the editor, collect, relink
// and the agent's probe and transcribe tools all know it.
//
// A library reads the whole manifest when it loads and writes it whole, and
// those writes are the app's own (main keeps them from the watcher), so two
// libraries at once would each write what they saw and the later one would
// drop the other's clips. So there is ONE queue per project folder for the
// whole app: each batch gets a throwaway library of its own (as
// projects/import-media.ts does) only after the batch before it wrote its
// manifest. And the queue is one of the project's save participants while it
// runs, so leaving the page, opening the editor, quitting or sending a turn
// waits for the manifest the editor and the agent are about to read.
//
// The Canvas over the editor cannot have a library of its own: the editor's
// is there all along and would drop its clips at its next write. Its queue
// (createEditorCanvasImports) links into the editor's library instead.

import { AssetLibrary } from "@diffusionstudio/assets";

import { registerProjectSaveParticipant } from "@/projects/edits";
import { createProjectFS } from "@/projects/fs";

import type { ImportResult, Manifest } from "@diffusionstudio/assets";
import type { ProjectSaveParticipant } from "@/projects/edits";
import type { CanvasImportOutcome, CanvasImports } from "./canvas-session-data";

/** The library folder the Canvas links media into. */
export const CANVAS_LIBRARY_FOLDER = "Canvas";

/** The part of an AssetLibrary a batch uses. */
export type CanvasLibrary = {
  load(): Promise<void>;
  import(sources: readonly string[], options: { folder: string }): Promise<ImportResult>;
  flush(): Promise<void>;
  manifest(): Manifest;
  dispose(): Promise<void>;
};

/** The part of the editor's library a batch uses: it is loaded already, and writes its own manifest. */
export type LiveCanvasLibrary = Pick<CanvasLibrary, "import" | "flush">;

/**
 * Where a batch links: a fresh library over the manifest, the batch's own to
 * load, write and let go of; or the editor's, live, which is the editor's.
 */
export type CanvasImportTarget = { library: CanvasLibrary; writeManifest(manifest: Manifest): Promise<void> } | { live: LiveCanvasLibrary };

export type CanvasImportDeps = {
  /** Where a batch for `dir` links, asked as it starts. */
  open(dir: string): CanvasImportTarget | Promise<CanvasImportTarget>;
  registerParticipant(dir: string, participant: ProjectSaveParticipant): () => void;
};

type Queue = {
  /** Settles when the last batch queued has; never rejects. */
  tail: Promise<void>;
  /** Files in batches not done yet. */
  files: number;
  batches: number;
  unregister: () => void;
};

/** An import queue per project folder over `deps`; the app uses the one below, `canvasImports`. */
export function createCanvasImports(deps: CanvasImportDeps): CanvasImports {
  const queues = new Map<string, Queue>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  /** A batch: into the editor's library as it is, or into a fresh one from load to its manifest on disk. */
  async function run(dir: string, sources: readonly string[]): Promise<CanvasImportOutcome> {
    const target = await deps.open(dir);
    if ("live" in target) return link(target.live, sources);
    const { library, writeManifest } = target;
    try {
      await library.load();
      const outcome = await link(library, sources);
      await writeManifest(library.manifest());
      return outcome;
    } finally {
      await library.dispose();
    }
  }

  /** One file at a time (a probe and a hash each), then the manifest written. */
  async function link(library: LiveCanvasLibrary, sources: readonly string[]): Promise<CanvasImportOutcome> {
    const result: ImportResult = { assets: [], failed: [] };
    for (const source of sources) {
      const imported = await library.import([source], { folder: CANVAS_LIBRARY_FOLDER });
      result.assets.push(...imported.assets);
      result.failed.push(...imported.failed);
    }
    // The library's background flush only logs a failed write; this one
    // must reach the caller before anyone is told the clips are linked.
    await library.flush();
    return { linked: new Set(result.assets.map((asset) => asset.id)).size, failed: result.failed };
  }

  return {
    enqueue(dir, sources) {
      const unique = [...new Set(sources)];
      if (!dir || !unique.length) return Promise.resolve({ linked: 0, failed: [] });
      let queue = queues.get(dir);
      if (!queue) {
        const created: Queue = { tail: Promise.resolve(), files: 0, batches: 0, unregister: () => {} };
        created.unregister = deps.registerParticipant(dir, {
          state: () => ({ status: "saving" }),
          // Waits for what was queued before the call, however it ended:
          // a failed batch is reported to whoever queued it, not to a quit.
          flush: () => created.tail,
          retry: () => created.tail,
        });
        queues.set(dir, created);
        queue = created;
      }
      const owner = queue;
      owner.files += unique.length;
      owner.batches++;
      changed();
      const batch = owner.tail.then(() => run(dir, unique));
      owner.tail = batch.then(
        () => {},
        () => {},
      );
      return batch.finally(() => {
        owner.files -= unique.length;
        if (!--owner.batches) {
          queues.delete(dir);
          owner.unregister();
        }
        changed();
      });
    },
    pending: (dir) => queues.get(dir)?.files ?? 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The app's import queue: every Canvas page and tool that links media from the Canvas goes through this one. */
export const canvasImports: CanvasImports = createCanvasImports({
  open(dir) {
    const fs = createProjectFS(dir);
    return { library: new AssetLibrary(fs), writeManifest: (manifest) => fs.writeManifest(manifest) };
  },
  registerParticipant: registerProjectSaveParticipant,
});

/**
 * The queue of the Canvas over the editor (components/project-canvas/canvas-overlay.tsx).
 * The editor's library is loaded the whole time and writes the manifest
 * whole from what it holds, and main keeps a throwaway's writes from the
 * watcher, so the editor would never see a throwaway's clips and would drop
 * them at its next write. Every batch links into `library(dir)`, the
 * editor's own, which rejects when the editor no longer shows `dir`. Still
 * one batch at a time, and a save participant while it runs: leaving the
 * editor waits for what the Canvas is linking.
 */
export function createEditorCanvasImports(
  library: (dir: string) => Promise<LiveCanvasLibrary>,
  registerParticipant: CanvasImportDeps["registerParticipant"] = registerProjectSaveParticipant,
): CanvasImports {
  return createCanvasImports({ open: async (dir) => ({ live: await library(dir) }), registerParticipant });
}
