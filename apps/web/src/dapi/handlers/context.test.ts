/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ local: vi.fn(), analyze: vi.fn() }));
vi.mock("@/projects", () => ({ saveFolder: () => "/Users/me/Movies/Cutroom" }));
vi.mock("@diffusionstudio/runtime", () => ({ Computed: {}, Fonts: {}, FrameRate: {}, getActiveEntity: () => null }));
vi.mock("../local/jobs", () => ({ localJobRows: mocks.local }));
vi.mock("./analyze", () => ({ analyzeJobRows: mocks.analyze }));

import { FrameRate } from "@diffusionstudio/runtime/traits";
import { context } from "./context";
import { setCanvasSession } from "../canvas-session-slot";
import { ProjectConfig } from "@/engine/traits";
import type { ToolContext } from "../handler";

describe("context jobs", () => {
  it("lists background jobs, running ones first, with or without a project open", async () => {
    mocks.local.mockReturnValue([
      { id: "local-2", kind: "segment", model: "sam-2.1-tiny", state: "done", progress: 1, path: "footage/a.mp4", src: "masks/a/Tracking 1.mask" },
      { id: "local-1", kind: "segment", model: "sam-2.1-tiny", state: "running", phase: "tracking", progress: 0.4, path: "footage/a.mp4" },
    ]);
    mocks.analyze.mockReturnValue([{ id: "analyze-1", kind: "analyze", model: "local-evidence", state: "queued", phase: "queued", progress: null, path: "footage/b.mp4" }]);
    const closed = await context({}, { signal: new AbortController().signal, session: () => null } as unknown as ToolContext);
    expect(closed).toMatchObject({ rootDir: "/Users/me/Movies/Cutroom", projectDir: null, fontFamilies: [] });
    expect(closed.jobs!.map((job) => job.id)).toEqual(["local-1", "analyze-1", "local-2"]);

    const world = { get: () => undefined };
    const open = await context({}, { signal: new AbortController().signal, session: () => ({ world, project: { dir: () => "/p" } }) } as unknown as ToolContext);
    expect(open).toMatchObject({ projectDir: "/p", currentTime: null, fontFamilies: ["Inter"] });
    expect(open.jobs).toHaveLength(3);
  });
});

describe("context view", () => {
  const signal = new AbortController().signal;
  const editorOn = (dir: string) => ({ signal, session: () => ({ world: { get: () => undefined }, project: { dir: () => dir } }) }) as unknown as ToolContext;
  const nothing = { signal, session: () => null } as unknown as ToolContext;

  it("says the user is on the planning Canvas, with its project folder, when only the Canvas is mounted", async () => {
    mocks.local.mockReturnValue([]);
    mocks.analyze.mockReturnValue([]);
    const clear = setCanvasSession({ dir: () => "/projects/nike", projectId: "nike" });
    try {
      expect(await context({}, nothing)).toMatchObject({ view: "canvas", projectDir: "/projects/nike", currentTime: null, fontFamilies: [] });
      // An editor still mounted for the same project reports its world; one for another project does not.
      expect(await context({}, editorOn("/projects/nike"))).toMatchObject({ view: "canvas", projectDir: "/projects/nike", fontFamilies: ["Inter"] });
      expect(await context({}, editorOn("/projects/other"))).toMatchObject({ view: "canvas", projectDir: "/projects/nike", fontFamilies: [] });
    } finally {
      clear();
    }
    expect(await context({}, editorOn("/p"))).toMatchObject({ view: "editor", projectDir: "/p" });
    expect(await context({}, nothing)).toMatchObject({ view: null, projectDir: null });
  });

  it("reports no folder while the Canvas's draft is moving", async () => {
    mocks.local.mockReturnValue([]);
    mocks.analyze.mockReturnValue([]);
    const clear = setCanvasSession({ dir: () => "", projectId: "draft" });
    try {
      expect(await context({}, nothing)).toMatchObject({ view: "canvas", projectDir: null });
    } finally {
      clear();
    }
  });
});

describe("context frame rate", () => {
  const signal = new AbortController().signal;
  const editor = (traits: Map<unknown, unknown>) =>
    ({ signal, session: () => ({ world: { get: (trait: unknown) => traits.get(trait) }, project: { dir: () => "/p" } }) }) as unknown as ToolContext;

  it("reports the rate the project's frames count at, and whether its package.json sets it", async () => {
    mocks.local.mockReturnValue([]);
    mocks.analyze.mockReturnValue([]);
    const film = editor(new Map<unknown, unknown>([
      [FrameRate, { value: 24000 / 1001, num: 24000, den: 1001 }],
      [ProjectConfig, { frameRateSet: () => true }],
    ]));
    expect((await context({}, film)).frameRate).toEqual({ value: "24000/1001", fps: 24000 / 1001, dropFrame: false, set: true });

    const broadcast = editor(new Map<unknown, unknown>([[FrameRate, { value: 30000 / 1001, num: 30000, den: 1001 }]]));
    expect((await context({}, broadcast)).frameRate).toMatchObject({ value: "30000/1001", dropFrame: true });
  });

  it("reports 30, not set, for a project that names no rate, and nothing without an editor", async () => {
    mocks.local.mockReturnValue([]);
    mocks.analyze.mockReturnValue([]);
    expect((await context({}, editor(new Map()))).frameRate).toEqual({ value: 30, fps: 30, dropFrame: false, set: false });
    expect((await context({}, { signal, session: () => null } as unknown as ToolContext)).frameRate).toBeNull();
  });
});
