/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Pan and zoom for the Canvas page, so it feels like the Board under the
// same hands: the constants and the maths are the Board's
// (engine/camera-controller.tsx and the runtime's actions/camera.ts), copied
// rather than imported because those drive the engine's world and write the
// camera into the composition. Pure: a camera in, a camera out.
//
// A camera maps the canvas to the screen as screen = world × zoom + (x, y),
// in CSS pixels relative to the surface's top-left corner.

import type { CanvasPoint, CanvasRect } from "@diffusionstudio/dapi";
import type { CanvasCamera } from "./types";

// Here rather than in canvas-view.ts, which reads the app's settings (and so
// localStorage) when it loads: this module stays plain for its tests.
/** The zoom range (10% to 400%), shared with the view (canvas-view.ts). */
export const CANVAS_ZOOM_MIN = 0.1;
export const CANVAS_ZOOM_MAX = 4;

/** deltaY is in lines (deltaMode 1) or pages (deltaMode 2) on some devices. */
export const DELTA_MODE_SCALE = [1, 16, 600] as const;

/** Caps a single wheel notch so a coarse mouse wheel doesn't jump zoom levels. */
export const MAX_ZOOM_DELTA = 50;

/** Wheel pixels → zoom exponent. Higher = faster ctrl/pinch zoom. */
export const ZOOM_SENSITIVITY = 0.01;

/** ⌘= and ⌘- zoom by this factor around the middle of the view. */
export const ZOOM_STEP = 1.25;

/** Breathing room, in CSS pixels, left around what a fit frames. */
export const FIT_PADDING = 80;

/** The dot grid's spacing at 100%, in canvas units. */
export const GRID_SPACING = 24;

/** The closest the grid's dots come on screen before every other one is dropped. */
const GRID_MIN_SCREEN = 12;

export type Viewport = { width: number; height: number };

/** The parts of a WheelEvent the camera reads. */
export type WheelInput = { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean };

export const clampZoom = (zoom: number): number => Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, zoom));

export const screenToWorld = (camera: CanvasCamera, x: number, y: number): CanvasPoint => ({ x: (x - camera.x) / camera.zoom, y: (y - camera.y) / camera.zoom });

export const worldToScreen = (camera: CanvasCamera, x: number, y: number): CanvasPoint => ({ x: x * camera.zoom + camera.x, y: y * camera.zoom + camera.y });

/** Scrolls the view by a screen delta, as a wheel or trackpad does: the content moves against it. */
export const panBy = (camera: CanvasCamera, dx: number, dy: number): CanvasCamera => ({ ...camera, x: camera.x - dx, y: camera.y - dy });

/**
 * Zooms by `factor` keeping the canvas point under (x, y) on screen pinned
 * there. The factor is resolved against the clamped zoom, so zooming past a
 * limit stops instead of drifting the pinned point.
 */
export function zoomAt(camera: CanvasCamera, x: number, y: number, factor: number): CanvasCamera {
  if (!(camera.zoom > 0) || !Number.isFinite(factor) || factor <= 0) return camera;
  const zoom = clampZoom(camera.zoom * factor);
  if (zoom === camera.zoom) return camera;
  const anchor = screenToWorld(camera, x, y);
  return { zoom, x: x - anchor.x * zoom, y: y - anchor.y * zoom };
}

/**
 * What a wheel event does: with ⌘ or ctrl held (a trackpad pinch arrives as
 * ctrl+wheel) it zooms at the pointer, otherwise it pans, both directions at
 * once for a two-finger scroll.
 */
export function applyWheel(camera: CanvasCamera, event: WheelInput, pointer: CanvasPoint): CanvasCamera {
  const scale = DELTA_MODE_SCALE[event.deltaMode as 0 | 1 | 2] ?? 1;
  if (event.ctrlKey || event.metaKey) {
    const dy = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, event.deltaY * scale));
    return zoomAt(camera, pointer.x, pointer.y, Math.exp(-dy * ZOOM_SENSITIVITY));
  }
  return panBy(camera, event.deltaX * scale, event.deltaY * scale);
}

