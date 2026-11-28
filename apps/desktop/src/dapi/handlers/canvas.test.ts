/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toolByName } from "@diffusionstudio/dapi";
import { writeFileAtomic } from "../../atomic";
import { CanvasFiles, canvasDigest } from "../../canvas-file";
import { canvasReadPolicy } from "../../canvas-thumbnails";
import { withProjectLock } from "../../project-write-transactions";
import { pinProject } from "../output-policy";
import { canvasEdit, canvasRead, canvasToolDeps, forgetCanvasFileStatus, permissionPlace } from "./canvas";

import type { ToolInput } from "@diffusionstudio/dapi";
import type { CanvasServices } from "../../canvas-ipc";
import type { MainContext } from "../handler";
import type { CanvasToolDeps } from "./canvas";

// A project and a home folder in a temp dir, so the permission-prompting
// folders (Documents and the like) and a credential store are synthetic.
let root: string;
let home: string;
let project: string;
let open: string | null;
let pinned: string | null;
let noteContent: ReturnType<typeof vi.fn<(path: string, text: string | null) => void>>;
let tools: CanvasToolDeps;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "canvas-tools-")));
  home = join(root, "home");
  project = join(root, "Projects", "Nike ad");
  for (const dir of [project, join(project, "footage"), join(home, "Documents", "Shoot"), join(home, ".ssh"), join(root, "Elsewhere")]) await mkdir(dir, { recursive: true });
  await writeFile(join(project, "index.tsx"), "export default <scene />;\n");
  await writeFile(join(project, "footage", "a.mov"), "synthetic movie");
  await writeFile(join(home, "Documents", "Shoot", "b.mov"), "synthetic movie");
  await writeFile(join(home, ".ssh", "id_ed25519"), "not a real key");
  await writeFile(join(root, "Elsewhere", "c.png"), "synthetic image");
  open = project;
  pinned = pinProject(project);
  noteContent = vi.fn<(path: string, text: string | null) => void>();
  forgetCanvasFileStatus();
  const files = new CanvasFiles({ readFile: (path) => readFile(path), lstat: (path) => lstat(path), writeFileAtomic, withProjectLock, startWrite: () => () => {}, noteContent });
  tools = { files, home, privateDirs: [join(home, "Library", "Application Support", "Blackout")], random: Math.random };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctx = (extra: Partial<MainContext> = {}): MainContext =>
  ({ signal: new AbortController().signal, logs: () => [], version: "test", window: {} as MainContext["window"], project: () => open, projectRoot: () => pinned, canvas: tools, ...extra }) as MainContext;
const read = (args: Omit<ToolInput<"canvas_read">, "project"> & { project?: string } = {}, context = ctx()) =>
  canvasRead(toolByName("canvas_read").input.parse({ project, ...args }), context);
const edit = (args: Omit<ToolInput<"canvas_edit">, "project"> & { project?: string }, context = ctx()) =>
  canvasEdit(toolByName("canvas_edit").input.parse({ project, ...args }), context);
const onDisk = async () => JSON.parse(await readFile(join(project, "canvas.json"), "utf8")) as { items: Record<string, unknown>[] };
const seed = (items: unknown[]) => writeFile(join(project, "canvas.json"), `${JSON.stringify({ version: 1, items }, null, 2)}\n`);

