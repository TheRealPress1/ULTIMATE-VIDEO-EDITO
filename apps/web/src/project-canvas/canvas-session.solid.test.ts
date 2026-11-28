/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The in-memory CanvasSession and the CanvasView the page slices build on:
// steps, gestures as one step, undo that keeps newer work, agent steps,
// adding files and links, the camera remembered per project. On the
// reactive build of Solid (vitest.solid.config.ts), so effects really track.

import { createEffect, createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const memory = vi.hoisted(() => new Map<string, string>());
vi.mock("@/init", async () => {
  const { Store } = await import("@/lib/store/store");
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  } as Storage;
  return { store: new Store("cutroom.ui", storage) };
});

const { createCanvasSession } = await import("./canvas-session");
const { cameraKey, createCanvasView, CANVAS_ZOOM_MAX } = await import("./canvas-view");

import type { CanvasFile, CanvasItem } from "@diffusionstudio/dapi";

const roots: (() => void)[] = [];
afterEach(() => {
  for (const dispose of roots.splice(0)) dispose();
  vi.useRealTimers();
});

function session(initial?: CanvasFile, dir = "/Users/me/Films/Nike") {
  return createRoot((dispose) => {
    roots.push(dispose);
    return createCanvasSession({ projectId: "p1", dir: () => dir, initial });
  });
}

const note = (id: string, fields: Record<string, unknown> = {}): CanvasItem => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: id, ...fields }) as CanvasItem;
const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });
const ids = (s: ReturnType<typeof session>) => s.canvas().items.map((item) => item.id);

