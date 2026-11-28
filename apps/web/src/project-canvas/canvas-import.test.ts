/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas's media import queue: one batch at a time per project, each
// over a fresh library, so overlapping drops keep every clip; a save
// participant while it runs; counts for "Linking 3 clips…". Over the
// editor, every batch goes into the editor's library and no other.

import { describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ libraries: 0, fs: 0 }));
vi.mock("@diffusionstudio/assets", () => ({
  AssetLibrary: class {
    constructor() {
      made.libraries++;
    }
  },
}));
vi.mock("@/projects/fs", () => ({ createProjectFS: () => (made.fs++, {}) }));
vi.mock("@/projects/edits", () => ({ registerProjectSaveParticipant: () => () => {} }));

const { CANVAS_LIBRARY_FOLDER, createCanvasImports, createEditorCanvasImports } = await import("./canvas-import");

import type { Asset, Manifest } from "@diffusionstudio/assets";
import type { ProjectSaveParticipant } from "@/projects/edits";
import type { CanvasLibrary, LiveCanvasLibrary } from "./canvas-import";

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

/** A project's assets.yml on a fake disk, and libraries over it that take a moment to load and to link, as real ones do. */
function project() {
  const disk = new Map<string, Manifest>();
  const opened: string[] = [];
  const folders: string[] = [];
  const participants = new Map<string, ProjectSaveParticipant[]>();
  let failNext: string | null = null;

  const open = (dir: string) => {
    opened.push(dir);
    let manifest: Manifest = { version: 1, folders: [], assets: [] };
    const library: CanvasLibrary = {
      async load() {
        await tick();
        manifest = structuredClone(disk.get(dir) ?? manifest);
      },
      async import(sources, options) {
        await tick();
        folders.push(options.folder);
        const source = sources[0];
        if (source === failNext) return { assets: [], failed: [{ source, error: new Error("Unsupported file") }] };
        const name = source.split("/").at(-1)!;
        const asset = { id: `id-${name}`, path: `${options.folder}/${name}`, source, type: "VIDEO" };
        manifest = { ...manifest, assets: [...manifest.assets, asset as never] };
        return { assets: [asset as never], failed: [] };
      },
      flush: async () => {},
      manifest: () => manifest,
      dispose: async () => {},
    };
    return {
      library,
      writeManifest: async (next: Manifest) => {
        await tick();
        disk.set(dir, structuredClone(next));
      },
    };
  };

  const imports = createCanvasImports({
    open,
    registerParticipant: (dir, participant) => {
      participants.set(dir, [...(participants.get(dir) ?? []), participant]);
      return () => participants.set(dir, (participants.get(dir) ?? []).filter((entry) => entry !== participant));
    },
  });
  const sources = (dir: string) => (disk.get(dir)?.assets ?? []).map((asset) => asset.source);
  return { imports, disk, opened, folders, participants, sources, failOn: (source: string) => void (failNext = source) };
}

describe("canvas import queue", () => {
  it("keeps both drops when a second lands while the first is still linking", async () => {
    const { imports, sources, opened, folders } = project();
    const first = imports.enqueue("/p/Nike", ["/Volumes/Card/a.mov", "/Volumes/Card/b.mov"]);
    const second = imports.enqueue("/p/Nike", ["/Volumes/Card/c.mov"]);
    expect(imports.pending("/p/Nike")).toBe(3);
    await expect(first).resolves.toEqual({ linked: 2, failed: [] });
    await expect(second).resolves.toEqual({ linked: 1, failed: [] });
    expect(sources("/p/Nike")).toEqual(["/Volumes/Card/a.mov", "/Volumes/Card/b.mov", "/Volumes/Card/c.mov"]);
    // One throwaway library per batch, not per file.
    expect(opened).toEqual(["/p/Nike", "/p/Nike"]);
    expect(new Set(folders)).toEqual(new Set([CANVAS_LIBRARY_FOLDER]));
    expect(imports.pending("/p/Nike")).toBe(0);
  });

  it("joins the project's save barrier while it runs, and flush waits for the manifest", async () => {
    const { imports, participants, sources } = project();
    const done = imports.enqueue("/p/Nike", ["/x/a.mov"]);
    const [participant] = participants.get("/p/Nike")!;
    expect(participant.state().status).toBe("saving");
    await participant.flush();
    expect(sources("/p/Nike")).toEqual(["/x/a.mov"]);
    await done;
    expect(participants.get("/p/Nike")).toEqual([]);
  });

  it("keeps projects apart, and counts what is still to link", async () => {
    const { imports, sources, participants } = project();
    const counts: number[] = [];
    const stop = imports.subscribe(() => counts.push(imports.pending("/p/A")));
    const a = imports.enqueue("/p/A", ["/x/a.mov", "/x/a.mov"]);
    const b = imports.enqueue("/p/B", ["/x/b.wav"]);
    expect(participants.get("/p/A")).toHaveLength(1);
    expect(participants.get("/p/B")).toHaveLength(1);
    await Promise.all([a, b]);
    stop();
    expect(sources("/p/A")).toEqual(["/x/a.mov"]);
    expect(sources("/p/B")).toEqual(["/x/b.wav"]);
    expect(counts[0]).toBe(1);
    expect(counts.at(-1)).toBe(0);
  });

  it("reports what it could not link and goes on with the next batch", async () => {
    const { imports, sources, failOn } = project();
    failOn("/x/broken.mov");
    const first = await imports.enqueue("/p/A", ["/x/broken.mov", "/x/good.mov"]);
    expect(first.linked).toBe(1);
    expect(first.failed.map((failure) => failure.source)).toEqual(["/x/broken.mov"]);
    await imports.enqueue("/p/A", ["/x/next.mov"]);
    expect(sources("/p/A")).toEqual(["/x/good.mov", "/x/next.mov"]);
  });

  it("does nothing for nothing", async () => {
    const { imports, opened, participants } = project();
    await expect(imports.enqueue("/p/A", [])).resolves.toEqual({ linked: 0, failed: [] });
    await expect(imports.enqueue("", ["/x/a.mov"])).resolves.toEqual({ linked: 0, failed: [] });
    expect(opened).toEqual([]);
    expect(participants.size).toBe(0);
  });
});

