/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The canvas kept in step with canvas.json and brief.md, against a fake
// main that answers like canvas-file.ts: compare-and-swap on the sha1 of the
// file, the page's writes never echoed by the watcher, everyone else's
// reported. Loading and merging never write; a conflict merges and tries
// again; what arrives from outside is one undoable step; a broken file
// keeps the last good canvas and saves nothing until the user picks; the
// journal brings unsaved work back; the folder can move under it.

import { createHash } from "node:crypto";

import { BRIEF_FILE, CANVAS_FILE, parseCanvas, serializeCanvas } from "@diffusionstudio/dapi";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MAIN_CHANNELS } from "@desktop/main-channels";

import {
  CANVAS_SAVE_RETRIES,
  CanvasBriefConflict,
  CanvasCore,
  canvasJournalKey,
  imageExtension,
  isCanvasFile,
  isNewerCanvas,
  linkPreviewFields,
  openBriefDraft,
  withChanges,
} from "./canvas-session-data";

import type { CanvasFile, CanvasItem, CanvasLink } from "@diffusionstudio/dapi";
import type { CanvasFileStatus, CanvasLinkPreview } from "@desktop/canvas-types";
import type { CanvasBridge, CanvasCoreOptions, CanvasImports, CanvasSaveParticipant, CanvasStorage } from "./canvas-session-data";

