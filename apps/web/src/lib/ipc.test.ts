/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The bridge's event receivers: one hears each event, the latest, and an
// unregister gives the channel back to the one it covered.

import { describe, expect, it, vi } from "vitest";

import { MAIN_CHANNELS, MAIN_WIRE } from "@desktop/main-channels";

const listeners = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.stubGlobal("window", {
  desktop: {
    platform: "darwin",
    send: () => {},
    on: (channel: string, callback: (payload: unknown) => void) => {
      listeners.set(channel, callback);
      return () => listeners.delete(channel);
    },
    getPathForFile: () => "",
  },
});

const { mainBridge } = await import("./ipc");

const emit = (direction: "undo" | "redo") => listeners.get(MAIN_WIRE.EVENT)?.({ channel: MAIN_CHANNELS.EDITOR_HISTORY, data: { direction } });

describe("MainBridge.handle", () => {
  it("gives an event to the latest receiver only, and the covered one back when it leaves", () => {
    const engine = vi.fn();
    const canvas = vi.fn();
    const stopEngine = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, engine);
    const stopCanvas = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, canvas);
    emit("undo");
    expect(canvas).toHaveBeenCalledOnce();
    expect(engine).not.toHaveBeenCalled();

    stopCanvas();
    emit("redo");
    expect(engine).toHaveBeenCalledWith({ direction: "redo" });
    expect(canvas).toHaveBeenCalledOnce();
    stopEngine();
  });

  it("keeps the newer receiver when the covered one leaves first", () => {
    const engine = vi.fn();
    const canvas = vi.fn();
    const stopEngine = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, engine);
    const stopCanvas = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, canvas);
    stopEngine();
    emit("undo");
    expect(canvas).toHaveBeenCalledOnce();
    stopCanvas();
    emit("undo");
    expect(engine).not.toHaveBeenCalled();
    expect(canvas).toHaveBeenCalledOnce();
  });

  it("treats one function registered twice as two receivers, and an unregister as once", () => {
    const shared = vi.fn();
    const other = vi.fn();
    const first = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, shared);
    const middle = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, other);
    const second = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, shared);
    second();
    second();
    emit("undo");
    expect(other).toHaveBeenCalledOnce();
    middle();
    emit("undo");
    expect(shared).toHaveBeenCalledOnce();
    first();
    emit("undo");
    expect(shared).toHaveBeenCalledOnce();
  });

  it("keeps channels apart", () => {
    const history = vi.fn();
    const changed = vi.fn();
    const stopHistory = mainBridge.handle(MAIN_CHANNELS.EDITOR_HISTORY, history);
    const stopChanged = mainBridge.handle(MAIN_CHANNELS.PROJECTS_CHANGED, changed);
    listeners.get(MAIN_WIRE.EVENT)?.({ channel: MAIN_CHANNELS.PROJECTS_CHANGED, data: { dir: "/p", path: "index.tsx" } });
    expect(changed).toHaveBeenCalledWith({ dir: "/p", path: "index.tsx" });
    expect(history).not.toHaveBeenCalled();
    stopHistory();
    stopChanged();
  });
});