/**
 * The editor's library on a fake disk: it holds the manifest in memory and
 * writes it whole, as AssetLibrary does, on its flush and on any change of
 * the editor's own (a rename here).
 */
function editorLibrary(dir: string) {
  const disk = new Map<string, Manifest>([[dir, { version: 1, folders: [], assets: [{ id: "id-interview", path: "interview.mov", source: "/x/interview.mov" } as never] }]]);
  let held = structuredClone(disk.get(dir)!);
  const folders: string[] = [];
  const write = async () => {
    await tick();
    disk.set(dir, structuredClone(held));
  };
  const library: LiveCanvasLibrary = {
    async import(sources, options) {
      await tick();
      folders.push(options.folder);
      const name = sources[0].split("/").at(-1)!;
      const asset = { id: `id-${name}`, path: `${options.folder}/${name}`, source: sources[0] } as unknown as Asset;
      held = { ...held, assets: [...held.assets, asset as never] };
      return { assets: [asset], failed: [] };
    },
    flush: write,
  };
  const rename = (from: string, to: string) => {
    held = { ...held, assets: held.assets.map((asset) => (asset.path === from ? { ...asset, path: to } : asset)) };
    return write();
  };
  const paths = () => (disk.get(dir)?.assets ?? []).map((asset) => asset.path);
  return { library, rename, paths, folders };
}

describe("the queue of the Canvas over the editor", () => {
  it("links into the editor's library, never a second one, and the editor's next write keeps the clips", async () => {
    made.libraries = made.fs = 0;
    const editor = editorLibrary("/p/Nike");
    const asked: string[] = [];
    const imports = createEditorCanvasImports(
      async (dir) => (asked.push(dir), editor.library),
      () => () => {},
    );
    const first = imports.enqueue("/p/Nike", ["/Volumes/Card/a.mov", "/Volumes/Card/b.mov"]);
    const second = imports.enqueue("/p/Nike", ["/Volumes/Card/c.mov"]);
    expect(imports.pending("/p/Nike")).toBe(3);
    await expect(first).resolves.toEqual({ linked: 2, failed: [] });
    await expect(second).resolves.toEqual({ linked: 1, failed: [] });
    expect(made).toEqual({ libraries: 0, fs: 0 });
    expect(asked).toEqual(["/p/Nike", "/p/Nike"]);
    expect(new Set(editor.folders)).toEqual(new Set([CANVAS_LIBRARY_FOLDER]));
    expect(editor.paths()).toEqual(["interview.mov", "Canvas/a.mov", "Canvas/b.mov", "Canvas/c.mov"]);

    // Back in Edit, the user renames a clip: the editor writes what it holds.
    await editor.rename("interview.mov", "Interview.mov");
    expect(editor.paths()).toEqual(["Interview.mov", "Canvas/a.mov", "Canvas/b.mov", "Canvas/c.mov"]);
    expect(imports.pending("/p/Nike")).toBe(0);
  });

  it("joins the save barrier while it links, so leaving the editor waits for the clips", async () => {
    const editor = editorLibrary("/p/Nike");
    const participants: ProjectSaveParticipant[] = [];
    const imports = createEditorCanvasImports(
      async () => editor.library,
      (_dir, participant) => {
        participants.push(participant);
        return () => participants.splice(participants.indexOf(participant), 1);
      },
    );
    const done = imports.enqueue("/p/Nike", ["/x/a.mov"]);
    expect(participants).toHaveLength(1);
    await participants[0].flush();
    expect(editor.paths()).toContain("Canvas/a.mov");
    await done;
    expect(participants).toEqual([]);
  });

  it("reports a batch the editor could not take, and goes on with the next", async () => {
    const editor = editorLibrary("/p/Nike");
    let shows = "/p/Other";
    const imports = createEditorCanvasImports(
      async (dir) => {
        if (dir !== shows) throw new Error("The editor no longer shows this project.");
        return editor.library;
      },
      () => () => {},
    );
    await expect(imports.enqueue("/p/Nike", ["/x/a.mov"])).rejects.toThrow("no longer shows this project");
    shows = "/p/Nike";
    await expect(imports.enqueue("/p/Nike", ["/x/b.mov"])).resolves.toEqual({ linked: 1, failed: [] });
    expect(editor.paths()).toEqual(["interview.mov", "Canvas/b.mov"]);
    expect(made.libraries).toBe(0);
  });
});
