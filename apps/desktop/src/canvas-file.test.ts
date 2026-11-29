/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// canvas.json and brief.md writes: compare-and-swap on the bytes, refusals,
// claims for the page's writes only, and one write at a time per project.
// Temp folders and the real file system; the hooks from projects.ts are
// spies, so no Electron.

import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeFileAtomic } from "./atomic";
import { CanvasFiles, canvasDigest, createCanvasFiles } from "./canvas-file";
import { withProjectLock } from "./project-write-transactions";

import type { CanvasFileDeps } from "./canvas-file";

let root: string;
let dir: string;

const canvasText = (...ids: string[]) =>
  `${JSON.stringify({ version: 1, items: ids.map((id) => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: id })) }, null, 2)}\n`;
const EMPTY = `${JSON.stringify({ version: 1, items: [] }, null, 2)}\n`;

function files(overrides: Partial<CanvasFileDeps> = {}) {
  const noteContent = vi.fn();
  const finished = vi.fn();
  const startWrite = vi.fn(() => finished);
  const store = new CanvasFiles({ readFile: (path) => readFile(path), lstat: (path) => lstat(path), writeFileAtomic, withProjectLock, noteContent, startWrite, ...overrides });
  return { store, noteContent, startWrite, finished };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canvas-file-"));
  dir = join(root, "Nike ad");
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), "{}\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("CanvasFiles", () => {
  it("reads a project without a canvas as absent", async () => {
    expect(await files().store.read(dir)).toEqual({ text: null, digest: null });
  });

  it("creates the file with base null and refuses base null once it exists", async () => {
    const { store } = files();
    const first = await store.write(dir, canvasText("n_1"), null, { claim: true });
    expect(first).toEqual({ status: "ok", digest: canvasDigest(canvasText("n_1")) });
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(canvasText("n_1"));

    const again = await store.write(dir, canvasText("n_2"), null, { claim: true });
    expect(again).toEqual({ status: "conflict", text: canvasText("n_1"), digest: first.digest });
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(canvasText("n_1"));
  });

  it("writes over the version it was made from and refuses any other", async () => {
    const { store } = files();
    const { digest } = await store.write(dir, canvasText("n_1"), null, { claim: true }) as { digest: string };
    expect(await store.read(dir)).toEqual({ text: canvasText("n_1"), digest });

    // An agent rewrites the file by hand in between.
    await writeFile(join(dir, "canvas.json"), canvasText("n_1", "n_agent"));
    const stale = await store.write(dir, canvasText("n_mine"), digest, { claim: true });
    expect(stale).toEqual({ status: "conflict", text: canvasText("n_1", "n_agent"), digest: canvasDigest(canvasText("n_1", "n_agent")) });

    const merged = await store.write(dir, canvasText("n_1", "n_agent", "n_mine"), (stale as { digest: string }).digest, { claim: true });
    expect(merged.status).toBe("ok");
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(canvasText("n_1", "n_agent", "n_mine"));
  });

  it("reports a file removed since as a conflict with nothing there", async () => {
    const { store } = files();
    const { digest } = await store.write(dir, canvasText("n_1"), null, { claim: true }) as { digest: string };
    await rm(join(dir, "canvas.json"));
    expect(await store.write(dir, canvasText("n_2"), digest, { claim: true })).toEqual({ status: "conflict", text: null, digest: null });
  });

  it("never writes an empty canvas to a project that had none, but empties one that exists", async () => {
    const { store, noteContent } = files();
    expect(await store.write(dir, EMPTY, null, { claim: true })).toEqual({ status: "ok", digest: null });
    await expect(lstat(join(dir, "canvas.json"))).rejects.toThrow();
    expect(noteContent).not.toHaveBeenCalled();

    const { digest } = await store.write(dir, canvasText("n_1"), null, { claim: true }) as { digest: string };
    expect(await store.write(dir, EMPTY, digest, { claim: true })).toEqual({ status: "ok", digest: canvasDigest(EMPTY) });
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(EMPTY);
  });

  it("claims the page's writes and not an agent's", async () => {
    const { store, noteContent } = files();
    const { digest } = await store.write(dir, canvasText("n_1"), null, { claim: true }) as { digest: string };
    expect(noteContent).toHaveBeenCalledExactlyOnceWith(join(dir, "canvas.json"), canvasText("n_1"));

    noteContent.mockClear();
    await store.write(dir, canvasText("n_1", "n_agent"), digest, { claim: false });
    expect(noteContent).not.toHaveBeenCalled();
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(canvasText("n_1", "n_agent"));
  });

  it("does not rewrite or claim a file that already holds the text", async () => {
    const writes = vi.fn(writeFileAtomic);
    const { store, noteContent } = files({ writeFileAtomic: writes });
    const { digest } = await store.write(dir, canvasText("n_1"), null, { claim: true }) as { digest: string };
    expect(await store.write(dir, canvasText("n_1"), digest, { claim: true })).toEqual({ status: "ok", digest });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(noteContent).toHaveBeenCalledTimes(1);
  });

  it("refuses text that is not a canvas, or too big, and writes nothing", async () => {
    const { store } = files();
    await expect(store.write(dir, "{ not json", null, { claim: true })).rejects.toThrow(/Not a canvas/);
    await expect(store.write(dir, JSON.stringify({ version: 1, items: "nope" }), null, { claim: true })).rejects.toThrow(/Not a canvas/);
    await expect(store.write(dir, JSON.stringify({ version: 1, items: [{ id: "n", type: "note", x: 0, y: 0, w: 1, h: 1, text: "€".repeat(400_000) }] }), null, { claim: true })).rejects.toThrow(/larger than 1 MB/);
    await expect(lstat(join(dir, "canvas.json"))).rejects.toThrow();
  });

  it("refuses folders that are not projects, and relative paths", async () => {
    const { store, startWrite, finished } = files();
    const plain = join(root, "Movies");
    await mkdir(plain);
    await expect(store.read(plain)).rejects.toThrow(/not an Eclipse project/);
    await expect(store.write(plain, canvasText("n_1"), null, { claim: true })).rejects.toThrow(/not an Eclipse project/);
    await expect(store.write("relative/dir", canvasText("n_1"), null, { claim: true })).rejects.toThrow(/Not a project folder/);
    await expect(lstat(join(plain, "canvas.json"))).rejects.toThrow();
    // The draft barrier is released however the write ended.
    expect(finished).toHaveBeenCalledTimes(startWrite.mock.calls.length);
  });

  it("counts a folder with only an entry file as a project", async () => {
    const other = join(root, "Hand made");
    await mkdir(other);
    await writeFile(join(other, "index.tsx"), "export default () => null;\n");
    expect((await files().store.write(other, canvasText("n_1"), null, { claim: true })).status).toBe("ok");
  });

  it("refuses a canvas.json that is a link or a folder", async () => {
    const { store } = files();
    await writeFile(join(root, "elsewhere.json"), canvasText("n_secret"));
    await symlink(join(root, "elsewhere.json"), join(dir, "canvas.json"));
    await expect(store.read(dir)).rejects.toThrow(/not a regular file/);
    await expect(store.write(dir, canvasText("n_1"), canvasDigest(canvasText("n_secret")), { claim: true })).rejects.toThrow(/not a regular file/);
    expect(await readFile(join(root, "elsewhere.json"), "utf8")).toBe(canvasText("n_secret"));
  });

  it("holds the draft barrier for the whole write, starting before the first await", async () => {
    const { store, startWrite, finished } = files();
    const pending = store.write(dir, canvasText("n_1"), null, { claim: true });
    expect(startWrite).toHaveBeenCalledExactlyOnceWith(dir);
    expect(finished).not.toHaveBeenCalled();
    await pending;
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("runs one folder's writes one at a time, in the order asked, even without the project lock", async () => {
    let active = 0;
    let most = 0;
    const slowWrite = async (path: string, text: string) => {
      active++;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      await writeFileAtomic(path, text);
      active--;
    };
    const { store } = files({ writeFileAtomic: slowWrite, withProjectLock: (_dir, task) => task() });
    const first = store.write(dir, canvasText("n_1"), null, { claim: true });
    const second = store.write(dir, canvasText("n_1", "n_2"), canvasDigest(canvasText("n_1")), { claim: true });
    const stale = store.write(dir, canvasText("n_x"), null, { claim: true });
    expect((await first).status).toBe("ok");
    expect((await second).status).toBe("ok");
    expect(await stale).toEqual({ status: "conflict", text: canvasText("n_1", "n_2"), digest: canvasDigest(canvasText("n_1", "n_2")) });
    expect(most).toBe(1);
  });

  it("keeps the queue going after a failed write", async () => {
    let fail = true;
    const flaky = async (path: string, text: string) => {
      if (fail) {
        fail = false;
        throw new Error("Disk full");
      }
      await writeFileAtomic(path, text);
    };
    const { store } = files({ writeFileAtomic: flaky });
    const failed = store.write(dir, canvasText("n_1"), null, { claim: true });
    const next = store.write(dir, canvasText("n_2"), null, { claim: true });
    await expect(failed).rejects.toThrow("Disk full");
    expect((await next).status).toBe("ok");
  });
});

