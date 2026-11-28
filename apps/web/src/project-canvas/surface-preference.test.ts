/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A project opens where it was last used: older projects in the editor, the
// ones made from the sidebar on the Canvas, and nothing stored for a project
// until it has an answer of its own.

import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/init", () => ({
  store: {
    get: (key: string) => (settings.has(key) ? settings.get(key) : null),
    set: (key: string, value: unknown) => settings.set(key, value),
  },
}));
// The router does not load under node; the editor's route as use-project-route.ts builds it.
vi.mock("@/hooks/use-project-route", () => ({ projectRoute: (id: string) => `/projects/${encodeURIComponent(id)}` }));

import {
  canvasRoute,
  createSurfacePreference,
  openProjectRoute,
  projectSurface,
  readSurface,
  setProjectSurface,
  surfaceKey,
  surfaceRoute,
} from "./surface-preference";

beforeEach(() => settings.clear());

describe("readSurface", () => {
  it("knows the two surfaces and nothing else", () => {
    expect(readSurface("canvas")).toBe("canvas");
    expect(readSurface("edit")).toBe("edit");
    for (const value of ["board", "", null, undefined, 1, { surface: "canvas" }]) expect(readSurface(value)).toBeNull();
  });
});

describe("routes", () => {
  it("puts the id in the canvas route, encoded", () => {
    expect(canvasRoute("p_1")).toBe("/canvas/p_1");
    expect(canvasRoute("a b/c")).toBe("/canvas/a%20b%2Fc");
  });

  it("sends the editor surface to the editor's route", () => {
    expect(surfaceRoute("p_1", "edit")).toBe("/projects/p_1");
    expect(surfaceRoute("p_1", "canvas")).toBe("/canvas/p_1");
  });
});

describe("the preference", () => {
  it("opens a project with nothing stored in the editor, and stores nothing for asking", () => {
    expect(projectSurface("old")).toBe("edit");
    expect(openProjectRoute("old")).toBe("/projects/old");
    expect(settings.size).toBe(0);
  });

  it("remembers the last surface per project", () => {
    setProjectSurface("new", "canvas");
    expect(projectSurface("new")).toBe("canvas");
    expect(openProjectRoute("new")).toBe("/canvas/new");
    expect(projectSurface("other")).toBe("edit");

    setProjectSurface("new", "edit");
    expect(openProjectRoute("new")).toBe("/projects/new");
    expect(settings.get(surfaceKey("new"))).toBe("edit");
  });

  it("goes where the caller says when it names a destination", () => {
    setProjectSurface("p", "canvas");
    expect(openProjectRoute("p", "edit")).toBe("/projects/p");
    setProjectSurface("p", "edit");
    expect(openProjectRoute("p", "canvas")).toBe("/canvas/p");
  });

  it("reads a damaged value as the editor", () => {
    settings.set(surfaceKey("p"), "board");
    expect(projectSurface("p")).toBe("edit");
  });

  it("keeps nothing for a project without an id", () => {
    setProjectSurface("", "canvas");
    expect(settings.size).toBe(0);
    expect(projectSurface("")).toBe("edit");
  });

  it("writes only when the surface changes", () => {
    const set = vi.fn();
    const stored = new Map<string, unknown>([[surfaceKey("p"), "canvas"]]);
    const preference = createSurfacePreference({ get: (key) => stored.get(key), set });
    preference.set("p", "canvas");
    expect(set).not.toHaveBeenCalled();
    preference.set("p", "edit");
    expect(set).toHaveBeenCalledWith(surfaceKey("p"), "edit");
  });
});
