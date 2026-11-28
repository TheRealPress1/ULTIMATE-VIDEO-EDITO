/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The CANVAS_* handlers: every channel registered, the page's writes
// claimed, pasted images saved only into a project's canvas-files/, cards'
// files opened only when they are documents or media, and file status that
// never fails a whole canvas. Temp folders, synthetic bytes, a fake bridge
// and a fake shell; no Electron.

import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canvasDigest } from "./canvas-file";
import { canvasFileStatus, canvasServices, createImageSaver, imageExtension, openCanvasFile, opensInItsApp, pastedImageName, registerCanvasIpc } from "./canvas-ipc";
import { MAIN_CHANNELS } from "./main-channels";

import type { CanvasBridge, CanvasShell } from "./canvas-ipc";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const STAMP = new Date(2026, 10, 27, 20, 37, 58);
const CANVAS = `${JSON.stringify({ version: 1, items: [{ id: "n_1", type: "note", x: 0, y: 0, w: 240, h: 180, text: "Hook" }] }, null, 2)}\n`;

let root: string;
let project: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canvas-ipc-"));
  project = join(root, "Nike ad");
  await mkdir(project);
  await writeFile(join(project, "package.json"), "{}\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function shell() {
  return { openPath: vi.fn(async (_path: string) => ""), showItemInFolder: vi.fn((_path: string) => {}) } satisfies CanvasShell;
}

function register() {
  const handlers = new Map<string, (data: unknown) => unknown>();
  const bridge: CanvasBridge = { handle: (channel, handler) => void handlers.set(channel, handler as (data: unknown) => unknown) };
  const noteContent = vi.fn();
  const finished = vi.fn();
  const startWrite = vi.fn((_dir: string) => finished);
  const fakeShell = shell();
  const services = registerCanvasIpc(bridge, {
    userData: join(root, "userData"),
    home: join(root, "home"),
    noteContent,
    startWrite,
    nativeImage: { createThumbnailFromPath: async () => { throw new Error("no Quick Look in tests"); } },
    shell: fakeShell,
    now: () => STAMP,
    fetch: async () => new Response("offline", { status: 503 }),
    resolve: async () => [{ address: "93.184.216.34", family: 4 as const }],
  });
  const call = async (channel: string, data: unknown) => handlers.get(channel)!(data);
  return { handlers, call, noteContent, startWrite, finished, shell: fakeShell, services };
}

describe("registerCanvasIpc", () => {
  it("handles every CANVAS_* channel main-channels declares", () => {
    const { handlers, services } = register();
    const declared = Object.entries(MAIN_CHANNELS).filter(([name]) => name.startsWith("CANVAS_")).map(([, channel]) => channel);
    expect(declared.length).toBeGreaterThan(0);
    expect([...handlers.keys()].sort()).toEqual([...declared].sort());
    expect(canvasServices()).toBe(services);
  });

  it("reads and writes canvas.json and brief.md for the page, claiming its writes", async () => {
    const { call, noteContent } = register();
    expect(await call(MAIN_CHANNELS.CANVAS_READ, { dir: project })).toEqual({ text: null, digest: null });
    expect(await call(MAIN_CHANNELS.CANVAS_WRITE, { dir: project, text: CANVAS, base: null })).toEqual({ status: "ok", digest: canvasDigest(CANVAS) });
    expect(noteContent).toHaveBeenCalledWith(join(project, "canvas.json"), CANVAS);
    expect(await call(MAIN_CHANNELS.CANVAS_READ, { dir: project })).toEqual({ text: CANVAS, digest: canvasDigest(CANVAS) });

    expect(await call(MAIN_CHANNELS.CANVAS_BRIEF_WRITE, { dir: project, text: "# Script\n", base: null })).toEqual({ status: "ok", digest: canvasDigest("# Script\n") });
    expect(noteContent).toHaveBeenCalledWith(join(project, "brief.md"), "# Script\n");
    expect(await call(MAIN_CHANNELS.CANVAS_BRIEF_READ, { dir: project })).toEqual({ text: "# Script\n", digest: canvasDigest("# Script\n") });

    await expect(call(MAIN_CHANNELS.CANVAS_WRITE, { dir: project, text: 42, base: null })).rejects.toThrow("text");
    await expect(call(MAIN_CHANNELS.CANVAS_WRITE, { dir: project, text: CANVAS, base: 7 })).rejects.toThrow("digest");
  });

  it("answers a link preview and a thumbnail without throwing for what is not there", async () => {
    const { call } = register();
    expect(await call(MAIN_CHANNELS.CANVAS_LINK_PREVIEW, { url: "https://blog.example/post" })).toEqual({});
    expect(await call(MAIN_CHANNELS.CANVAS_THUMBNAIL, { path: join(project, "gone.mov"), width: 300 })).toBeNull();
  });

  it("saves a pasted image into the project through the bridge, inside the write barrier", async () => {
    const { call, startWrite, finished } = register();
    const saved = await call(MAIN_CHANNELS.CANVAS_SAVE_IMAGE, { dir: project, data: PNG, ext: "png" });
    expect(saved).toEqual({ path: join(project, "canvas-files", "Pasted image 2026-11-27 at 20.37.58.png") });
    expect(startWrite).toHaveBeenCalledWith(project);
    expect(finished).toHaveBeenCalledTimes(1);
  });
});

