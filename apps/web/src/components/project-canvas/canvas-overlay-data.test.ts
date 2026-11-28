/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Opening the Canvas over the editor: what plays stops where it is, the
// editor's own previews with it, the engine's keys go quiet and nothing it
// held stays down; closing it gives the keys back and leaves the playhead
// where it stopped. Media dropped on it goes into the editor's library,
// once the editor has loaded it.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => {
  for (const name of ["DOMMatrix", "HTMLImageElement", "HTMLCanvasElement", "HTMLElement", "Element", "Text"]) vi.stubGlobal(name, class {});
  vi.stubGlobal("document", { createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { mount } from "@diffusionstudio/reconciler";
import { Computed, Playback, Source, createRuntimeWorld, setPlayhead } from "@diffusionstudio/runtime";

import { bundle, el } from "@/engine/project-fixture";
import { engineInputSuspended } from "@/engine/input/suspend";
import { Keys } from "@/engine/traits";

import { coverEditor, coveredLibrary, pauseMedia, stopAllPlayback } from "./canvas-overlay-data";

import type { Entity, World } from "koota";
import type { CoveredEditor } from "./canvas-overlay-data";

afterAll(() => vi.unstubAllGlobals());

const project = () => el("Stage", "stage", {}, [
  el("Scene", "one", { width: 540, height: 960, active: true }, [el("Rect", "a", { width: 100, height: 100 })]),
  el("Scene", "two", { width: 960, height: 540 }, [el("Rect", "b", { width: 100, height: 100 })]),
]);

let world: World;
let uncover: (() => void) | undefined;
const scene = (id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
const playing = (id: string) => scene(id).get(Playback)?.playing;
const play = (id: string) => scene(id).set(Playback, { playing: true, speed: 2 });

beforeEach(() => {
  world = createRuntimeWorld("canvas-overlay");
  world.add(Keys);
  mount(bundle(project()), world);
});

afterEach(() => {
  uncover?.();
  uncover = undefined;
  world.destroy();
});

describe("stopping what plays", () => {
  it("stops every scene that plays, wherever its playhead is", () => {
    play("one");
    play("two");
    setPlayhead(world, scene("one"), 45);
    stopAllPlayback(world);
    expect([playing("one"), playing("two")]).toEqual([false, false]);
    expect(scene("one").get(Computed)?.localTime).toBe(45);
  });

  it("leaves a stopped scene stopped", () => {
    stopAllPlayback(world);
    expect([playing("one"), playing("two")]).toEqual([false, false]);
  });
});

describe("covering the editor", () => {
  it("stops playback, quiets the engine's keys and forgets what it held down", () => {
    play("one");
    world.get(Keys)!.held.add(" ");
    world.get(Keys)!.pressed.add("delete");

    uncover = coverEditor(world);

    expect(playing("one")).toBe(false);
    expect(engineInputSuspended()).toBe(true);
    expect([...world.get(Keys)!.held, ...world.get(Keys)!.pressed]).toEqual([]);
  });

  it("gives the keys back when uncovered, and does not play again on its own", () => {
    play("one");
    coverEditor(world)();
    expect(engineInputSuspended()).toBe(false);
    expect(playing("one")).toBe(false);
  });

  it("pauses the editor's own previews too, which play outside the world", () => {
    const { root, canvas, media } = page();
    uncover = coverEditor(world, root, canvas);
    expect(media.filter((element) => element.paused).map((element) => element.name)).toEqual(["footage", "asset preview"]);
  });
});

/** A page: the editor's previews playing, and a card playing on the Canvas over them. */
function page() {
  const canvas = { contains: (node: unknown) => node === card };
  const element = (name: string) => ({ name, paused: false, pause() { this.paused = true; } });
  const card = element("card");
  const media = [element("footage"), element("asset preview"), card];
  const root = { querySelectorAll: (selector: string) => (selector === "video, audio" ? media : []) } as unknown as ParentNode;
  return { root, canvas: canvas as unknown as Node, media };
}

describe("the editor's media under the Canvas", () => {
  it("pauses every video and audio element but the Canvas's own", () => {
    const { root, canvas, media } = page();
    pauseMedia(root, canvas);
    expect(media.map((element) => element.paused)).toEqual([true, true, false]);
  });

  it("pauses them all with nothing spared", () => {
    const { root, media } = page();
    pauseMedia(root);
    expect(media.every((element) => element.paused)).toBe(true);
  });
});

describe("the library the Canvas links into", () => {
  function editor(dir = "/p/Nike") {
    const calls: string[] = [];
    let finishLoad: () => void = () => {};
    const library = {
      load: async () => void calls.push("load"),
      import: async () => ({ assets: [], failed: [] }),
      flush: async () => {},
    };
    const covered: CoveredEditor & { shows: string; attached: typeof library | undefined } = {
      shows: dir,
      attached: library,
      dir: () => covered.shows,
      library: () => covered.attached,
      loaded: () => new Promise<void>((resolve) => (finishLoad = () => (calls.push("editor loaded"), resolve()))),
    };
    return { covered, library, calls, finishLoad: () => finishLoad() };
  }

  it("is the editor's own, after the editor's load and read again", async () => {
    const { covered, library, calls, finishLoad } = editor();
    const got = coveredLibrary(covered, "/p/Nike");
    await Promise.resolve();
    expect(calls).toEqual([]);
    finishLoad();
    await expect(got).resolves.toBe(library);
    expect(calls).toEqual(["editor loaded", "load"]);
  });

  it("is still the editor's when the editor's load failed, read again from assets.yml", async () => {
    const { covered, library, calls } = editor();
    covered.loaded = () => Promise.reject(new Error("Project failed to compile"));
    await expect(coveredLibrary(covered, "/p/Nike")).resolves.toBe(library);
    expect(calls).toEqual(["load"]);
  });

  it("refuses once the editor shows another folder, or has no library", async () => {
    const { covered, calls, finishLoad } = editor();
    const moved = coveredLibrary(covered, "/p/Old");
    finishLoad();
    await expect(moved).rejects.toThrow("no longer shows this project");
    covered.attached = undefined;
    const gone = coveredLibrary(covered, "/p/Nike");
    finishLoad();
    await expect(gone).rejects.toThrow("no longer shows this project");
    expect(calls).not.toContain("load");
  });
});