const DIR = "/p/Nike";
const sha = (text: string) => createHash("sha1").update(text).digest("hex");
const note = (id: string, fields: Record<string, unknown> = {}): CanvasItem => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: id, ...fields }) as CanvasItem;
const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const textOf = (...items: CanvasItem[]) => serializeCanvas(canvasOf(...items));
const ids = (core: CanvasCore) => core.view().items.map((item) => item.id);
const settle = async () => {
  for (let n = 0; n < 6; n++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Main as canvas-file.ts and the watcher answer: files by absolute path, and who wrote what. */
function fakeMain() {
  const files = new Map<string, string>();
  const writes: { path: string; text: string }[] = [];
  const watchers = new Map<string, Set<(paths: string[]) => void>>();
  const calls: string[] = [];
  const hooks: {
    beforeWrite?: (path: string) => void;
    preview?: (url: string) => Promise<CanvasLinkPreview>;
    status?: (paths: string[]) => Promise<CanvasFileStatus[]>;
    readError?: Error;
  } = {};

  const read = (path: string) => {
    const text = files.get(path);
    return text === undefined ? { text: null, digest: null } : { text, digest: sha(text) };
  };
  const swap = (path: string, text: string, base: string | null, empty: boolean) => {
    hooks.beforeWrite?.(path);
    const current = read(path);
    if (current.digest !== base) return { status: "conflict" as const, ...current };
    if (current.digest === null && empty) return { status: "ok" as const, digest: null };
    files.set(path, text);
    writes.push({ path, text });
    return { status: "ok" as const, digest: sha(text) };
  };
  const blank = (text: string) => {
    const parsed = parseCanvas(text);
    return parsed.ok && !parsed.canvas.items.length;
  };

  const call = async (channel: string, data: Record<string, unknown>): Promise<unknown> => {
    calls.push(channel);
    await Promise.resolve();
    const dir = data.dir as string;
    switch (channel) {
      case MAIN_CHANNELS.CANVAS_READ:
        if (hooks.readError) throw hooks.readError;
        return read(`${dir}/${CANVAS_FILE}`);
      case MAIN_CHANNELS.CANVAS_WRITE:
        return swap(`${dir}/${CANVAS_FILE}`, data.text as string, data.base as string | null, blank(data.text as string));
      case MAIN_CHANNELS.CANVAS_BRIEF_READ:
        return read(`${dir}/${BRIEF_FILE}`);
      case MAIN_CHANNELS.CANVAS_BRIEF_WRITE:
        return swap(`${dir}/${BRIEF_FILE}`, data.text as string, data.base as string | null, !(data.text as string).trim());
      case MAIN_CHANNELS.CANVAS_SAVE_IMAGE: {
        const path = `${dir}/canvas-files/Pasted image 2026-11-27 at 20.31.05.${data.ext as string}`;
        files.set(path, `${(data.data as Uint8Array).length} bytes`);
        return { path };
      }
      case MAIN_CHANNELS.CANVAS_LINK_PREVIEW:
        return hooks.preview ? hooks.preview(data.url as string) : {};
      case MAIN_CHANNELS.CANVAS_FILE_STATUS: {
        const paths = data.paths as string[];
        if (hooks.status) return hooks.status(paths);
        return paths.map((path) => ({ path, exists: true, cloud: false, ...(path.endsWith("/") ? { directory: true } : {}) }));
      }
    }
    throw new Error(`unexpected ${channel}`);
  };

  return {
    files,
    writes,
    calls,
    hooks,
    bridge: { call } as unknown as CanvasBridge,
    canvasWrites: () => writes.filter((write) => write.path.endsWith(CANVAS_FILE)),
    disk: (dir = DIR): CanvasFile | null => {
      const text = files.get(`${dir}/${CANVAS_FILE}`);
      if (text === undefined) return null;
      const parsed = parseCanvas(text);
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.canvas;
    },
    watch: (dir: string, onChange: (paths: string[]) => void) => {
      const set = watchers.get(dir) ?? new Set();
      set.add(onChange);
      watchers.set(dir, set);
      return () => set.delete(onChange);
    },
    watching: (dir: string) => watchers.get(dir)?.size ?? 0,
    /** Someone else writes a file (an agent, a text editor): not claimed, so the watcher reports it. */
    outside(name: string, text: string | null, dir = DIR) {
      if (text === null) files.delete(`${dir}/${name}`);
      else files.set(`${dir}/${name}`, text);
      for (const onChange of watchers.get(dir) ?? []) onChange([name]);
    },
  };
}

function memoryStorage(): CanvasStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function fakeImports() {
  const queued: { dir: string; sources: readonly string[] }[] = [];
  const imports: CanvasImports = {
    enqueue: async (dir, sources) => {
      queued.push({ dir, sources });
      return { linked: sources.length, failed: [] };
    },
    pending: () => 0,
    subscribe: () => () => {},
  };
  return { imports, queued };
}

const cores: CanvasCore[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.dispose();
  vi.useRealTimers();
});

function open(main: ReturnType<typeof fakeMain>, options: Partial<CanvasCoreOptions> = {}) {
  const participants: { dir: string; participant: CanvasSaveParticipant; active: boolean }[] = [];
  const { imports, queued } = fakeImports();
  const core = new CanvasCore({
    projectId: "p1",
    dir: DIR,
    bridge: main.bridge,
    storage: memoryStorage(),
    watch: main.watch,
    registerParticipant: (dir, participant) => {
      const entry = { dir, participant, active: true };
      participants.push(entry);
      return () => void (entry.active = false);
    },
    imports,
    now: () => 1000,
    saveDelay: 5,
    ...options,
  });
  cores.push(core);
  return Object.assign(core, { participants, queued });
}

describe("loading", () => {
  it("reads canvas.json and brief.md, and writes nothing for having opened them", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a"), note("b")));
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# Nike ad\n");
    const core = open(main);
    expect(core.state()).toEqual({ status: "loading" });
    await settle();
    expect(core.state()).toEqual({ status: "ready" });
    expect(ids(core)).toEqual(["a", "b"]);
    expect(core.brief()).toEqual({ text: "# Nike ad\n", digest: sha("# Nike ad\n"), exists: true });
    await core.flush();
    expect(main.writes).toEqual([]);
    expect(core.canUndo()).toBe(false);
  });

  it("never creates canvas.json for a canvas that stays empty", async () => {
    const main = fakeMain();
    const core = open(main);
    await settle();
    const [id] = core.add([{ type: "note", text: "x", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    core.remove([id], "Remove");
    await core.flush();
    expect(main.files.has(`${DIR}/${CANVAS_FILE}`)).toBe(false);
    expect(main.calls).not.toContain(MAIN_CHANNELS.CANVAS_WRITE);
    expect(core.saveState().status).toBe("saved");
  });

  it("keeps changes made while the file was on its way", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main);
    core.add([{ id: "early", type: "note", text: "typed fast", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    await settle();
    expect(ids(core)).toEqual(["a", "early"]);
    await core.flush();
    expect(main.disk()!.items.map((item) => item.id)).toEqual(["a", "early"]);
  });
});

describe("saving", () => {
  it("writes once for a burst, a quarter of a second after the last change", async () => {
    vi.useFakeTimers();
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 250 });
    await vi.advanceTimersByTimeAsync(0);
    core.update("a", { x: 10 }, "Move");
    await vi.advanceTimersByTimeAsync(200);
    core.update("a", { x: 20 }, "Move");
    expect(core.saving()).toBe(true);
    await vi.advanceTimersByTimeAsync(249);
    expect(main.canvasWrites()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(main.canvasWrites()).toHaveLength(1);
    expect(main.disk()!.items[0]).toMatchObject({ x: 20 });
    expect(core.saving()).toBe(false);
    expect(core.saveState()).toEqual({ status: "saved", savedAt: 1000 });
  });

  it("flushes at once, with the digest it read as the base", async () => {
    const main = fakeMain();
    const original = textOf(note("a"));
    main.files.set(`${DIR}/${CANVAS_FILE}`, original);
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.update("a", { text: "Hook" }, "Edit");
    await core.flush();
    expect(main.disk()!.items[0]).toMatchObject({ text: "Hook" });
    core.update("a", { text: "Hook 2" }, "Edit");
    await core.flush();
    expect(main.canvasWrites()).toHaveLength(2);
  });

  it("merges what an agent wrote meanwhile and tries again, the agent's change one undoable step", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.update("a", { x: 300, y: 40 }, "Move");
    // The agent writes between the page's read and its save; the watcher has not told the page yet.
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a", { color: "green" }), note("agent_1", { by: "agent" })));
    await core.flush();
    expect(main.disk()!.items).toEqual([note("a", { x: 300, y: 40, color: "green" }), note("agent_1", { by: "agent" })]);
    expect(core.lastAgentStep()).toEqual({ ids: ["agent_1", "a"], label: "Agent: added 1 note, changed 1 note", at: 1000 });
    expect(core.undoLabel()).toBe("Agent: added 1 note, changed 1 note");

    core.undo();
    expect(ids(core)).toEqual(["a"]);
    expect(core.view().items[0]).toMatchObject({ x: 300, y: 40 });
    expect(core.view().items[0]).not.toHaveProperty("color");
    expect(core.undoLabel()).toBe("Move");
  });

  it(`gives up after ${CANVAS_SAVE_RETRIES} retries against a file that keeps changing, keeping the changes`, async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    let n = 0;
    main.hooks.beforeWrite = (path) => {
      if (path.endsWith(CANVAS_FILE)) main.files.set(path, textOf(note("a"), note(`agent_${++n}`)));
    };
    core.update("a", { text: "mine" }, "Edit");
    await expect(core.flush()).rejects.toThrow("kept changing");
    expect(n).toBe(CANVAS_SAVE_RETRIES + 1);
    expect(core.saveState()).toMatchObject({ status: "error" });
    expect(core.saving()).toBe(false);

    main.hooks.beforeWrite = undefined;
    await core.retry();
    expect(main.disk()!.items[0]).toMatchObject({ text: "mine" });
    expect(core.saveState().status).toBe("saved");
  });

  it("reports a save that fails and keeps the changes for the next try", async () => {
    const main = fakeMain();
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.add(Array.from({ length: 2001 }, (_, index) => ({ type: "note" as const, text: `${index}`, x: 0, y: 0, w: 10, h: 10 })), "Add many");
    await expect(core.flush()).rejects.toThrow("at most 2000");
    expect(core.saveErrorMessage()).toMatch("at most 2000");
    core.remove([core.view().items[0].id], "Remove");
    await core.flush();
    expect(main.disk()!.items).toHaveLength(2000);
    expect(core.saveErrorMessage()).toBeNull();
  });
});

describe("changes from outside", () => {
  it("merges an agent's write as ONE step labelled from the diff, and writes nothing back", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main);
    await settle();
    main.outside(CANVAS_FILE, textOf(note("a"), note("n1"), note("n2"), note("n3")));
    await settle();
    expect(ids(core)).toEqual(["a", "n1", "n2", "n3"]);
    expect(core.undoLabel()).toBe("Agent: added 3 notes");
    expect(core.lastAgentStep()?.ids).toEqual(["n1", "n2", "n3"]);
    await core.flush();
    expect(main.writes).toEqual([]);

    // Undoing the agent's step is the user's change: it is saved.
    core.undo();
    await core.flush();
    expect(main.disk()!.items.map((item) => item.id)).toEqual(["a"]);
  });

  it("keeps the user's unsaved edit through an agent's write, and saves both", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a"), note("b")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.update("a", { text: "mine" }, "Edit");
    main.outside(CANVAS_FILE, textOf(note("a", { text: "theirs", color: "red" }), note("b"), note("c")));
    await settle();
    expect(core.view().items[0]).toMatchObject({ text: "mine", color: "red" });
    await core.flush();
    expect(main.disk()!.items).toEqual([note("a", { text: "mine", color: "red" }), note("b"), note("c")]);
  });

  it("waits for an open gesture before merging, and a drag is one step and one write", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a"), note("b", { x: 300 })));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    const drag = core.beginGesture("Move 2 items");
    for (let dx = 1; dx <= 30; dx++) drag.update((start) => Object.fromEntries(start.items.map((item) => [item.id, { x: item.x + dx, y: item.y }])));
    main.outside(CANVAS_FILE, textOf(note("a"), note("b", { x: 300 }), note("z")));
    await settle();
    expect(ids(core)).toEqual(["a", "b"]);
    expect(core.view().items[1]).toMatchObject({ x: 330 });
    drag.commit();
    await settle();
    expect(ids(core)).toEqual(["a", "b", "z"]);
    expect(core.view().items.slice(0, 2).map((item) => item.x)).toEqual([30, 330]);
    await core.flush();
    expect(main.canvasWrites()).toHaveLength(1);
    expect(core.undoLabel()).toBe("Agent: added 1 note");
    core.undo();
    expect(core.undoLabel()).toBe("Move 2 items");
  });

  it("ignores the page's own content coming back", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main);
    await settle();
    core.update("a", { x: 5 }, "Move");
    await core.flush();
    main.outside(CANVAS_FILE, main.files.get(`${DIR}/${CANVAS_FILE}`)!);
    await settle();
    expect(core.lastAgentStep()).toBeNull();
    expect(core.undoLabel()).toBe("Move");
  });

  it("follows brief.md as it changes", async () => {
    const main = fakeMain();
    const core = open(main);
    await settle();
    expect(core.brief()).toEqual({ text: null, digest: null, exists: false });
    main.outside(BRIEF_FILE, "# Script\n");
    await settle();
    expect(core.brief()).toMatchObject({ text: "# Script\n", exists: true });
    main.outside(BRIEF_FILE, null);
    await settle();
    expect(core.brief()).toEqual({ text: null, digest: null, exists: false });
  });
});

