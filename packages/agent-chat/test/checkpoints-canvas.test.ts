/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An agent turn's Undo covers the project's brief.md, as best it can, and
// never canvas.json: the user keeps working on the Canvas while the agent
// runs, and the Canvas undoes the agent's changes there itself (⌘Z).

import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
const checkpointPath = () => join(dir, "data", "source-checkpoints", `${createHash("sha256").update("project").digest("hex")}.json`);
const fileData = (content: string) => ({ data: Buffer.from(content).toString("base64"), mode: 0o644 });
const OVERSIZED = "x".repeat(2 * 1024 * 1024 + 1);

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

  it("never takes back the user's Canvas edits made while the agent worked", async () => {
    const checkpoint = (await store.begin("project", project, "Find the strongest moments"))!;
    // The page saves the user's notes mid-turn; the agent's canvas_edit lands in the same file.
    await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [{ "id": "n_mine" }, { "id": "s_agent", "by": "agent" }] }\n');
    await writeFile(join(project, "index.tsx"), "export default <scene><text>Agent</text></scene>;\n");
    await store.finish(checkpoint);
    expect((await store.review("project"))?.changes.map((change) => change.path)).toEqual(["index.tsx"]);
    await store.restore("project", checkpoint.id, project, "undo");
    expect(await text("index.tsx")).toBe("export default <scene />;\n");
    expect(await text("canvas.json")).toContain("n_mine");
  });

  it("keeps the last real Undo through a question asked while the user arranged the Canvas", async () => {
    const edit = await turn({ "index.tsx": "agent" });
    await turn({ "canvas.json": '{ "version": 1, "items": [{ "id": "n_moved", "x": 400 }] }\n' });
    expect((await store.review("project"))?.id).toBe(edit.id);
    await store.restore("project", edit.id, project, "undo");
    expect(await text("index.tsx")).toBe("export default <scene />;\n");
    expect(await text("canvas.json")).toContain("n_moved");
  });

  it("leaves a large canvas.json out instead of refusing the turn", async () => {
    await writeFile(join(project, "canvas.json"), OVERSIZED);
    const checkpoint = await turn({ "index.tsx": "agent" });
    await store.restore("project", checkpoint.id, project, "undo");
    expect(await text("index.tsx")).toBe("export default <scene />;\n");
  });

  it("ignores canvas.json in a checkpoint saved before it was left out", async () => {
    await writeFile(join(project, "canvas.json"), '{ "version": 1, "items": [{ "id": "n_later" }] }\n');
    const id = "older";
    await mkdir(join(dir, "data", "source-checkpoints"), { recursive: true });
    await writeFile(checkpointPath(), JSON.stringify({
      id, projectId: "project", cwd: project, prompt: "Older turn", createdAt: 1, undone: false,
      before: { "index.tsx": fileData("before"), "canvas.json": fileData('{ "version": 1, "items": [] }\n') },
      after: { "index.tsx": fileData("export default <scene />;\n"), "canvas.json": fileData('{ "version": 1, "items": [{ "id": "n_agent" }] }\n') },
    }));
    expect((await store.review("project"))?.changes.map((change) => change.path)).toEqual(["index.tsx"]);
    await store.restore("project", id, project, "undo");
    expect(await text("index.tsx")).toBe("before");
    expect(await text("canvas.json")).toContain("n_later");
  });

  it("works around a linked brief.md, leaving it out of Undo", async () => {
    await writeFile(join(dir, "notes-app-script.md"), "## Script\n");
    await symlink(join(dir, "notes-app-script.md"), join(project, "brief.md"));
    const checkpoint = await turn({ "index.tsx": "agent" });
    expect((await store.review("project"))?.changes.map((change) => change.path)).toEqual(["index.tsx"]);
    await store.restore("project", checkpoint.id, project, "undo");
    expect(await text("index.tsx")).toBe("export default <scene />;\n");
    expect(await text("brief.md")).toBe("## Script\n");
  });

  it("keeps an oversized brief out of both sides, so Undo never deletes the one the agent trimmed", async () => {
    await writeFile(join(project, "brief.md"), OVERSIZED);
    const checkpoint = await turn({ "brief.md": "## Script\n1. Trimmed.\n", "index.tsx": "agent" });
    expect((await store.review("project"))?.changes.map((change) => change.path)).toEqual(["index.tsx"]);
    await store.restore("project", checkpoint.id, project, "undo");
    expect(await text("brief.md")).toBe("## Script\n1. Trimmed.\n");
  });

  it("keeps it out after a restart too, when the turn's end is recovered", async () => {
    await writeFile(join(project, "brief.md"), OVERSIZED);
    const interrupted = (await store.begin("project", project, "Interrupted"))!;
    await writeFile(join(project, "brief.md"), "## Script\n1. Trimmed.\n");
    await writeFile(join(project, "index.tsx"), "agent");
    store = new CheckpointStore(join(dir, "data"));
    await store.recover("project", project);
    expect(await store.review("project")).toMatchObject({ id: interrupted.id, recovered: true, changes: [expect.objectContaining({ path: "index.tsx" })] });
    expect((await store.review("project"))?.changes).toHaveLength(1);
  });
});