/**
 * A drag pan: the camera as it was when the drag began, moved by how far the
 * pointer went since. Absolute rather than per-move deltas, so a long drag
 * can't accumulate rounding error.
 */
export const dragPan = (start: CanvasCamera, from: CanvasPoint, to: CanvasPoint): CanvasCamera => ({ ...start, x: start.x + (to.x - from.x), y: start.y + (to.y - from.y) });

/** ⌘= (1) and ⌘- (-1): one ZOOM_STEP around the middle of the view. */
export const zoomStep = (camera: CanvasCamera, viewport: Viewport, direction: 1 | -1): CanvasCamera =>
  zoomAt(camera, viewport.width / 2, viewport.height / 2, direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP);

/** An absolute zoom (1 = 100%) around the middle of the view. */
export const zoomTo = (camera: CanvasCamera, viewport: Viewport, zoom: number): CanvasCamera =>
  zoomAt(camera, viewport.width / 2, viewport.height / 2, zoom / camera.zoom);

/**
 * The camera that frames `rect`: centred, scaled to fit inside the view with
 * `padding` to spare, and never past `maxZoom` (100%, as the Board: framing a
 * small card brings it into view, it does not magnify it). Null when nothing
 * can fit (an empty rect, a view smaller than its padding).
 */
export function fitRect(rect: CanvasRect, viewport: Viewport, options: { padding?: number; maxZoom?: number } = {}): CanvasCamera | null {
  const padding = options.padding ?? FIT_PADDING;
  const width = viewport.width - padding * 2;
  const height = viewport.height - padding * 2;
  if (width <= 0 || height <= 0 || !(rect.w >= 0) || !(rect.h >= 0)) return null;
  const fit = Math.min(rect.w > 0 ? width / rect.w : Infinity, rect.h > 0 ? height / rect.h : Infinity);
  const zoom = clampZoom(Math.min(fit, options.maxZoom ?? 1));
  return {
    zoom,
    x: viewport.width / 2 - (rect.x + rect.w / 2) * zoom,
    y: viewport.height / 2 - (rect.y + rect.h / 2) * zoom,
  };
}

/** The part of the canvas the view shows, in canvas units. */
export function visibleRect(camera: CanvasCamera, viewport: Viewport): CanvasRect {
  const topLeft = screenToWorld(camera, 0, 0);
  return { x: topLeft.x, y: topLeft.y, w: viewport.width / camera.zoom, h: viewport.height / camera.zoom };
}

/** `rect` grown by `fraction` of its size on every side: what is about to scroll into view. */
export const grownRect = (rect: CanvasRect, fraction: number): CanvasRect => ({
  x: rect.x - rect.w * fraction,
  y: rect.y - rect.h * fraction,
  w: rect.w * (1 + 2 * fraction),
  h: rect.h * (1 + 2 * fraction),
});

/**
 * The dot grid at this zoom: the spacing between dots on screen and the
 * offset that keeps them fixed to the canvas as it pans. Zoomed far out,
 * every other dot goes (doubling the spacing) so the grid never turns to
 * grey noise.
 */
export function gridFor(camera: CanvasCamera): { spacing: number; x: number; y: number } {
  let spacing = GRID_SPACING * camera.zoom;
  while (spacing < GRID_MIN_SCREEN) spacing *= 2;
  const mod = (value: number) => ((value % spacing) + spacing) % spacing;
  return { spacing, x: mod(camera.x), y: mod(camera.y) };
}

/** The zoom as the toolbar shows it: "100%", "12%", "400%". */
export const zoomLabel = (zoom: number): string => `${Math.round(zoom * 100)}%`;

/** Whether two cameras are the same view (a Space tap that moved nothing). */
export const sameCamera = (a: CanvasCamera, b: CanvasCamera): boolean => a.x === b.x && a.y === b.y && a.zoom === b.zoom;