describe("saving pasted images", () => {
  function saver() {
    const finished = vi.fn();
    const startWrite = vi.fn((_dir: string) => finished);
    const { services } = register();
    const save = createImageSaver({ project: (dir) => services.files.project(dir), startWrite, now: () => STAMP });
    return { save, startWrite, finished };
  }

  it("names images like macOS screenshots, a new name for each, by what the bytes are", async () => {
    const { save } = saver();
    const results = await Promise.all([
      save({ dir: project, data: PNG, ext: "png" }),
      save({ dir: project, data: PNG, ext: "png" }),
      save({ dir: project, data: JPEG, ext: "png" }),
    ]);
    const folder = join(project, "canvas-files");
    expect(results.map(({ path }) => path)).toEqual([
      join(folder, "Pasted image 2026-11-27 at 20.37.58.png"),
      join(folder, "Pasted image 2026-11-27 at 20.37.58 2.png"),
      join(folder, "Pasted image 2026-11-27 at 20.37.58.jpg"),
    ]);
    expect(new Uint8Array(await readFile(results[2]!.path))).toEqual(JPEG);
    expect((await readdir(folder)).sort()).toHaveLength(3);
  });

  it("never replaces a file already there", async () => {
    const { save } = saver();
    await mkdir(join(project, "canvas-files"));
    await writeFile(join(project, "canvas-files", "Pasted image 2026-11-27 at 20.37.58.png"), "the user's own");
    const { path } = await save({ dir: project, data: PNG, ext: "png" });
    expect(path).toMatch(/20\.37\.58 2\.png$/);
    expect(await readFile(join(project, "canvas-files", "Pasted image 2026-11-27 at 20.37.58.png"), "utf8")).toBe("the user's own");
  });

  it("refuses a folder that is not a project, and writes nothing there", async () => {
    const { save, finished } = saver();
    const footage = join(root, "Footage");
    await mkdir(footage);
    await expect(save({ dir: footage, data: PNG, ext: "png" })).rejects.toThrow("not a Blackout project");
    await expect(save({ dir: "Nike ad", data: PNG, ext: "png" })).rejects.toThrow("Not a project folder");
    expect(await readdir(footage)).toEqual([]);
    expect(finished).toHaveBeenCalledTimes(2);
  });

  it("refuses what is not an image, nothing at all, and anything over 50 MB", async () => {
    const { save } = saver();
    await expect(save({ dir: project, data: new TextEncoder().encode("%PDF-1.7"), ext: "png" })).rejects.toThrow("not an image");
    await expect(save({ dir: project, data: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), ext: "svg" })).rejects.toThrow("not an image");
    await expect(save({ dir: project, data: new Uint8Array(0), ext: "png" })).rejects.toThrow("no image");
    await expect(save({ dir: project, data: "base64…" as never, ext: "png" })).rejects.toThrow("no image");
    const huge = new Uint8Array(50 * 1024 * 1024 + 1);
    huge.set(PNG);
    await expect(save({ dir: project, data: huge, ext: "png" })).rejects.toThrow("larger than 50 MB");
    await expect(readdir(join(project, "canvas-files"))).rejects.toThrow();
  });

  it("refuses a canvas-files that leads somewhere else", async () => {
    const { save } = saver();
    const footage = join(root, "Footage");
    await mkdir(footage);
    await symlink(footage, join(project, "canvas-files"));
    await expect(save({ dir: project, data: PNG, ext: "png" })).rejects.toThrow("is not a folder");
    expect(await readdir(footage)).toEqual([]);
  });

  it("knows the pictures Quick Look draws by their first bytes", () => {
    const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...Buffer.from(part, "latin1")] : part)));
    expect(imageExtension(PNG)).toBe("png");
    expect(imageExtension(JPEG)).toBe("jpg");
    expect(imageExtension(bytes("GIF89a", [1, 0]))).toBe("gif");
    expect(imageExtension(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe("webp");
    expect(imageExtension(bytes([0x49, 0x49, 0x2a, 0], [8, 0, 0, 0]))).toBe("tiff");
    expect(imageExtension(bytes([0x4d, 0x4d, 0, 0x2a], [0, 0, 0, 8]))).toBe("tiff");
    expect(imageExtension(bytes("BM", [0x36, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0]))).toBe("bmp");
    expect(imageExtension(bytes([0, 0, 0, 0x18], "ftypheic", [0, 0, 0, 0], "mif1heic"))).toBe("heic");
    expect(imageExtension(bytes([0, 0, 0, 0x18], "ftypmif1", [0, 0, 0, 0], "mif1heic"))).toBe("heic");
    expect(imageExtension(bytes([0, 0, 0, 0x1c], "ftypavif", [0, 0, 0, 0], "avifmif1"))).toBe("avif");
    expect(imageExtension(bytes([0, 0, 0, 0x18], "ftypisom", [0, 0, 2, 0], "isomiso2"))).toBeNull();
    expect(imageExtension(bytes("%PDF-1.7"))).toBeNull();
    expect(imageExtension(bytes("BM"))).toBeNull();
    expect(imageExtension(new Uint8Array())).toBeNull();
  });

  it("pads the stamp and numbers copies from 2", () => {
    expect(pastedImageName(new Date(2027, 0, 5, 7, 8, 9), "png")).toBe("Pasted image 2027-01-05 at 07.08.09.png");
    expect(pastedImageName(new Date(2027, 0, 5, 7, 8, 9), "heic", 3)).toBe("Pasted image 2027-01-05 at 07.08.09 3.heic");
  });
});

