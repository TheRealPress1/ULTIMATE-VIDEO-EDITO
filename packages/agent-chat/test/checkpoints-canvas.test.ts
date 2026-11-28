/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What an agent turn on the planning Canvas changes is the project's
// brief.md and canvas.json; Undo takes back exactly those, and leaves alone
// whatever the user did elsewhere since.

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../src/host/checkpoints";

let dir: string;
let project: string;
let store: CheckpointStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cutroom-checkpoint-canvas-"));
  project = join(dir, "project");
  await mkdir(join(project, "notes"), { recursive: true });
  await writeFile(join(project, "index.tsx"), "export default <scene />;\n");
  await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [] }\n');
  store = new CheckpointStore(join(dir, "data"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const text = (path: string) => readFile(join(project, path), "utf8");

/** A turn that writes `files` (path → text). */
async function turn(files: Record<string, string>) {
  const checkpoint = (await store.begin("project", project, "Write a script from this canvas"))!;
  for (const [path, content] of Object.entries(files)) await writeFile(join(project, path), content);
  await store.finish(checkpoint);
  return checkpoint;
}

describe("canvas turns", () => {
  it("covers the root brief.md, and no other markdown", async () => {
    await writeFile(join(project, "brief.md"), "## Goal\n- target: 30 s\n");
    await writeFile(join(project, "notes", "brief.md"), "a nested note");
    const checkpoint = await turn({ "brief.md": "## Goal\n- target: 30 s\n\n## Script\n1. Open on the shoe.\n", "notes/brief.md": "changed", "README.md": "new" });
    const review = (await store.review("project"))!;
    expect(review.changes.map((change) => [change.path, change.kind])).toEqual([["brief.md", "modified"]]);
    await store.restore("project", checkpoint.id, project, "undo");
    expect(await text("brief.md")).toBe("## Goal\n- target: 30 s\n");
    // Not source: left as the turn made them.
    expect(await text("notes/brief.md")).toBe("changed");
    expect(await text("README.md")).toBe("new");
  });

  it("undoes a brief the turn created by removing it", async () => {
    const checkpoint = await turn({ "brief.md": "## Script\n1. Hi.\n" });
    expect((await store.review("project"))?.changes).toEqual([expect.objectContaining({ path: "brief.md", kind: "added" })]);
    await store.restore("project", checkpoint.id, project, "undo");
    await expect(readFile(join(project, "brief.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("undoes the turn's files even after the user changed others since", async () => {
    const checkpoint = await turn({ "brief.md": "## Script\n1. Agent's script.\n" });
    // The user keeps working: a card moved on the Canvas, a title in the editor.
    await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [{ "id": "n_1" }] }\n');
    await writeFile(join(project, "index.tsx"), "export default <scene><text>Mine</text></scene>;\n");
    await store.restore("project", checkpoint.id, project, "undo");
    await expect(readFile(join(project, "brief.md"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await text("canvas.json")).toContain("n_1");
    expect(await text("index.tsx")).toContain("Mine");
    // Redo puts the script back, still around the user's edits.
    await store.restore("project", checkpoint.id, project, "redo");
    expect(await text("brief.md")).toBe("## Script\n1. Agent's script.\n");
    expect(await text("index.tsx")).toContain("Mine");
  });

  it("points to the Canvas's own undo when the user changed canvas.json after the agent did", async () => {
    const checkpoint = await turn({ "canvas.json": '{ "version": 1, "items": [{ "id": "n_agent", "by": "agent" }] }\n' });
    await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [{ "id": "n_agent", "by": "agent" }, { "id": "n_mine" }] }\n');
    await expect(store.restore("project", checkpoint.id, project, "undo")).rejects.toThrow(
      "The Canvas has changed since this agent edit, so Undo was left untouched to preserve your newer edits. Undo the agent's canvas changes with ⌘Z on the Canvas.",
    );
    expect(await text("canvas.json")).toContain("n_mine");
  });

  it("names both when the composition and the Canvas changed since", async () => {
    const checkpoint = await turn({ "canvas.json": '{ "version": 1, "items": [{ "id": "a" }] }\n', "index.tsx": "agent" });
    await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [{ "id": "b" }] }\n');
    await writeFile(join(project, "index.tsx"), "mine");
    await expect(store.restore("project", checkpoint.id, project, "undo")).rejects.toThrow(
      /^The composition has changed since this agent edit\. Undo was left untouched to preserve your newer edits\. Undo the agent's canvas changes with ⌘Z on the Canvas\.$/,
    );
    expect(await text("index.tsx")).toBe("mine");
  });
});
