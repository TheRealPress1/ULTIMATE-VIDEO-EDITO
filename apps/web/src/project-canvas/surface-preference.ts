/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which page a project opens on: its planning Canvas or the editor. Home's
// recents, the projects view and the Projects flyout open the surface it was
// last used on; a row in the projects sidebar always opens the Canvas.
// Projects from before the Canvas have no answer stored and open in the
// editor, as they always did; projects made from the sidebar start on the
// Canvas. The `open` tool always goes to the editor and leaves this alone.

import { projectRoute } from "@/hooks/use-project-route";
import { store } from "@/init";

export type ProjectSurface = "canvas" | "edit";

/** The setting a project's surface is kept under: by id, which survives renames and moves. */
export const surfaceKey = (projectId: string): string => `projectSurface.${projectId}`;

/** Route for the project `id`'s Canvas (see `/canvas/*ref` in app.tsx). */
export const canvasRoute = (id: string): string => `/canvas/${encodeURIComponent(id)}`;

/** Route for the project `id` on `surface`. */
export const surfaceRoute = (id: string, surface: ProjectSurface): string =>
  surface === "canvas" ? canvasRoute(id) : projectRoute(id);

/** A stored surface, or null for anything else (nothing stored, a hand edit, an older format). */
export function readSurface(value: unknown): ProjectSurface | null {
  return value === "canvas" || value === "edit" ? value : null;
}

/** What the preference is kept in: the app's settings, or a fake in tests. */
export type SurfaceStorage = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
};

export function createSurfacePreference(storage: SurfaceStorage) {
  return {
    /** The surface `projectId` was last used on; the editor when none is known. */
    get(projectId: string): ProjectSurface {
      if (!projectId) return "edit";
      return readSurface(storage.get(surfaceKey(projectId))) ?? "edit";
    },
    set(projectId: string, surface: ProjectSurface): void {
      // A folder that predates ids has none until it is opened; nothing to key on yet.
      if (!projectId) return;
      if (readSurface(storage.get(surfaceKey(projectId))) === surface) return;
      storage.set(surfaceKey(projectId), surface);
    },
  };
}

// The settings' get and set rather than `define`: `define` writes its default
// for every key it is asked about, and "nothing stored" is an answer here
// (a project from before the Canvas).
const preference = createSurfacePreference({
  get: (key) => store.get(key),
  set: (key, value) => store.set(key, value),
});

/** The surface the project `projectId` was last used on. */
export const projectSurface = (projectId: string): ProjectSurface => preference.get(projectId);

/** Remembers that the project `projectId` is being used on `surface`. */
export const setProjectSurface = (projectId: string, surface: ProjectSurface): void => preference.set(projectId, surface);

/**
 * Where opening the project `id` goes: `destination` when the caller names
 * one (the sidebar's "Open canvas"), else the surface it was last used on.
 */
export const openProjectRoute = (id: string, destination?: ProjectSurface): string =>
  surfaceRoute(id, destination ?? projectSurface(id));