describe("the brief", () => {
  it("reads and writes exactly brief.md with the same compare-and-swap", async () => {
    const { store, noteContent } = files();
    expect(await store.readBrief(dir)).toEqual({ text: null, digest: null });
    expect(await store.writeBrief(dir, "  \n", null, { claim: true })).toEqual({ status: "ok", digest: null });

    const first = await store.writeBrief(dir, "# Nike ad\n", null, { claim: true });
    expect(first).toEqual({ status: "ok", digest: canvasDigest("# Nike ad\n") });
    expect(noteContent).toHaveBeenCalledWith(join(dir, "brief.md"), "# Nike ad\n");

    await writeFile(join(dir, "brief.md"), "# Nike ad\n\n## Script\n1. Hello\n");
    expect(await store.writeBrief(dir, "# Mine\n", (first as { digest: string }).digest, { claim: true })).toMatchObject({ status: "conflict", text: "# Nike ad\n\n## Script\n1. Hello\n" });
    expect(await store.readBrief(dir)).toEqual({ text: "# Nike ad\n\n## Script\n1. Hello\n", digest: canvasDigest("# Nike ad\n\n## Script\n1. Hello\n") });
    // Not a canvas, and not required to be one.
    await expect(lstat(join(dir, "canvas.json"))).rejects.toThrow();
  });
});

describe("createCanvasFiles", () => {
  it("wires the real file system around the given hooks", async () => {
    const noteContent = vi.fn();
    const store = createCanvasFiles({ noteContent, startWrite: () => () => {} });
    expect((await store.write(dir, canvasText("n_1"), null, { claim: true })).status).toBe("ok");
    expect(await readFile(join(dir, "canvas.json"), "utf8")).toBe(canvasText("n_1"));
    expect(noteContent).toHaveBeenCalledTimes(1);
  });
});