describe("opening a card's file", () => {
  it("opens documents and media in their app", async () => {
    const fake = shell();
    for (const name of ["Treatment.pdf", "notes.md", "Budget.xlsx", "interview_02.mov", "still.HEIC", "vo.wav", "Script.fdx"]) {
      await writeFile(join(project, name), "synthetic");
      expect(await openCanvasFile(join(project, name), { shell: fake }), name).toEqual({ action: "opened" });
    }
    expect(fake.showItemInFolder).not.toHaveBeenCalled();
    expect(fake.openPath).toHaveBeenCalledTimes(7);
  });

  it("shows anything else in Finder: apps, scripts, installers, link files, folders, SVGs", async () => {
    const fake = shell();
    const names = ["run.command", "setup.sh", "tool.py", "Install.pkg", "Disk.dmg", "Shortcut.shortcut", "page.webloc", "site.fileloc", "x.terminal", "lib.jar", "binary", "drawing.svg", "page.html"];
    for (const name of names) {
      await writeFile(join(project, name), "synthetic");
      expect(await openCanvasFile(join(project, name), { shell: fake }), name).toEqual({ action: "revealed" });
    }
    await mkdir(join(project, "Calculator.app"));
    await mkdir(join(project, "Footage"));
    await mkdir(join(project, "Deck.key"));
    expect(await openCanvasFile(join(project, "Calculator.app"), { shell: fake })).toEqual({ action: "revealed" });
    expect(await openCanvasFile(join(project, "Footage/"), { shell: fake })).toEqual({ action: "revealed" });
    expect(await openCanvasFile(join(project, "Deck.key"), { shell: fake })).toEqual({ action: "opened" });
    expect(fake.openPath.mock.calls).toEqual([[await realpath(join(project, "Deck.key"))]]);
  });

  it("judges where a link really leads, not its name", async () => {
    const fake = shell();
    await writeFile(join(project, "run.command"), "#!/bin/sh\n");
    await symlink(join(project, "run.command"), join(project, "Treatment.pdf"));
    expect(await openCanvasFile(join(project, "Treatment.pdf"), { shell: fake })).toEqual({ action: "revealed" });
    expect(fake.showItemInFolder.mock.calls[0]![0]).toMatch(/run\.command$/);
    expect(fake.openPath).not.toHaveBeenCalled();
  });

  it("says when the file is gone, the path is relative, or the app could not open it", async () => {
    const fake = shell();
    await expect(openCanvasFile(join(project, "gone.pdf"), { shell: fake })).rejects.toThrow("is no longer at");
    await expect(openCanvasFile("Treatment.pdf", { shell: fake })).rejects.toThrow("full path");
    await writeFile(join(project, "Treatment.pdf"), "synthetic");
    fake.openPath.mockResolvedValueOnce("No application knows how to open it.");
    await expect(openCanvasFile(join(project, "Treatment.pdf"), { shell: fake })).rejects.toThrow("No application");
  });

  it("decides by extension and kind alone in opensInItsApp", () => {
    expect(opensInItsApp("/a/b.PDF", false)).toBe(true);
    expect(opensInItsApp("/a/b.braw", false)).toBe(true);
    expect(opensInItsApp("/a/b.numbers", true)).toBe(true);
    expect(opensInItsApp("/a/b.pdf", true)).toBe(false);
    expect(opensInItsApp("/a/b.app", true)).toBe(false);
    expect(opensInItsApp("/a/.pdf", false)).toBe(false);
    expect(opensInItsApp("/a/b.zip", false)).toBe(false);
  });
});