describe("a canvas.json that cannot be read", () => {
  it("keeps the last good canvas, saves nothing, fails a flush at once, and recovers when the file is fixed", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 1 });
    await settle();
    main.outside(CANVAS_FILE, '{"version": 1, "items": [');
    await settle();
    expect(core.state()).toMatchObject({ status: "broken", error: expect.stringContaining("not valid JSON") });
    expect(ids(core)).toEqual(["a"]);

    core.update("a", { text: "while broken" }, "Edit");
    await settle();
    expect(main.writes).toEqual([]);
    await expect(core.flush()).rejects.toThrow("canvas.json has an error");
    expect(core.saveState()).toMatchObject({ status: "error" });
    expect(core.saving()).toBe(false);

    // The hand edit is finished: the file reads again, both are kept and saved.
    main.outside(CANVAS_FILE, textOf(note("a"), note("hand")));
    await settle();
    expect(core.state()).toEqual({ status: "ready" });
    await core.flush();
    expect(main.disk()!.items).toEqual([note("a", { text: "while broken" }), note("hand")]);
  });

  it("Retry reads the file again and saves once it is fixed, even if the watcher missed it", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, "{");
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.add([{ id: "mine", type: "note", text: "x", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    const [{ participant }] = core.participants;
    await expect(participant.retry()).rejects.toThrow("canvas.json has an error");
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    await participant.retry();
    expect(core.state()).toEqual({ status: "ready" });
    expect(main.disk()!.items.map((item) => item.id)).toEqual(["a", "mine"]);
    expect(participant.state().status).toBe("saved");
  });

  it("never blocks the project's save barrier while canvas.json is broken: the edits wait in the journal", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, "{");
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.add([{ id: "mine", type: "note", text: "kept", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    const [{ participant }] = core.participants;
    // Leaving, quitting and sending a turn wait on this: it must not refuse them.
    await expect(participant.flush()).resolves.toBeUndefined();
    expect(participant.state().status).toBe("saved");
    // The page itself still says what is wrong, and nothing was written over the file.
    expect(core.saveState()).toMatchObject({ status: "error" });
    await expect(core.flush()).rejects.toThrow("canvas.json has an error");
    expect(main.writes).toEqual([]);
  });

  it("does not hold up a flush when nothing is owed", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, "not json");
    const core = open(main);
    await settle();
    expect(core.state().status).toBe("broken");
    await expect(core.flush()).resolves.toBeUndefined();
    expect(core.saveState().status).toBe("saved");
  });

  it("Reload drops the changes as one undoable step; Keep my canvas writes over the broken file", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    main.outside(CANVAS_FILE, "{ oops");
    await settle();
    core.update("a", { text: "mine" }, "Edit");
    await expect(core.reloadFromDisk()).rejects.toThrow("still has an error");

    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a"), note("fixed")));
    await core.reloadFromDisk();
    expect(core.state()).toEqual({ status: "ready" });
    expect(core.view().items).toEqual([note("a"), note("fixed")]);
    expect(core.undoLabel()).toBe("Reload canvas.json");
    await core.flush();
    expect(main.writes).toEqual([]);

    main.outside(CANVAS_FILE, "{ oops again");
    await settle();
    // The page read the file before it broke: its canvas is the last good one, so it can be kept.
    expect(core.canKeepCanvas()).toBe(true);
    core.update("fixed", { color: "blue" }, "Color");
    await core.overwriteDisk();
    expect(core.state()).toEqual({ status: "ready" });
    expect(main.disk()!.items).toEqual([note("a"), note("fixed", { color: "blue" })]);
  });

  it("never writes the empty canvas over a file it could not read when it opened", async () => {
    const main = fakeMain();
    // A hand edit left a trailing comma in a canvas full of work.
    const unreadable = `{"version": 1, "items": [${JSON.stringify(note("a"))}, ${JSON.stringify(note("b"))},]}`;
    main.files.set(`${DIR}/${CANVAS_FILE}`, unreadable);
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    expect(core.state().status).toBe("broken");
    expect(core.view().items).toEqual([]);
    expect(core.canKeepCanvas()).toBe(false);
    await expect(core.overwriteDisk()).rejects.toThrow("never read this file");
    await settle();
    expect(main.files.get(`${DIR}/${CANVAS_FILE}`)).toBe(unreadable);
    expect(main.writes).toEqual([]);

    // Once the user made something of their own, it is theirs to keep over the file.
    core.add([{ id: "mine", type: "note", text: "mine", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    expect(core.canKeepCanvas()).toBe(true);
    await core.overwriteDisk();
    expect(main.disk()!.items.map((item) => item.id)).toEqual(["mine"]);
  });

  it("never writes over a newer format's file", async () => {
    const main = fakeMain();
    const newer = JSON.stringify({ version: 2, items: [], layers: [] });
    main.files.set(`${DIR}/${CANVAS_FILE}`, newer);
    const core = open(main);
    await settle();
    expect(core.state()).toMatchObject({ status: "broken", error: expect.stringContaining("newer") });
    core.add([{ type: "note", text: "x", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    expect(core.canKeepCanvas()).toBe(false);
    await expect(core.overwriteDisk()).rejects.toThrow("never written over");
    expect(main.files.get(`${DIR}/${CANVAS_FILE}`)).toBe(newer);
  });

  it("shows a read that failed as the error, and loads once it reads", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    main.hooks.readError = new Error("/p/Nike is not an Eclipse project");
    const core = open(main);
    await settle();
    expect(core.state()).toMatchObject({ status: "broken", error: expect.stringContaining("not an Eclipse project") });
    expect(core.canKeepCanvas()).toBe(false);
    await expect(core.overwriteDisk()).rejects.toThrow("Reload the file first");
    main.hooks.readError = undefined;
    await core.reloadFromDisk();
    expect(ids(core)).toEqual(["a"]);
    expect(core.canUndo()).toBe(false);
  });
});

describe("the journal of unsaved changes", () => {
  it("journals what is owed until it is on disk", async () => {
    const main = fakeMain();
    const storage = memoryStorage();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { storage, saveDelay: 60_000 });
    await settle();
    core.update("a", { text: "unsaved" }, "Edit");
    expect(JSON.parse(storage.map.get(canvasJournalKey(DIR))!).canvas.items[0]).toMatchObject({ text: "unsaved" });
    await core.flush();
    expect(storage.map.has(canvasJournalKey(DIR))).toBe(false);
  });

  it("brings back what a crash left unsaved, merged over what an agent wrote since, as one undoable step", async () => {
    const main = fakeMain();
    const storage = memoryStorage();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a"), note("b")));
    const crashed = new CanvasCore({ projectId: "p1", dir: DIR, bridge: main.bridge, storage, saveDelay: 60_000 });
    await settle();
    crashed.update("a", { text: "unsaved" }, "Edit");
    crashed.remove(["b"], "Remove");
    // The window dies before the save: no flush, no dispose. Meanwhile an agent edits the file.
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a", { color: "green" }), note("b"), note("agent_1")));

    const core = open(main, { storage, saveDelay: 60_000 });
    await settle();
    expect(core.view().items).toEqual([note("a", { text: "unsaved", color: "green" }), note("agent_1")]);
    expect(core.undoLabel()).toBe("Restore unsaved changes");
    await core.flush();
    expect(main.disk()!.items).toEqual([note("a", { text: "unsaved", color: "green" }), note("agent_1")]);
    expect(storage.map.size).toBe(0);
  });

  it("ignores another project's journal under the same folder", async () => {
    const main = fakeMain();
    const storage = memoryStorage();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const before = new CanvasCore({ projectId: "old", dir: DIR, bridge: main.bridge, storage, saveDelay: 60_000 });
    await settle();
    before.update("a", { text: "old project" }, "Edit");
    const core = open(main, { storage });
    await settle();
    expect(core.view().items).toEqual([note("a")]);
    expect(core.canUndo()).toBe(false);
  });

  it("shows the journaled canvas over a file that cannot be read, saving nothing", async () => {
    const main = fakeMain();
    const storage = memoryStorage();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const crashed = new CanvasCore({ projectId: "p1", dir: DIR, bridge: main.bridge, storage, saveDelay: 60_000 });
    await settle();
    crashed.update("a", { text: "unsaved" }, "Edit");
    main.files.set(`${DIR}/${CANVAS_FILE}`, "{");
    const core = open(main, { storage });
    await settle();
    expect(core.state().status).toBe("broken");
    expect(core.view().items).toEqual([note("a", { text: "unsaved" })]);
    await expect(core.flush()).rejects.toThrow("canvas.json has an error");
    expect(main.files.get(`${DIR}/${CANVAS_FILE}`)).toBe("{");
  });
});

describe("the project folder", () => {
  it("holds saves while the folder moves and writes to where it went, watching and saving there", async () => {
    const main = fakeMain();
    const storage = memoryStorage();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { storage, saveDelay: 60_000 });
    await settle();
    expect(main.watching(DIR)).toBe(1);
    expect(core.participants.map((entry) => [entry.dir, entry.active])).toEqual([[DIR, true]]);

    core.setDir("");
    expect(main.watching(DIR)).toBe(0);
    core.update("a", { text: "during the move" }, "Edit");
    const flushed = core.flush();
    await settle();
    expect(main.writes).toEqual([]);
    // A quit meanwhile still waits for the canvas, and a crash still has the journal.
    expect(core.participants.map((entry) => [entry.dir, entry.active])).toEqual([[DIR, true]]);
    expect(core.participants[0].participant.state().status).toBe("saving");
    expect([...storage.map.keys()]).toEqual([canvasJournalKey(DIR)]);

    // The draft is saved elsewhere: its files went with it.
    const moved = "/Users/someone/Films/Nike";
    main.files.set(`${moved}/${CANVAS_FILE}`, main.files.get(`${DIR}/${CANVAS_FILE}`)!);
    main.files.delete(`${DIR}/${CANVAS_FILE}`);
    core.setDir(moved);
    await flushed;
    expect(main.disk(moved)!.items[0]).toMatchObject({ text: "during the move" });
    expect(main.watching(moved)).toBe(1);
    expect(core.participants.map((entry) => [entry.dir, entry.active])).toEqual([
      [DIR, false],
      [moved, true],
    ]);
    expect(storage.map.size).toBe(0);
  });

  it("moves the journal with the folder", () => {
    const main = fakeMain();
    const storage = memoryStorage();
    const core = open(main, { storage, saveDelay: 60_000 });
    core.add([{ type: "note", text: "x", x: 0, y: 0, w: 240, h: 180 }], "Add note");
    expect(storage.map.has(canvasJournalKey(DIR))).toBe(true);
    core.setDir("/elsewhere");
    expect([...storage.map.keys()]).toEqual([canvasJournalKey("/elsewhere")]);
  });
});

describe("adding files, links and images", () => {
  it("adds file cards in a grid and links only local media into the library", async () => {
    const main = fakeMain();
    main.hooks.status = async (paths) =>
      paths.map((path) => ({
        path,
        exists: !path.includes("missing"),
        cloud: path.includes("iCloud"),
        ...(path.endsWith("Refs") ? { directory: true } : {}),
      }));
    const core = open(main);
    await settle();
    const added = await core.addFiles(
      [`${DIR}/footage/a.mov`, `${DIR}/assets/b.wav`, "/Users/someone/Library/Mobile Documents/iCloud/c.mov", "/Volumes/Card/missing.mov", "/Users/someone/Refs", "/Users/someone/d.pdf", "/Volumes/Card/e.png"],
      { x: 100, y: 100 },
    );
    expect(added).toHaveLength(7);
    const items = added.map((id) => core.view().items.find((item) => item.id === id)) as Array<CanvasItem & { path: string; kind: string }>;
    expect(items.map((item) => [item.path, item.kind])).toEqual([
      ["footage/a.mov", "video"],
      ["assets/b.wav", "audio"],
      ["/Users/someone/Library/Mobile Documents/iCloud/c.mov", "video"],
      ["/Volumes/Card/missing.mov", "video"],
      ["/Users/someone/Refs/", "folder"],
      ["/Users/someone/d.pdf", "document"],
      ["/Volumes/Card/e.png", "image"],
    ]);
    expect(items[0]).toMatchObject({ x: 100, y: 100 });
    expect(core.undoLabel()).toBe("Add 7 files");
    expect(core.queued).toEqual([{ dir: DIR, sources: ["footage/a.mov", "/Volumes/Card/e.png"] }]);
  });

  it("still adds the cards when main cannot say what the files are, linking nothing", async () => {
    const main = fakeMain();
    main.hooks.status = () => Promise.reject(new Error("no main"));
    const core = open(main);
    await settle();
    const added = await core.addFiles(["/x/a.mov"]);
    expect(added).toHaveLength(1);
    expect(core.queued).toEqual([]);
  });

  it("adds a link card at once and folds its preview into the same step", async () => {
    const main = fakeMain();
    let answer!: (preview: CanvasLinkPreview) => void;
    main.hooks.preview = () => new Promise((resolve) => (answer = resolve));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    const adding = core.addLink(" https://www.youtube.com/watch?v=abc ");
    const card = core.view().items.at(-1)!;
    expect(card).toMatchObject({ type: "link", url: "https://www.youtube.com/watch?v=abc", site: "youtube.com" });
    await settle();
    answer({ title: "  The ad  ", site: "YouTube", description: "A film", image: "javascript:alert(1)" });
    const id = await adding;
    expect(id).toBe(card.id);
    expect(core.view().items.at(-1)).toMatchObject({ title: "The ad", site: "YouTube", description: "A film" });
    expect(core.view().items.at(-1)).not.toHaveProperty("image");
    expect(core.undoLabel()).toBe("Add link");
    core.undo();
    expect(core.view().items).toEqual([]);
    expect(core.canUndo()).toBe(false);
    core.redo();
    expect(core.view().items.at(-1)).toMatchObject({ title: "The ad" });
    await core.flush();
    expect(main.disk()!.items[0]).toMatchObject({ title: "The ad" });
  });

  it("keeps a title the user typed before the preview came, and refuses unsafe addresses", async () => {
    const main = fakeMain();
    let answer!: (preview: CanvasLinkPreview) => void;
    main.hooks.preview = () => new Promise((resolve) => (answer = resolve));
    const core = open(main);
    await settle();
    const adding = core.addLink("https://example.com/");
    const id = core.view().items[0].id;
    core.update(id, { title: "Mine" }, "Rename");
    await settle();
    answer({ title: "Theirs", description: "From the page" });
    await adding;
    expect(core.view().items[0]).toMatchObject({ title: "Mine", description: "From the page" });
    expect(await core.addLink("javascript:alert(1)")).toBeNull();
    expect(await core.addLink("https://user:pw@example.com/")).toBeNull();
  });

  it("holds leaving while a paste is on its way, so its card is saved before the page goes", async () => {
    const main = fakeMain();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const call = (async (channel: string, data: never) => {
      if (channel === MAIN_CHANNELS.CANVAS_SAVE_IMAGE) await gate;
      return main.bridge.call(channel as never, data);
    }) as CanvasBridge["call"];
    const core = open(main, { bridge: { call }, saveDelay: 60_000 });
    await settle();
    const adding = core.addImage(new Blob([new Uint8Array([1, 2])], { type: "image/png" }));
    expect(core.saving()).toBe(true);
    let flushed = false;
    const flush = core.flush().then(() => void (flushed = true));
    await settle();
    expect(flushed).toBe(false);
    release();
    await flush;
    expect(main.disk()!.items).toMatchObject([{ type: "file", kind: "image" }]);
    expect(await adding).toBe(main.disk()!.items[0].id);
    expect(core.saving()).toBe(false);
  });

  it("adds and links nothing for a paste or drop that finishes after the page went", async () => {
    const main = fakeMain();
    let answer!: (statuses: CanvasFileStatus[]) => void;
    main.hooks.status = () => new Promise((resolve) => (answer = resolve));
    const core = open(main);
    await settle();
    const dropping = core.addFiles(["/Volumes/Card/a.mov"]);
    expect(core.saving()).toBe(true);
    await settle();
    core.dispose();
    answer([{ path: "/Volumes/Card/a.mov", exists: true, cloud: false }]);
    expect(await dropping).toEqual([]);

    let bytes!: (data: ArrayBuffer) => void;
    const picture = { type: "image/png", arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => (bytes = resolve)) } as Blob;
    const late = open(main);
    await settle();
    const pasting = late.addImage(picture);
    late.dispose();
    bytes(new Uint8Array([1]).buffer);
    await expect(pasting).rejects.toThrow("closed before the picture was added");
    expect(main.calls).not.toContain(MAIN_CHANNELS.CANVAS_SAVE_IMAGE);

    // Gone while main saved the picture: it stays in canvas-files/, with no card and no library entry.
    let saved!: () => void;
    const saving = new Promise<void>((resolve) => (saved = resolve));
    const call = (async (channel: string, data: never) => {
      if (channel === MAIN_CHANNELS.CANVAS_SAVE_IMAGE) await saving;
      return main.bridge.call(channel as never, data);
    }) as CanvasBridge["call"];
    const slow = open(main, { bridge: { call } });
    await settle();
    const saveAndGo = slow.addImage(new Blob([new Uint8Array([1])], { type: "image/png" }));
    await settle();
    slow.dispose();
    saved();
    await expect(saveAndGo).rejects.toThrow("closed before the picture was added");
    expect(slow.view().items).toEqual([]);
    expect([...core.queued, ...late.queued, ...slow.queued]).toEqual([]);
    expect(main.writes).toEqual([]);
  });

  it("saves a pasted image into the project and adds a card with its project path", async () => {
    const main = fakeMain();
    const core = open(main);
    await settle();
    const id = await core.addImage(new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }));
    expect(core.view().items.find((item) => item.id === id)).toMatchObject({ type: "file", kind: "image", path: "canvas-files/Pasted image 2026-11-27 at 20.31.05.jpg" });
    expect(main.files.get(`${DIR}/canvas-files/Pasted image 2026-11-27 at 20.31.05.jpg`)).toBe("3 bytes");
    expect(core.queued).toEqual([{ dir: DIR, sources: ["canvas-files/Pasted image 2026-11-27 at 20.31.05.jpg"] }]);
    expect(core.undoLabel()).toBe("Paste image");
  });
});