describe("canvas_read", () => {
  it("reads the open project's canvas with each item's section, absolute path and whether its file is there", async () => {
    await seed([
      { id: "s_1", type: "section", x: 0, y: 0, w: 1000, h: 600, title: "Footage" },
      { id: "f_1", type: "file", x: 40, y: 64, w: 320, h: 180, path: "footage/a.mov", kind: "video", in: 2, out: 6 },
      { id: "f_2", type: "file", x: 400, y: 64, w: 320, h: 180, path: "footage/gone.mov", kind: "video" },
      { id: "n_1", type: "note", x: 2000, y: 0, w: 240, h: 180, text: "Open on the shoe", by: "agent", mood: "calm" },
    ]);
    await writeFile(join(project, "brief.md"), "## Goal\n");
    const result = await read();
    expect(result).toMatchObject({ project, file: join(project, "canvas.json"), total: 4, truncated: false, brief: { path: join(project, "brief.md"), exists: true } });
    expect(result.revision).toBe(canvasDigest(await readFile(join(project, "canvas.json"))));
    expect(result.items.map((item) => [item.id, item.section])).toEqual([["s_1", null], ["f_1", "s_1"], ["f_2", "s_1"], ["n_1", null]]);
    expect(result.items[1]).toMatchObject({ path: "footage/a.mov", resolvedPath: join(project, "footage", "a.mov"), exists: true, in: 2, out: 6 });
    expect(result.items[2]).toMatchObject({ exists: false });
    expect(result.items[3]).toMatchObject({ by: "agent", mood: "calm" });
    expect(result.items[3]).not.toHaveProperty("resolvedPath");
    expect(toolByName("canvas_read").output.safeParse(result).success).toBe(true);
  });

  it("reads a project without a canvas as an empty one, and says the brief is missing", async () => {
    const result = await read();
    expect(result).toMatchObject({ revision: null, total: 0, items: [], brief: { exists: false } });
    // Reading never writes.
    await expect(lstat(join(project, "canvas.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("filters by section and type, and caps how many items come back", async () => {
    await seed([
      { id: "s_1", type: "section", x: 0, y: 0, w: 1000, h: 600, title: "Moments" },
      { id: "n_1", type: "note", x: 40, y: 64, w: 240, h: 180, text: "in" },
      { id: "n_2", type: "note", x: 2000, y: 0, w: 240, h: 180, text: "out" },
      { id: "l_1", type: "link", x: 400, y: 64, w: 320, h: 260, url: "https://example.com/" },
    ]);
    expect((await read({ section: "s_1" })).items.map((item) => item.id)).toEqual(["s_1", "n_1", "l_1"]);
    expect((await read({ section: "s_1", types: ["note"] })).items.map((item) => item.id)).toEqual(["n_1"]);
    expect(await read({ limit: 2 })).toMatchObject({ total: 4, truncated: true, items: [{ id: "s_1" }, { id: "n_1" }] });
    await expect(read({ section: "n_1" })).rejects.toMatchObject({ code: "wrong-kind" });
  });

  it("does not stat files in a folder macOS would ask about, unless the project lives there or the file was added this session", async () => {
    const shoot = join(home, "Documents", "Shoot", "b.mov");
    expect(permissionPlace(shoot, home)).toBe(join(home, "Documents"));
    expect(permissionPlace("/Volumes/Card/A001.mov", home)).toBe("/Volumes/Card");
    expect(permissionPlace(join(root, "Elsewhere", "c.png"), home)).toBeNull();
    const stat = vi.fn((path: string) => lstat(path));
    tools.stat = stat;
    await seed([
      { id: "f_1", type: "file", x: 0, y: 0, w: 320, h: 180, path: shoot, kind: "video" },
      { id: "f_2", type: "file", x: 400, y: 0, w: 200, h: 140, path: join(root, "Elsewhere", "c.png"), kind: "image" },
    ]);
    const before = await read();
    expect(before.items.map((item) => (item as { exists?: boolean | null }).exists)).toEqual([null, true]);
    expect(stat.mock.calls.map(([path]) => path)).not.toContain(shoot);

    // Added by an agent this session: the stat happened then, and the read says what it learned.
    await edit({ actions: [{ action: "add_file", path: shoot }] });
    expect((await read()).items[0]).toMatchObject({ exists: true });

    // A project inside Documents means the app is already let in there.
    const inside = join(home, "Documents", "Project");
    await mkdir(inside);
    await writeFile(join(inside, "index.tsx"), "export default <scene />;\n");
    await writeFile(join(inside, "canvas.json"), JSON.stringify({ version: 1, items: [{ id: "f_1", type: "file", x: 0, y: 0, w: 1, h: 1, path: join(home, "Documents", "Shoot", "gone.mov"), kind: "video" }] }));
    expect((await read({ project: inside })).items[0]).toMatchObject({ exists: false });
  });

  it("refuses a broken canvas.json instead of reading it as empty", async () => {
    await writeFile(join(project, "canvas.json"), "{ not json");
    await expect(read()).rejects.toMatchObject({ code: "invalid-input", message: expect.stringMatching(/not valid JSON.*will not overwrite it/) });
  });

  it("reads the project it is given, never whichever the app has open, and needs one", async () => {
    // The user went to another project mid-turn: the chat's own project is still the one read.
    const other = join(root, "Other");
    await mkdir(other);
    await writeFile(join(other, "index.tsx"), "export default <scene />;\n");
    await writeFile(join(other, "canvas.json"), JSON.stringify({ version: 1, items: [{ id: "n_b", type: "note", x: 0, y: 0, w: 240, h: 180, text: "B" }] }));
    await seed([{ id: "n_a", type: "note", x: 0, y: 0, w: 240, h: 180, text: "A" }]);
    open = other;
    expect(await read()).toMatchObject({ project, items: [{ id: "n_a" }] });
    open = null;
    expect((await read()).project).toBe(project);
    expect(() => toolByName("canvas_read").input.parse({})).toThrow();
    await expect(read({ project: join(root, "Elsewhere") })).rejects.toMatchObject({ code: "not-found", message: expect.stringMatching(/not a Blackout project/) });
    await expect(read({ project: "Projects/Nike ad" })).rejects.toMatchObject({ code: "invalid-input" });
  });
});

describe("canvas_edit", () => {
  it("writes the agent's cards without claiming the write, so the open Canvas hears of them", async () => {
    const result = await edit({ actions: [{ action: "add_note", text: "Open on the shoe" }] });
    expect(result).toMatchObject({ project, summary: "added 1 note", removed: [] });
    expect(result.revision).toBe(canvasDigest(await readFile(join(project, "canvas.json"))));
    expect((await onDisk()).items).toEqual([expect.objectContaining({ type: "note", text: "Open on the shoe", by: "agent", x: 0, y: 0 })]);
    expect(noteContent).not.toHaveBeenCalled();
    expect(toolByName("canvas_edit").output.safeParse(result).success).toBe(true);
  });

  it("links files where they are, project files by their project path", async () => {
    const result = await edit({ actions: [
      { action: "add_file", path: "footage/a.mov", name: "The jump", in: 1, out: 3 },
      { action: "add_file", path: join(root, "Elsewhere", "c.png") },
      { action: "add_file", path: join(project, "footage") },
    ] });
    expect((await onDisk()).items.map((item) => [item.path, item.kind])).toEqual([["footage/a.mov", "video"], [join(root, "Elsewhere", "c.png"), "image"], ["footage/", "folder"]]);
    expect(result.items[0]).toMatchObject({ resolvedPath: join(project, "footage", "a.mov"), exists: true, name: "The jump" });
    expect(result.summary).toBe("added 3 files");
    // Linked, never copied: the project holds only what it held, plus canvas.json.
    await expect(lstat(join(project, "c.png"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses files that are not there, credential stores and the app's own data", async () => {
    await expect(edit({ actions: [{ action: "add_file", path: join(project, "footage", "missing.mov") }] })).rejects.toMatchObject({ code: "not-found" });
    await expect(edit({ actions: [{ action: "add_file", path: join(home, ".ssh", "id_ed25519") }] })).rejects.toMatchObject({ code: "invalid-input", message: expect.stringMatching(/credentials or private app data/) });
    const data = join(home, "Library", "Application Support", "Blackout", "agent-chat");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "events.jsonl"), "{}");
    await expect(edit({ actions: [{ action: "add_file", path: join(data, "events.jsonl") }] })).rejects.toMatchObject({ code: "invalid-input" });
    await expect(edit({ actions: [{ action: "add_file", path: "file:///etc/hosts" }] })).rejects.toMatchObject({ code: "invalid-input" });
    await expect(lstat(join(project, "canvas.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("adds a draft's own files with the Canvas page's read policy, which keeps the rest of userData out", async () => {
    // A new project lives in userData/Drafts until it is saved, and main gives the tools only the page's policy.
    const userData = join(home, "Library", "Application Support", "Blackout");
    project = join(userData, "Drafts", "a1b2c3");
    await mkdir(join(project, "assets", "reference"), { recursive: true });
    await writeFile(join(project, "index.tsx"), "export default <scene />;\n");
    await writeFile(join(project, "brief.md"), "## Goal\n");
    await writeFile(join(project, "assets", "reference", "ref.mp4"), "synthetic movie");
    await mkdir(join(userData, "agent-chat"), { recursive: true });
    await writeFile(join(userData, "agent-chat", "events.jsonl"), "{}");
    open = project;
    pinned = pinProject(project);
    const linkPreviews = { preview: async () => ({}) } as unknown as CanvasServices["linkPreviews"];
    tools = { ...canvasToolDeps({ files: tools.files as CanvasServices["files"], linkPreviews, mayRead: canvasReadPolicy({ userData, home }) }), home };
    const result = await edit({ actions: [{ action: "add_file", path: "brief.md" }, { action: "add_file", path: join(project, "assets", "reference", "ref.mp4") }] });
    expect(result.summary).toBe("added 2 files");
    expect((await onDisk()).items.map((item) => item.path)).toEqual(["brief.md", "assets/reference/ref.mp4"]);
    await expect(edit({ actions: [{ action: "add_file", path: join(userData, "agent-chat", "events.jsonl") }] })).rejects.toMatchObject({
      code: "invalid-input", message: expect.stringMatching(/credentials or private app data/),
    });
  });

  it("changes only the project the app has open, while its folder is still where it was opened", async () => {
    const other = join(root, "Other");
    await mkdir(other);
    await writeFile(join(other, "index.tsx"), "export default <scene />;\n");
    const note = [{ action: "add_note" as const, text: "hi" }];
    await expect(edit({ project: other, actions: note })).rejects.toMatchObject({ code: "invalid-input", message: expect.stringMatching(/only the project open in Blackout/) });
    await expect(lstat(join(other, "canvas.json"))).rejects.toMatchObject({ code: "ENOENT" });

    // The real path of the open project names it too.
    const link = join(root, "link-to-project");
    await symlink(project, link);
    await expect(edit({ project: link, actions: note })).resolves.toMatchObject({ project });

    pinned = pinProject(other);
    await expect(edit({ actions: note })).rejects.toMatchObject({ code: "no-project", message: expect.stringMatching(/changed on disk/) });
    open = null;
    await expect(edit({ actions: note })).rejects.toMatchObject({ code: "no-project" });
  });

  it("needs the revision for changes to items already there, and refuses a stale one", async () => {
    await seed([{ id: "n_1", type: "note", x: 0, y: 0, w: 240, h: 180, text: "The user's note" }]);
    await expect(edit({ actions: [{ action: "move", id: "n_1", x: 500, y: 0 }] })).rejects.toMatchObject({ code: "invalid-input", message: expect.stringMatching(/^revision:/) });
    const { revision } = await read();
    // The user drags the note before the agent's call lands.
    await seed([{ id: "n_1", type: "note", x: 90, y: 90, w: 240, h: 180, text: "The user's note" }]);
    await expect(edit({ revision, actions: [{ action: "move", id: "n_1", x: 500, y: 0 }] })).rejects.toMatchObject({ message: expect.stringMatching(/changed since that revision/) });
    expect((await onDisk()).items[0]).toMatchObject({ x: 90, y: 90 });
    // Adds land on the canvas as it is now, whatever revision they were decided on.
    await expect(edit({ revision, actions: [{ action: "add_note", text: "new" }] })).resolves.toMatchObject({ summary: "added 1 note" });

    const fresh = await read();
    const moved = await edit({ revision: fresh.revision, actions: [{ action: "move", id: "n_1", x: 500, y: 0 }, { action: "set_color", id: "n_1", color: "pink" }] });
    expect(moved.summary).toBe("changed 1 note");
    expect(moved.revision).not.toBe(fresh.revision);
    expect((await onDisk()).items[0]).toMatchObject({ x: 500, y: 0, color: "pink" });
  });

  it("fetches a link's preview before the card is written, and writes it without one when the page fails", async () => {
    const order: string[] = [];
    tools.linkPreview = vi.fn(async (url: string) => {
      order.push(`preview ${url}`);
      if (url.includes("down")) throw new Error("offline");
      return { title: "Air Max launch", site: "Nike", image: "https://static.example/air.jpg" };
    });
    const write = tools.files.write.bind(tools.files);
    tools.files = { read: tools.files.read.bind(tools.files), write: async (...args) => { order.push("write"); return write(...args); } };
    const result = await edit({ actions: [{ action: "add_link", url: "https://nike.example/air" }, { action: "add_link", url: "https://down.example/" }] });
    expect(order).toEqual(["preview https://nike.example/air", "preview https://down.example/", "write"]);
    expect((await onDisk()).items).toEqual([
      expect.objectContaining({ type: "link", url: "https://nike.example/air", title: "Air Max launch", site: "Nike", image: "https://static.example/air.jpg", by: "agent" }),
      expect.objectContaining({ type: "link", url: "https://down.example/" }),
    ]);
    expect(result.warnings).toEqual(["actions[1]: https://down.example/ gave no title or preview image; the card shows the address."]);
  });

  it("removes the agent's cards, and the user's only when forced", async () => {
    await seed([
      { id: "n_user", type: "note", x: 0, y: 0, w: 240, h: 180, text: "Mine" },
      { id: "n_agent", type: "note", x: 300, y: 0, w: 240, h: 180, text: "Agent's", by: "agent" },
    ]);
    const { revision } = await read();
    await expect(edit({ revision, actions: [{ action: "remove", id: "n_user" }] })).rejects.toMatchObject({ message: expect.stringMatching(/the user's note/) });
    const removed = await edit({ revision, actions: [{ action: "remove", id: "n_agent" }] });
    expect(removed).toMatchObject({ removed: ["n_agent"], summary: "removed 1 note", items: [] });
    expect((await onDisk()).items.map((item) => item.id)).toEqual(["n_user"]);
  });

  it("replays adds on the page's newer canvas when its save lands between the read and the write", async () => {
    await seed([{ id: "n_user", type: "note", x: 0, y: 0, w: 240, h: 180, text: "Mine" }]);
    const files = tools.files;
    let raced = false;
    tools.files = {
      read: (dir) => files.read(dir),
      write: async (dir, text, base, options) => {
        if (!raced) {
          raced = true;
          // The Canvas page saves the user's new note first.
          await seed([{ id: "n_user", type: "note", x: 0, y: 0, w: 240, h: 180, text: "Mine" }, { id: "n_page", type: "note", x: 0, y: 300, w: 240, h: 180, text: "Typed meanwhile" }]);
        }
        return files.write(dir, text, base, options);
      },
    };
    await edit({ actions: [{ action: "add_note", text: "Agent" }] });
    expect((await onDisk()).items.map((item) => item.id)).toEqual(["n_user", "n_page", expect.stringMatching(/^n_/)]);

    // A change to an existing item decided on the older version is refused instead.
    const { revision } = await read();
    raced = false;
    await expect(edit({ revision, actions: [{ action: "set_color", id: "n_user", color: "red" }] })).rejects.toMatchObject({ message: expect.stringMatching(/changed since that revision/) });
    expect((await onDisk()).items[0]).not.toHaveProperty("color");
  });

  it("never overwrites a canvas.json it cannot read", async () => {
    await writeFile(join(project, "canvas.json"), '{ "version": 9, "items": [] }');
    await expect(edit({ actions: [{ action: "add_note", text: "hi" }] })).rejects.toMatchObject({ message: expect.stringMatching(/newer than this app reads/) });
    expect(await readFile(join(project, "canvas.json"), "utf8")).toBe('{ "version": 9, "items": [] }');
  });

  it("answers unsupported where the app has no canvas store", async () => {
    await expect(edit({ actions: [{ action: "add_note", text: "hi" }] }, ctx({ canvas: undefined }))).rejects.toMatchObject({ code: "unsupported" });
  });
});