describe("file status", () => {
  it("states each path in order, missing and refused ones included, without reading any", async () => {
    await writeFile(join(project, "clip.mov"), "synthetic clip");
    await writeFile(join(project, "cloud.mov"), "");
    // A size with no blocks on disk: what iCloud leaves until it downloads the file.
    await truncate(join(project, "cloud.mov"), 4 * 1024 * 1024);
    const status = await canvasFileStatus([join(project, "clip.mov"), join(project, "gone.mov"), "relative/clip.mov", join(project, "cloud.mov"), join(project, "") + "/", 7]);
    expect(status).toEqual([
      { path: join(project, "clip.mov"), exists: true, cloud: false, size: 14, mtimeMs: expect.any(Number) },
      { path: join(project, "gone.mov"), exists: false, cloud: false },
      { path: "relative/clip.mov", exists: false, cloud: false },
      { path: join(project, "cloud.mov"), exists: true, cloud: true, size: 4 * 1024 * 1024, mtimeMs: expect.any(Number) },
      { path: `${project}/`, exists: true, cloud: false, directory: true, size: expect.any(Number), mtimeMs: expect.any(Number) },
      { path: "7", exists: false, cloud: false },
    ]);
  });

  it("never looks up a relative path, and one failing stat fails only its card", async () => {
    const stat = vi.fn(async (path: string) => {
      if (path.endsWith("bad")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return { isFile: () => true, isDirectory: () => false, size: 1, mtimeMs: 2, blocks: 8 };
    });
    const status = await canvasFileStatus(["/a/ok", "/a/bad", "a/relative", "/a/\0nul"], stat);
    expect(status.map(({ exists }) => exists)).toEqual([true, false, false, false]);
    expect(stat.mock.calls.map(([path]) => path)).toEqual(["/a/ok", "/a/bad"]);
  });

  it("refuses a request that is not a list, or a list longer than a canvas", async () => {
    await expect(canvasFileStatus("/a/b")).rejects.toThrow("list of paths");
    await expect(canvasFileStatus(Array.from({ length: 2001 }, (_, at) => `/a/${at}`))).rejects.toThrow("at most 2000");
    expect(await canvasFileStatus([])).toEqual([]);
  });
});
