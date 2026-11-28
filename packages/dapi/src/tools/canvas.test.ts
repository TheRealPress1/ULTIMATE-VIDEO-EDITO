/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { catalog } from "../catalog";
import { toolJsonSchemas } from "../json-schema";
import { CANVAS_EDIT_MAX_ACTIONS, CanvasReadItem, canvasEdit, canvasRead } from "./canvas";

const project = "/projects/nike-ad";
const revision = "a".repeat(40);

/** Every key anywhere in a JSON Schema's properties, nested ones included. */
function propertyNames(schema: unknown, names = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const entry of schema) propertyNames(entry, names);
  else if (schema && typeof schema === "object") {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && value && typeof value === "object") for (const name of Object.keys(value)) names.add(name);
      propertyNames(value, names);
    }
  }
  return names;
}

describe("canvas tools", () => {
  it("sit with the project loop, right after context, and run in main so they work with no editor mounted", () => {
    const names = catalog.map((tool) => tool.name);
    expect(names.indexOf("canvas_read")).toBe(names.indexOf("context") + 1);
    expect(names.indexOf("canvas_edit")).toBe(names.indexOf("canvas_read") + 1);
    expect(canvasRead.environment).toBe("main");
    expect(canvasEdit.environment).toBe("main");
  });

  it("say which canvas they mean, since the docs also call the stage a canvas", () => {
    expect(canvasRead.description).toContain("canvas.json");
    expect(canvasRead.description).toMatch(/not the stage, the scene canvas or the Board/);
    expect(canvasEdit.description).toMatch(/never your own file tools/);
    expect(canvasEdit.description).toMatch(/never the user's items unless they asked/);
  });

  it("name no field output, folder or dir, which the write policy would judge as a place on disk", () => {
    for (const tool of [canvasRead, canvasEdit]) {
      const names = propertyNames(toolJsonSchemas(tool).inputSchema);
      for (const banned of ["output", "folder", "dir"]) expect(names.has(banned), `${tool.name}: ${banned}`).toBe(false);
    }
  });

  it("needs the project, never the open one by default, and bounds the item count", () => {
    expect(canvasRead.input.parse({ project })).toEqual({ project, limit: 500 });
    expect(canvasRead.input.safeParse({}).success).toBe(false);
    expect(canvasRead.description).toMatch(/Always pass project, the folder this chat works in/);
    expect(canvasRead.description).not.toMatch(/Default: the project open/);
    expect(canvasRead.input.safeParse({ project, types: ["note", "file"], section: "s_1" }).success).toBe(true);
    expect(canvasRead.input.safeParse({ project, types: ["video"] }).success).toBe(false);
    expect(canvasRead.input.safeParse({ project, limit: 0 }).success).toBe(false);
  });

  it("takes every action the Canvas supports", () => {
    const actions = [
      { action: "add_note", text: "Open on the shoe", color: "yellow", near: "f_1" },
      { action: "update_note", id: "n_1", text: "Open on the laces" },
      { action: "add_section", title: "Moments", around: ["f_1", "f_2"] },
      { action: "add_link", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", section: "s_1" },
      { action: "add_file", path: "/Volumes/Shoot/A001.mov", name: "The jump", in: 12.5, out: 18, section: "s_1" },
      { action: "move", id: "n_1", x: 100, y: -40 },
      { action: "move", id: "n_2", section: "s_1" },
      { action: "resize", id: "n_1", w: 320, h: 200 },
      { action: "set_color", id: "s_1", color: "blue" },
      { action: "remove", id: "n_3", force: true },
    ];
    const parsed = canvasEdit.input.safeParse({ project, revision, actions });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("refuses unsafe links, half moves, empty updates and moments that end before they start", () => {
    const bad = (action: Record<string, unknown>) => canvasEdit.input.safeParse({ project, revision, actions: [action] }).success;
    expect(bad({ action: "add_link", url: "javascript:alert(1)" })).toBe(false);
    expect(bad({ action: "add_link", url: "file:///Users/me/x.command" })).toBe(false);
    expect(bad({ action: "add_link", url: "https://user:secret@example.com/" })).toBe(false);
    expect(bad({ action: "move", id: "n_1", x: 10 })).toBe(false);
    expect(bad({ action: "move", id: "n_1", x: 10, y: 10, near: "n_2" })).toBe(false);
    expect(bad({ action: "move", id: "n_1" })).toBe(false);
    expect(bad({ action: "update_note", id: "n_1" })).toBe(false);
    expect(bad({ action: "add_file", path: "/a.mov", in: 5, out: 5 })).toBe(false);
    expect(bad({ action: "add_section", title: "S", around: ["n_1"], at: { x: 0, y: 0 } })).toBe(false);
    expect(bad({ action: "set_color", id: "n_1", color: "orange" })).toBe(false);
    expect(bad({ action: "resize", id: "n_1", w: 0, h: 10 })).toBe(false);
    expect(bad({ action: "delete", id: "n_1" })).toBe(false);
  });

  it("needs the project and a well-formed revision, and caps the actions per call", () => {
    const note = { action: "add_note", text: "hi" };
    expect(canvasEdit.input.safeParse({ actions: [note] }).success).toBe(false);
    expect(canvasEdit.input.safeParse({ project, actions: [note] }).success).toBe(true);
    expect(canvasEdit.input.safeParse({ project, revision: null, actions: [note] }).success).toBe(true);
    expect(canvasEdit.input.safeParse({ project, revision: "v2", actions: [note] }).success).toBe(false);
    expect(canvasEdit.input.safeParse({ project, actions: [] }).success).toBe(false);
    expect(canvasEdit.input.safeParse({ project, actions: Array(CANVAS_EDIT_MAX_ACTIONS + 1).fill(note) }).success).toBe(false);
  });

  it("returns stored items with where they are, keeping fields it does not know", () => {
    const item = { id: "f_1", type: "file", x: 0, y: 0, w: 320, h: 180, path: "footage/a.mov", kind: "video", by: "agent", section: null, resolvedPath: `${project}/footage/a.mov`, exists: true, future: 1 };
    expect(CanvasReadItem.parse(item)).toMatchObject({ future: 1, resolvedPath: `${project}/footage/a.mov` });
    expect(CanvasReadItem.safeParse({ ...item, exists: null }).success).toBe(true);
    expect(CanvasReadItem.safeParse({ id: "l_1", type: "link", x: 0, y: 0, w: 1, h: 1, url: "ftp://x", section: null }).success).toBe(false);
    expect(() => z.toJSONSchema(canvasRead.output)).not.toThrow();
    expect(() => z.toJSONSchema(canvasEdit.input, { io: "input" })).not.toThrow();
  });
});
