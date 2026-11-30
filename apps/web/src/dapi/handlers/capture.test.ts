import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ frameRate: 30, frames: [] as number[][], dispose: vi.fn() }));
vi.mock("@diffusionstudio/runtime", () => ({ FrameRate: "FrameRate" }));
vi.mock("@diffusionstudio/encoder", () => ({
  decodePng: vi.fn(),
  createImageEncoder: async (_world: unknown, options: { frames: number[] }) => {
    mocks.frames.push(options.frames);
    return {
      bounds: { width: 1920, height: 1080 },
      resize: () => {},
      render: async () => ({ type: "success", data: [] }),
    };
  },
}));
vi.mock("@/engine/capture", () => ({
  createCapture: async () => ({
    world: { get: (trait: string) => (trait === "FrameRate" ? { value: mocks.frameRate } : undefined) },
    dispose: mocks.dispose,
  }),
}));
vi.mock("../lib/scene", () => ({ requireScene: () => ({}) }));
vi.mock("../lib/sheets", () => ({ SheetCollector: class {} }));

import { capture } from "./capture";
import type { ToolContext } from "../handler";

const ctx = { requireSession: () => ({ world: {}, project: { dir: () => "/project" } }) } as unknown as ToolContext;

beforeEach(() => {
  mocks.frames = [];
  mocks.dispose.mockClear();
});

describe("capture", () => {
  it.each([[30, [0, 45, 300]], [24000 / 1001, [0, 36, 240]], [60, [0, 90, 600]]])("asks for the frames of the project's rate (%d fps)", async (rate, frames) => {
    mocks.frameRate = rate;
    await capture({ id: "scene", times: [0, 1.5, 10], separate: true }, ctx);
    expect(mocks.frames).toEqual([frames]);
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("captures the first frame when no time is given", async () => {
    mocks.frameRate = 24;
    await capture({ id: "scene", separate: true }, ctx);
    expect(mocks.frames).toEqual([[0]]);
  });
});