describe("the brief", () => {
  it("saves over the version shown, and keeps a newer one instead of overwriting it", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# v1\n");
    const core = open(main);
    await settle();
    await core.saveBrief("# v2\n");
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# v2\n");
    expect(core.brief()).toMatchObject({ text: "# v2\n", exists: true });

    // Two saves queued back to back build on each other.
    await Promise.all([core.saveBrief("# v3\n"), core.saveBrief("# v4\n")]);
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# v4\n");

    // The agent rewrites it; the user's save made from the older one is refused.
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# agent\n");
    await expect(core.saveBrief("# mine\n")).rejects.toBeInstanceOf(CanvasBriefConflict);
    expect(core.brief()).toMatchObject({ text: "# agent\n" });
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# agent\n");
  });

  it("writes over the version the typing started from: a brief.md the watcher brought in meanwhile is kept", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# v1\n");
    const core = open(main);
    await settle();
    const events = { onConflict: vi.fn(), onError: vi.fn() };
    let text = core.brief().text!;
    const draft = openBriefDraft(core, () => text, events);
    text = "# mine\n";
    draft.input();
    // The agent writes its script with its own file tools while the user types.
    main.outside(BRIEF_FILE, "# agent script\n");
    await settle();
    expect(core.brief()).toMatchObject({ text: "# agent script\n" });

    expect(await draft.save()).toBe(false);
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# agent script\n");
    expect(events.onConflict).toHaveBeenCalledWith("# mine\n", true);
    // Nothing keeps trying behind the user's back, and closing hands the text back once more.
    expect(core.saving()).toBe(false);
    draft.close();
    await settle();
    expect(events.onConflict).toHaveBeenLastCalledWith("# mine\n", false);
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# agent script\n");
    expect(events.onError).not.toHaveBeenCalled();

    // The same through saveBrief itself, with the digest the typing started from.
    const base = core.brief().digest;
    main.outside(BRIEF_FILE, "# agent again\n");
    await settle();
    await expect(core.saveBrief("# mine\n", base)).rejects.toBeInstanceOf(CanvasBriefConflict);
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# agent again\n");
  });

  it("keeps the typing however the editor ends but Cancel, the way a note does", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# v1\n");
    const core = open(main);
    await settle();
    const events = { onConflict: vi.fn(), onError: vi.fn() };
    const onDisk = () => main.files.get(`${DIR}/${BRIEF_FILE}`);
    let text = "";
    const edit = () => {
      text = core.brief().text ?? "";
      return openBriefDraft(core, () => text, events);
    };
    const type = (draft: ReturnType<typeof edit>, next: string) => {
      text = next;
      draft.input();
    };

    // A press on the empty canvas, another note, the page leaving: the editor just closes.
    let draft = edit();
    type(draft, "# typed\n");
    draft.close();
    await settle();
    expect(onDisk()).toBe("# typed\n");

    // Cancel and Escape drop it.
    draft = edit();
    type(draft, "# dropped\n");
    draft.cancel();
    draft.close();
    await settle();
    expect(onDisk()).toBe("# typed\n");

    // Blur writes it and the editor stays open; Save then builds on that write.
    draft = edit();
    type(draft, "# blurred\n");
    await draft.commit();
    expect(onDisk()).toBe("# blurred\n");
    type(draft, "# saved\n");
    expect(await draft.save()).toBe(true);
    expect(onDisk()).toBe("# saved\n");
    draft.close();
    await settle();
    expect(main.writes.filter((write) => write.path.endsWith(BRIEF_FILE)).map((write) => write.text)).toEqual(["# typed\n", "# blurred\n", "# saved\n"]);
    expect(events.onConflict).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it("holds the typing so leaving waits for it: saving() reports it and a flush writes it", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${BRIEF_FILE}`, "# v1\n");
    const notify = vi.fn();
    const core = open(main, { notify });
    await settle();
    let text = core.brief().text!;
    const draft = openBriefDraft(core, () => text, { onConflict: vi.fn(), onError: vi.fn() });
    expect(core.saving()).toBe(false);
    notify.mockClear();
    text = "# typed\n";
    draft.input();
    expect(notify).toHaveBeenCalledTimes(1);
    draft.input();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(core.saving()).toBe(true);
    // Not "Saving…" while someone types, and not in the project's save state either.
    expect(core.writesPending()).toBe(false);
    const [{ participant }] = core.participants;
    expect(participant.state().status).toBe("saved");

    // The project's barrier: quitting, a turn sent to an agent.
    await participant.flush();
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# typed\n");
    expect(core.saving()).toBe(false);
    // The page leaving.
    text = "# more\n";
    draft.input();
    await core.flush();
    expect(main.files.get(`${DIR}/${BRIEF_FILE}`)).toBe("# more\n");
    expect(core.saving()).toBe(false);
  });

  it("never creates an empty brief.md", async () => {
    const main = fakeMain();
    const core = open(main);
    await settle();
    await core.saveBrief("   ");
    expect(main.files.has(`${DIR}/${BRIEF_FILE}`)).toBe(false);
    expect(core.brief()).toEqual({ text: null, digest: null, exists: false });
  });
});

describe("the save barrier and the end", () => {
  it("joins the project's save barrier: saving while owed, saved after", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    const [{ participant }] = core.participants;
    core.update("a", { x: 1 }, "Move");
    expect(participant.state().status).toBe("saving");
    await participant.flush();
    expect(participant.state().status).toBe("saved");
    expect(main.disk()!.items[0]).toMatchObject({ x: 1 });
  });

  it("writes what is still owed on the way out, then leaves the barrier", async () => {
    const main = fakeMain();
    main.files.set(`${DIR}/${CANVAS_FILE}`, textOf(note("a")));
    const core = open(main, { saveDelay: 60_000 });
    await settle();
    core.update("a", { x: 2 }, "Move");
    core.dispose();
    expect(core.participants[0].active).toBe(true);
    await settle();
    expect(main.disk()!.items[0]).toMatchObject({ x: 2 });
    expect(core.participants[0].active).toBe(false);
    expect(main.watching(DIR)).toBe(0);
    core.update("a", { x: 3 }, "Move");
    expect(core.view().items[0]).toMatchObject({ x: 2 });
  });

  it("runs in memory without main", async () => {
    const core = new CanvasCore({ projectId: "p1", dir: DIR, bridge: null, initial: canvasOf(note("a")) });
    cores.push(core);
    expect(core.state()).toEqual({ status: "ready" });
    core.update("a", { x: 9 }, "Move");
    await expect(core.flush()).resolves.toBeUndefined();
    expect(core.saving()).toBe(false);
    core.receiveExternal(canvasOf(note("a", { x: 9 }), note("z")));
    expect(ids(core)).toEqual(["a", "z"]);
    expect(core.undoLabel()).toBe("Agent: added 1 note");
  });
});

describe("helpers", () => {
  it("tells the Canvas's files from the composition's", () => {
    expect(["canvas.json", "brief.md", "canvas-files", "canvas-files/Pasted image.png"].every(isCanvasFile)).toBe(true);
    expect(["index.tsx", "assets.yml", "notes/canvas.json", "canvas-files-old/x.png", "package.json"].some(isCanvasFile)).toBe(false);
  });

  it("fills only the preview fields still as they were made", () => {
    const created = { id: "l", type: "link", x: 0, y: 0, w: 1, h: 1, url: "https://a.example/", site: "a.example" } as CanvasLink;
    expect(linkPreviewFields({ title: " T ", site: "A", image: "https://img.example/x.jpg", description: "x".repeat(2000) }, created, created)).toEqual({
      title: "T",
      site: "A",
      image: "https://img.example/x.jpg",
      description: "x".repeat(1000),
    });
    expect(linkPreviewFields({ title: "T", site: "A" }, { ...created, site: "edited" }, created)).toEqual({ title: "T" });
    expect(linkPreviewFields({ image: "file:///etc/passwd", title: "" }, created, created)).toEqual({});
  });

  it("knows image extensions, newer formats, and leaves a canvas alone when no item is named", () => {
    expect([imageExtension("image/jpeg"), imageExtension("IMAGE/WEBP"), imageExtension("application/octet-stream")]).toEqual(["jpg", "webp", "png"]);
    expect([isNewerCanvas('{"version":2}'), isNewerCanvas('{"version":1}'), isNewerCanvas("{")]).toEqual([true, false, false]);
    const canvas = canvasOf(note("a"));
    expect(withChanges(canvas, { b: { x: 1 } })).toBe(canvas);
    expect(withChanges(canvas, { a: { color: undefined, id: "z", type: "file" } as never }).items[0]).toEqual(note("a"));
  });
});
