/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The CanvasView (see ./types): this window's way of looking at a canvas.
// The camera is a view preference, so it lives in the app's settings per
// project rather than in canvas.json, where every pan would be a write, a
// diff for the agent and a checkpoint change.

import { createSelector, createSignal, getOwner, onCleanup } from "solid-js";

import { store } from "@/init";

import type { CanvasCamera, CanvasPlaying, CanvasTool, CanvasView } from "./types";

/** The zoom range (10% to 400%), shared with the camera math (canvas-camera.ts). */
export const CANVAS_ZOOM_MIN = 0.1;
export const CANVAS_ZOOM_MAX = 4;

/** How long the camera rests before it is remembered: a pan is dozens of moves a second. */
const CAMERA_SAVE_DELAY = 400;

const DEFAULT_CAMERA: CanvasCamera = { x: 0, y: 0, zoom: 1 };

const clampZoom = (zoom: number) => Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, zoom));

/** A stored camera, or the default for anything that is not one (an older format, a hand edit). */
export function readCamera(value: unknown): CanvasCamera {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_CAMERA };
  const { x, y, zoom } = value as Record<string, unknown>;
  if (![x, y, zoom].every((part) => typeof part === "number" && Number.isFinite(part)) || (zoom as number) <= 0) return { ...DEFAULT_CAMERA };
  return { x: x as number, y: y as number, zoom: clampZoom(zoom as number) };
}

/** The setting a project's camera is kept under. */
export const cameraKey = (projectId: string) => `projectCanvas.camera.${projectId}`;

export function createCanvasView(projectId: string): CanvasView {
  const stored = store.define<CanvasCamera>(cameraKey(projectId), DEFAULT_CAMERA, readCamera);
  const [camera, setCameraValue] = createSignal<CanvasCamera>(readCamera(stored.value));
  const [selection, setSelectionValue] = createSignal<ReadonlySet<string>>(new Set());
  const isSelected = createSelector<ReadonlySet<string>, string>(selection, (id, ids) => ids.has(id));
  const [tool, setTool] = createSignal<CanvasTool>("select");
  const [playing, setPlaying] = createSignal<CanvasPlaying | null>(null);
  const [editing, setEditing] = createSignal<string | null>(null);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    clearTimeout(timer);
    timer = undefined;
    stored.value = camera();
  };

  const view: CanvasView = {
    selection,
    isSelected,
    setSelection: (ids) => setSelectionValue(new Set(ids)),

    camera,
    setCamera(next) {
      const value = readCamera({ ...next, zoom: clampZoom(next.zoom) });
      const previous = camera();
      if (value.x === previous.x && value.y === previous.y && value.zoom === previous.zoom) return;
      setCameraValue(value);
      clearTimeout(timer);
      timer = setTimeout(remember, CAMERA_SAVE_DELAY);
    },

    tool,
    setTool: (next) => setTool(() => next),
    playing,
    setPlaying: (next) => setPlaying(() => next),
    editing,
    setEditing: (next) => setEditing(() => next),

    dispose() {
      if (timer !== undefined) remember();
    },
  };

  if (getOwner()) onCleanup(() => view.dispose());
  return view;
}