describe("CanvasSession (in memory)", () => {
  it("adds, updates and removes as one step each, with undo and redo", () => {
    const s = session();
    const [id] = s.add([{ type: "note", text: "Hook", x: 10, y: 20, w: 240, h: 180 }], "Add note");
    expect(id).toMatch(/^n_[0-9a-z]{6}$/);
    s.update(id, { text: "Hook: the lake", color: "yellow" }, "Edit note");
    expect(s.item(id)).toMatchObject({ text: "Hook: the lake", color: "yellow" });
    s.update(id, { color: undefined }, "Clear color");
    expect(s.item(id)).not.toHaveProperty("color");
    expect(s.undoLabel()).toBe("Clear color");

    s.undo();
    expect(s.item(id)).toMatchObject({ color: "yellow" });
    s.undo();
    s.undo();
    expect(s.canvas().items).toEqual([]);
    expect(s.canUndo()).toBe(false);
    s.redo();
    s.redo();
    expect(s.item(id)).toMatchObject({ text: "Hook: the lake", color: "yellow" });
    s.remove([id], "Remove");
    expect(s.item(id)).toBeUndefined();
    expect(s.canRedo()).toBe(false);
  });

  it("makes a drag ONE step and cancel puts everything back", () => {
    const s = session(canvasOf(note("a"), note("b", { x: 300 })));
    const drag = s.beginGesture("Move 2 items");
    for (let dx = 1; dx <= 50; dx++) drag.update((start) => Object.fromEntries(start.items.map((item) => [item.id, { x: item.x + dx, y: item.y + 2 * dx }])));
    expect(s.item("b")).toMatchObject({ x: 350, y: 100 });
    expect(s.canUndo()).toBe(false);
    drag.commit();
    expect(s.undoLabel()).toBe("Move 2 items");
    s.undo();
    expect(s.item("a")).toMatchObject({ x: 0, y: 0 });
    expect(s.item("b")).toMatchObject({ x: 300, y: 0 });
    expect(s.canUndo()).toBe(false);

    const resize = s.beginGesture("Resize");
    resize.update(() => ({ a: { w: 999 } }));
    resize.cancel();
    expect(s.item("a")).toMatchObject({ w: 240 });
    expect(s.canUndo()).toBe(false);
  });

  it("commits an open gesture before another change", () => {
    const s = session(canvasOf(note("a")));
    const drag = s.beginGesture("Move");
    drag.update(() => ({ a: { x: 100 } }));
    s.update("a", { text: "typed" }, "Edit");
    drag.update(() => ({ a: { x: 900 } }));
    expect(s.item("a")).toMatchObject({ x: 100, text: "typed" });
    expect(s.undoLabel()).toBe("Edit");
  });

  it("updates cards fine-grained: a moved card does not wake the others", () => {
    const s = session(canvasOf(note("a"), note("b")));
    const seen: number[] = [];
    createRoot((dispose) => {
      roots.push(dispose);
      createEffect(() => seen.push(s.item("b")!.x));
    });
    s.update("a", { x: 50 }, "Move");
    s.update("b", { x: 70 }, "Move");
    expect(seen).toEqual([0, 70]);
  });

  it("turns an agent's change into one undoable step that keeps later user edits", () => {
    const s = session(canvasOf(note("a"), note("b")));
    s.update("a", { text: "mine" }, "Edit");
    s.receiveExternal(canvasOf(note("a", { color: "green" }), note("b"), note("agent_1"), note("agent_2")));
    expect(ids(s)).toEqual(["a", "b", "agent_1", "agent_2"]);
    expect(s.item("a")).toMatchObject({ text: "mine", color: "green" });
    expect(s.lastAgentStep()).toMatchObject({ ids: ["agent_1", "agent_2", "a"], label: "Agent: added 2 notes, changed 1 note" });

    s.update("agent_1", { text: "the user's words" }, "Edit");
    s.undo(); // the user's edit
    s.update("agent_1", { x: 500, y: 500 }, "Move");
    s.undo(); // the move
    s.update("agent_2", { color: "red" }, "Color");
    // Undo the color, then the agent step: agent_2 goes, agent_1 is back as added and goes too; a keeps "mine".
    s.undo();
    expect(s.undoLabel()).toBe("Agent: added 2 notes, changed 1 note");
    s.undo();
    expect(ids(s)).toEqual(["a", "b"]);
    expect(s.item("a")).toMatchObject({ text: "mine" });
    expect(s.item("a")).not.toHaveProperty("color");
  });

  it("waits for an open gesture before merging an agent's change", () => {
    const s = session(canvasOf(note("a")));
    const drag = s.beginGesture("Move");
    drag.update(() => ({ a: { x: 40, y: 40 } }));
    s.receiveExternal(canvasOf(note("a", { text: "agent" }), note("z")));
    expect(ids(s)).toEqual(["a"]);
    drag.commit();
    expect(ids(s)).toEqual(["a", "z"]);
    expect(s.item("a")).toMatchObject({ x: 40, y: 40, text: "agent" });

    // A gesture ended by another change lets the waiting merge in too.
    const again = s.beginGesture("Move");
    again.update(() => ({ a: { x: 80, y: 80 } }));
    s.receiveExternal(canvasOf(note("a", { text: "agent" }), note("z"), note("y")));
    s.update("z", { color: "blue" }, "Color");
    expect(ids(s)).toEqual(["a", "z", "y"]);
    expect(s.item("a")).toMatchObject({ x: 80, y: 80 });
  });

  it("adds files in a grid with kinds from their paths, project paths relative", async () => {
    const s = session();
    const added = await s.addFiles(["/Users/me/Films/Nike/footage/a.mov", "/Volumes/Card/b.wav", "/Users/me/Refs/c.pdf", "/Users/me/Refs/"], { x: 100, y: 100 });
    expect(added).toHaveLength(4);
    const items = added.map((id) => s.item(id)) as Array<CanvasItem & { path: string; kind: string }>;
    expect(items.map((item) => [item.path, item.kind])).toEqual([
      ["footage/a.mov", "video"],
      ["/Volumes/Card/b.wav", "audio"],
      ["/Users/me/Refs/c.pdf", "document"],
      ["/Users/me/Refs/", "folder"],
    ]);
    expect(items.map((item) => [item.x, item.y])).toEqual([[100, 100], [460, 100], [100, 400], [460, 400]]);
    expect(s.undoLabel()).toBe("Add 4 files");

    // Right of everything (the widest card in the right column is the 280 px audio card), top-aligned.
    const [placed] = await s.addFiles(["/x/d.png"]);
    expect(s.item(placed)).toMatchObject({ x: 460 + 280 + 40, y: 100 });
  });

  it("adds safe links only", async () => {
    const s = session();
    const id = await s.addLink(" https://www.youtube.com/watch?v=abc ");
    expect(s.item(id!)).toMatchObject({ type: "link", url: "https://www.youtube.com/watch?v=abc", site: "youtube.com" });
    expect(await s.addLink("javascript:alert(1)")).toBeNull();
    expect(s.canvas().items).toHaveLength(1);
  });

  it("adds a pasted image as an image card", async () => {
    const s = session();
    const id = await s.addImage(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    expect(s.item(id)).toMatchObject({ type: "file", kind: "image", name: "Pasted image" });
  });

  it("copies what it is given, store proxies included", () => {
    const s = session(canvasOf(note("a", { tags: ["x"] })));
    const [copy] = s.add([{ ...s.item("a")!, id: "a", x: 20 } as CanvasItem], "Duplicate");
    expect(copy).not.toBe("a");
    expect(s.item(copy)).toMatchObject({ tags: ["x"], x: 20 });
  });

  it("keeps the brief in memory", async () => {
    const s = session();
    expect(s.brief()).toEqual({ text: null, digest: null, exists: false });
    await s.saveBrief("# Nike ad\n");
    expect(s.brief()).toMatchObject({ text: "# Nike ad\n", exists: true });
  });
});

describe("CanvasView", () => {
  const view = (projectId = "p1") =>
    createRoot((dispose) => {
      roots.push(dispose);
      return createCanvasView(projectId);
    });

  it("remembers the camera per project once it rests, zoom clamped", () => {
    vi.useFakeTimers();
    const v = view("p1");
    v.setCamera({ x: 10, y: 20, zoom: 99 });
    expect(v.camera()).toEqual({ x: 10, y: 20, zoom: CANVAS_ZOOM_MAX });
    expect(memory.get(`cutroom.ui.${cameraKey("p1")}`)).toBe(JSON.stringify({ value: { x: 0, y: 0, zoom: 1 } }));
    vi.advanceTimersByTime(1000);
    expect(JSON.parse(memory.get(`cutroom.ui.${cameraKey("p1")}`)!).value).toEqual({ x: 10, y: 20, zoom: CANVAS_ZOOM_MAX });
    expect(view("p1").camera()).toEqual({ x: 10, y: 20, zoom: CANVAS_ZOOM_MAX });
    expect(view("p2").camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("writes a pending camera on dispose and ignores a broken stored one", () => {
    const v = view("p3");
    v.setCamera({ x: 5, y: 5, zoom: 2 });
    v.dispose();
    expect(JSON.parse(memory.get(`cutroom.ui.${cameraKey("p3")}`)!).value).toEqual({ x: 5, y: 5, zoom: 2 });
    memory.set(`cutroom.ui.${cameraKey("p4")}`, JSON.stringify({ value: { x: "a", zoom: -1 } }));
    expect(view("p4").camera()).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("tracks selection per id", () => {
    const v = view();
    const flips: boolean[] = [];
    createRoot((dispose) => {
      roots.push(dispose);
      createEffect(() => flips.push(v.isSelected("a")));
    });
    v.setSelection(["b"]);
    v.setSelection(["a", "b"]);
    v.setSelection(["a"]);
    expect(flips).toEqual([false, true]);
    expect([...v.selection()]).toEqual(["a"]);
  });
});
