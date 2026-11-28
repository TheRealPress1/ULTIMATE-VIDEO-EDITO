/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// ⌘K over the Canvas: the editor's commands are left out, so Delete, Undo
// or Play or pause are not run on a timeline out of sight.

import { describe, expect, it } from "vitest";

import { isOffered } from "./palette-data";

import type { Section } from "@/context/commands";

/** The sections whose commands act on the editor: the selection, the timeline, the playhead, the library. */
const EDITOR: Section[] = ["Media", "Generate", "Assets", "Export", "Timeline", "Object", "Tools", "Edit"];

const command = (group: Section, extra: { palette?: false; available?: () => boolean } = {}) => ({ group, ...extra });

describe("the commands the palette offers", () => {
  it("offers every section's commands while nothing covers the editor", () => {
    for (const group of [...EDITOR, "File", "View"] as const) expect(isOffered(command(group), false)).toBe(true);
  });

  it("leaves out the editor's sections while the Canvas covers it", () => {
    for (const group of EDITOR) expect(isOffered(command(group), true)).toBe(false);
  });

  it("keeps the app's and the project folder's (reload, feedback, the projects sidebar, Show in Finder)", () => {
    expect(isOffered(command("View"), true)).toBe(true);
    expect(isOffered(command("File"), true)).toBe(true);
  });

  it("leaves out one of those that says it is not available", () => {
    expect(isOffered(command("View", { available: () => false }), true)).toBe(false);
    expect(isOffered(command("View", { available: () => false }), false)).toBe(false);
  });

  it("never lists one kept out of the palette", () => {
    expect(isOffered(command("View", { palette: false }), false)).toBe(false);
    expect(isOffered(command("View", { palette: false }), true)).toBe(false);
  });
});
