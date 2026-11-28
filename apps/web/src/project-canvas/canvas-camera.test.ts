/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import {
  applyWheel,
  clampZoom,
  dragPan,
  fitRect,
  gridFor,
  grownRect,
  panBy,
  sameCamera,
  screenToWorld,
  visibleRect,
  worldToScreen,
  zoomAt,
  zoomLabel,
  zoomStep,
  zoomTo,
} from "./canvas-camera";
import { CANVAS_ZOOM_MAX, CANVAS_ZOOM_MIN } from "./canvas-camera";

const at = (x: number, y: number, zoom: number) => ({ x, y, zoom });
const wheel = (deltaY: number, fields: Partial<{ deltaX: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean }> = {}) => ({
  deltaX: 0,
  deltaY,
  deltaMode: 0,
  ctrlKey: false,
  metaKey: false,
  ...fields,
});
const view = { width: 1000, height: 600 };

describe("canvas camera", () => {
  it("maps between the screen and the canvas both ways", () => {
    const camera = at(100, -50, 2);
    expect(worldToScreen(camera, 10, 20)).toEqual({ x: 120, y: -10 });
    expect(screenToWorld(camera, 120, -10)).toEqual({ x: 10, y: 20 });
  });

  it("pans against a plain wheel, both axes at once, in pixels whatever the delta mode", () => {
    expect(applyWheel(at(0, 0, 1), wheel(30, { deltaX: -10 }), { x: 0, y: 0 })).toEqual(at(10, -30, 1));
    // Lines are 16 px, pages 600 px, as on the Board.
    expect(applyWheel(at(0, 0, 1), wheel(2, { deltaMode: 1 }), { x: 0, y: 0 })).toEqual(at(0, -32, 1));
    expect(applyWheel(at(0, 0, 1), wheel(1, { deltaMode: 2 }), { x: 0, y: 0 })).toEqual(at(0, -600, 1));
    // Panning never zooms.
    expect(panBy(at(5, 5, 0.5), 5, -5)).toEqual(at(0, 10, 0.5));
  });

  it("zooms at the pointer with ⌘ or a pinch, keeping the point under it pinned", () => {
    const pointer = { x: 300, y: 200 };
    const before = at(40, -20, 1);
    const under = screenToWorld(before, pointer.x, pointer.y);
    for (const fields of [{ ctrlKey: true }, { metaKey: true }]) {
      const after = applyWheel(before, wheel(-20, fields), pointer);
      expect(after.zoom).toBeCloseTo(Math.exp(0.2));
      const pinned = worldToScreen(after, under.x, under.y);
      expect(pinned.x).toBeCloseTo(pointer.x);
      expect(pinned.y).toBeCloseTo(pointer.y);
    }
  });

  it("caps one wheel notch at 50 px of zoom", () => {
    const coarse = applyWheel(at(0, 0, 1), wheel(-400, { ctrlKey: true }), { x: 0, y: 0 });
    expect(coarse.zoom).toBeCloseTo(Math.exp(0.5));
    const lines = applyWheel(at(0, 0, 1), wheel(10, { ctrlKey: true, deltaMode: 1 }), { x: 0, y: 0 });
    expect(lines.zoom).toBeCloseTo(Math.exp(-0.5));
  });

  it("stops at the zoom limits without drifting the pinned point", () => {
    const top = at(10, 10, CANVAS_ZOOM_MAX);
    expect(zoomAt(top, 500, 300, 2)).toBe(top);
    const near = at(0, 0, CANVAS_ZOOM_MAX / 1.1);
    const clamped = zoomAt(near, 100, 100, 2);
    expect(clamped.zoom).toBe(CANVAS_ZOOM_MAX);
    const pinned = worldToScreen(clamped, ...(Object.values(screenToWorld(near, 100, 100)) as [number, number]));
    expect(pinned.x).toBeCloseTo(100);
    expect(pinned.y).toBeCloseTo(100);
    expect(clampZoom(0)).toBe(CANVAS_ZOOM_MIN);
    expect(zoomAt(at(0, 0, 1), 0, 0, Number.NaN)).toEqual(at(0, 0, 1));
  });

  it("steps by 1.25 around the middle of the view and goes to an absolute zoom", () => {
    const camera = at(0, 0, 1);
    const middle = screenToWorld(camera, 500, 300);
    const zoomed = zoomStep(camera, view, 1);
    expect(zoomed.zoom).toBeCloseTo(1.25);
    expect(worldToScreen(zoomed, middle.x, middle.y).x).toBeCloseTo(500);
    expect(zoomStep(zoomed, view, -1).zoom).toBeCloseTo(1);
    expect(zoomTo(at(30, 40, 0.37), view, 1).zoom).toBeCloseTo(1);
  });

  it("drags from where the drag began, not move by move", () => {
    const start = at(10, 20, 2);
    expect(dragPan(start, { x: 100, y: 100 }, { x: 130, y: 90 })).toEqual(at(40, 10, 2));
  });

  it("fits a rect with 80 px to spare, centred, never past 100%", () => {
    const fit = fitRect({ x: 0, y: 0, w: 2000, h: 500 }, view)!;
    expect(fit.zoom).toBeCloseTo((1000 - 160) / 2000);
    const centre = worldToScreen(fit, 1000, 250);
    expect(centre.x).toBeCloseTo(500);
    expect(centre.y).toBeCloseTo(300);
    // A small card comes into view at 100%, not magnified.
    expect(fitRect({ x: 50, y: 50, w: 100, h: 80 }, view)!.zoom).toBe(1);
    expect(fitRect({ x: 0, y: 0, w: 10, h: 10 }, { width: 100, height: 100 })).toBeNull();
    // A line (one axis empty) fits by its other axis.
    expect(fitRect({ x: 0, y: 0, w: 4000, h: 0 }, view)!.zoom).toBeCloseTo(840 / 4000);
  });

  it("knows what part of the canvas is on screen", () => {
    expect(visibleRect(at(-200, -100, 2), view)).toEqual({ x: 100, y: 50, w: 500, h: 300 });
    expect(grownRect({ x: 0, y: 0, w: 100, h: 50 }, 0.5)).toEqual({ x: -50, y: -25, w: 200, h: 100 });
  });

  it("spaces the grid with the zoom, dropping dots that would crowd, fixed to the canvas", () => {
    expect(gridFor(at(0, 0, 1)).spacing).toBe(24);
    expect(gridFor(at(0, 0, 2)).spacing).toBe(48);
    // 24 × 0.25 = 6 px is too close: doubled to 12; 24 × 0.2 = 4.8 doubled twice.
    expect(gridFor(at(0, 0, 0.25)).spacing).toBe(12);
    expect(gridFor(at(0, 0, 0.2)).spacing).toBeCloseTo(19.2);
    expect(gridFor(at(0, 0, 0.1)).spacing).toBeGreaterThanOrEqual(12);
    expect(gridFor(at(-30, 50, 1))).toEqual({ spacing: 24, x: 18, y: 2 });
  });

  it("labels the zoom and compares views", () => {
    expect(zoomLabel(1)).toBe("100%");
    expect(zoomLabel(0.123)).toBe("12%");
    expect(sameCamera(at(1, 2, 3), at(1, 2, 3))).toBe(true);
    expect(sameCamera(at(1, 2, 3), at(1, 2, 2))).toBe(false);
  });
});
