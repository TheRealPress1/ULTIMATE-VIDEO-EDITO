/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The CANVAS_* channels (main-channels.ts): what the planning Canvas page
// asks main for. canvas.json and brief.md go through canvas-file.ts (the
// page's writes claimed, so the watcher keeps quiet about them); pictures
// through canvas-thumbnails.ts, link previews through canvas-link-preview.ts.
// The rest lives here: saving a pasted image into the project, opening a
// card's file, and the state of the files the cards name.
//
// A card's path comes from canvas.json, which an agent or a shared project
// may have written, so opening one is never a way to run something: only
// documents and media open in their app, by the extension of where the path
// really leads; anything else is shown in Finder. And nothing here writes
// anywhere but the project's own canvas-files/ folder.

import { lstat, mkdir, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { CANVAS_MAX_ITEMS, kindOfPath } from "@diffusionstudio/dapi";

import { tempPathFor } from "./atomic";
import { createCanvasFiles } from "./canvas-file";
import { LinkPreviews } from "./canvas-link-preview";
import { CanvasThumbnails, THUMBNAIL_CACHE_DIR, canvasReadPolicy } from "./canvas-thumbnails";
import { MAIN_CHANNELS } from "./main-channels";
import { assertBrowsablePath, isCloudOnly } from "./media-browser";

import type { Stats } from "node:fs";
import type { CanvasFileDeps, CanvasFiles } from "./canvas-file";
import type { ThumbnailImage } from "./canvas-thumbnails";
import type { CanvasFileStatus, CanvasOpenFileResult, CanvasSaveImageRequest, CanvasSaveImageResult } from "./canvas-types";
import type { MainRequestChannel, MainRequestMap } from "./main-channels";
import type { WebFetch } from "./web-media";
import type { Resolve } from "./web-media-url";

const MB = 1024 * 1024;

/** The project folder pasted and dropped images are saved in: outside `assets/`, which the library prunes. */
export const CANVAS_FILES_DIR = "canvas-files";
/** The largest image saved. */
export const SAVED_IMAGE_MAX = 50 * MB;
/** Stats run at once for a canvas's cards. */
const STAT_CONCURRENCY = 16;

/** Documents that open in their app; video, audio and pictures open too (kindOfPath), except SVG, which opens in a browser. */
const DOCUMENTS = new Set(["pdf", "txt", "md", "rtf", "doc", "docx", "pages", "key", "numbers", "xls", "xlsx", "ppt", "pptx", "csv", "fdx", "fountain"]);
/** iWork documents may be packages (folders); every other folder is shown in Finder. */
const PACKAGES = new Set(["pages", "key", "numbers"]);

// ---------------------------------------------------------------------------
// Pasted images

/** What an image's first bytes say it is (the extension to save it under); null when it is not one Quick Look draws. */
export function imageExtension(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  const starts = (signature: number[]) => signature.every((byte, at) => bytes[at] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a])) return "tiff";
  if (ascii(0, 2) === "BM" && bytes.length >= 14 && bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0) return "bmp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "avif" || brand === "avis") return "avif";
    if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) return "heic";
  }
  return null;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** macOS's own naming, as for a screenshot: `Pasted image 2026-11-27 at 20.37.58.png`, then ` 2`, ` 3`… when taken. */
export function pastedImageName(date: Date, ext: string, copy = 1): string {
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} at ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;
  return `Pasted image ${stamp}${copy > 1 ? ` ${copy}` : ""}.${ext}`;
}

export type ImageSaverDeps = {
  /** `dir` as the project folder it is, or a thrown reason it is not one (CanvasFiles.project). */
  project: (dir: string) => Promise<string>;
  startWrite: CanvasFileDeps["startWrite"];
  now: () => Date;
};

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException)?.code;

/**
 * Saves pasted or dropped image bytes as a new file in the project's
 * canvas-files/ and says where. The bytes decide the extension (the page's
 * `ext` is a hint it does not need); a new name every time, never over a
 * file that is there. Inside the draft write barrier, so a save or move of
 * the project waits for it.
 */
export function createImageSaver(deps: ImageSaverDeps): (request: CanvasSaveImageRequest) => Promise<CanvasSaveImageResult> {
  // One save at a time per project, in the order asked, so two pastes in one second get two names, the first the plain one.
  const queues = new Map<string, Promise<unknown>>();
  const save = async (dir: string, data: unknown): Promise<CanvasSaveImageResult> => {
    if (!(data instanceof Uint8Array) || !data.byteLength) throw new Error("There is no image to save.");
    if (data.byteLength > SAVED_IMAGE_MAX) throw new Error(`That image is larger than ${SAVED_IMAGE_MAX / MB} MB, so it was not saved. Save it somewhere and drop the file instead.`);
    const ext = imageExtension(data);
    if (!ext) throw new Error("That is not an image Blackout can show (PNG, JPEG, GIF, WebP, HEIC, TIFF, BMP or AVIF), so it was not saved.");
    const folder = join(await deps.project(dir), CANVAS_FILES_DIR);
    await mkdir(folder).catch((error: unknown) => {
      if (errorCode(error) !== "EEXIST") throw error;
    });
    // The project's own folder, not a link to one elsewhere (a footage folder, say).
    const info = await lstat(folder);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`${folder} is not a folder; move it aside to paste images.`);
    const date = deps.now();
    for (let copy = 1; copy <= 999; copy++) {
      const path = join(folder, pastedImageName(date, ext, copy));
      const taken = await lstat(path).then(() => true, (error: unknown) => {
        if (errorCode(error) === "ENOENT") return false;
        throw error;
      });
      if (taken) continue;
      const temp = tempPathFor(path);
      try {
        await writeFile(temp, data, { flag: "wx" });
        await rename(temp, path);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
      return { path };
    }
    throw new Error(`${folder} already holds 999 images pasted in the same second.`);
  };
  return (request) => {
    const dir = request?.dir;
    // Before the first await, so a save or move of the draft that starts after this call waits for it.
    const finish = deps.startWrite(dir);
    const key = typeof dir === "string" ? resolve(dir) : String(dir);
    const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => save(dir, request?.data)).finally(finish);
    queues.set(key, next);
    void next.catch(() => {}).finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
    return next;
  };
}

// ---------------------------------------------------------------------------
// Opening and checking a card's file

export type CanvasShell = {
  /** Opens the file in its app; resolves to an error message, empty on success (Electron's `shell.openPath`). */
  openPath: (path: string) => Promise<string>;
  showItemInFolder: (path: string) => void;
};

/** Whether the file at `path` (its real path) opens in its app rather than being shown in Finder. */
export function opensInItsApp(path: string, directory: boolean): boolean {
  const ext = extname(path).slice(1).toLowerCase();
  if (directory) return PACKAGES.has(ext);
  if (DOCUMENTS.has(ext)) return true;
  const kind = kindOfPath(path);
  return (kind === "video" || kind === "image" || kind === "audio") && ext !== "svg";
}

/**
 * Opens a card's file: in its app when, where the path really leads, it is a
 * document or media file; anything else (an app, a script, a folder, an
 * installer, a link file) is shown in Finder instead.
 */
export async function openCanvasFile(
  path: unknown,
  deps: { shell: CanvasShell; realpath?: (path: string) => Promise<string>; stat?: (path: string) => Promise<Pick<Stats, "isDirectory">> },
): Promise<CanvasOpenFileResult> {
  assertBrowsablePath(path);
  let real: string;
  let directory: boolean;
  try {
    real = await (deps.realpath ?? realpath)(path);
    directory = (await (deps.stat ?? stat)(real)).isDirectory();
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") throw new Error(`${basename(path)} is no longer at ${path}.`);
    throw error;
  }
  if (opensInItsApp(real, directory)) {
    const failure = await deps.shell.openPath(real);
    if (failure) throw new Error(failure);
    return { action: "opened" };
  }
  deps.shell.showItemInFolder(real);
  return { action: "revealed" };
}

type StatLike = Pick<Stats, "isFile" | "isDirectory" | "size" | "mtimeMs" | "blocks">;

/**
 * Each path's state, in the order asked, from a stat that never opens the
 * file. A path that is not absolute is not looked up (it would resolve
 * against the app's working folder) and reads as missing; a failed stat
 * reads as missing too, so one bad card never fails the others.
 */
export async function canvasFileStatus(paths: unknown, statPath: (path: string) => Promise<StatLike> = stat): Promise<CanvasFileStatus[]> {
  if (!Array.isArray(paths)) throw new Error("File status needs a list of paths.");
  if (paths.length > CANVAS_MAX_ITEMS) throw new Error(`File status takes at most ${CANVAS_MAX_ITEMS} paths at a time.`);
  const out: CanvasFileStatus[] = new Array(paths.length);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const at = next++;
      const path: unknown = paths[at];
      const missing: CanvasFileStatus = { path: typeof path === "string" ? path : String(path), exists: false, cloud: false };
      try {
        assertBrowsablePath(path);
        const info = await statPath(path);
        out[at] = { path, exists: true, cloud: isCloudOnly(info), ...(info.isDirectory() ? { directory: true } : {}), size: info.size, mtimeMs: info.mtimeMs };
      } catch {
        out[at] = missing;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, paths.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// Registration

/** The part of main's bridge (main-manager.ts) the canvas registers on. */
export type CanvasBridge = {
  handle<C extends MainRequestChannel>(channel: C, handler: (data: MainRequestMap[C]["request"]) => MainRequestMap[C]["response"] | Promise<MainRequestMap[C]["response"]>): void;
};

export type CanvasIpcDeps = {
  /** This profile's userData: where thumbnails are cached, and a place cards may never read, except its Drafts (new projects live there). */
  userData: string;
  /** From projects.ts: the watcher's claim hook and the draft write barrier. */
  noteContent: CanvasFileDeps["noteContent"];
  startWrite: CanvasFileDeps["startWrite"];
  /** Electron's `nativeImage` (Quick Look thumbnails). */
  nativeImage: { createThumbnailFromPath: (path: string, size: { width: number; height: number }) => Promise<ThumbnailImage> };
  /** Electron's `shell`. */
  shell: CanvasShell;
  version?: string;
  // Defaults for the app; tests pass their own.
  files?: CanvasFiles;
  home?: string;
  now?: () => Date;
  fetch?: WebFetch;
  resolve?: Resolve;
};

/** What the canvas runs on in main, for the agent tools (canvas_read, canvas_edit) to share. */
export type CanvasServices = {
  files: CanvasFiles;
  thumbnails: CanvasThumbnails;
  linkPreviews: LinkPreviews;
  /** Whether a card's file may be read (not a credential store or private app data). */
  mayRead: (path: string) => Promise<boolean>;
};

let registered: CanvasServices | null = null;

/** The services `registerCanvasIpc` set up; throws before it ran. */
export function canvasServices(): CanvasServices {
  if (!registered) throw new Error("The canvas isn't set up yet.");
  return registered;
}

/** Handles every CANVAS_* channel; one call from main.ts. */
export function registerCanvasIpc(bridge: CanvasBridge, deps: CanvasIpcDeps): CanvasServices {
  const files = deps.files ?? createCanvasFiles({ noteContent: deps.noteContent, startWrite: deps.startWrite });
  const mayRead = canvasReadPolicy({ userData: deps.userData, home: deps.home });
  const web = { fetch: deps.fetch, resolve: deps.resolve, version: deps.version };
  const thumbnails = new CanvasThumbnails({
    cacheDir: join(deps.userData, THUMBNAIL_CACHE_DIR),
    createThumbnailFromPath: (path, size) => deps.nativeImage.createThumbnailFromPath(path, size),
    mayRead,
    ...web,
  });
  const linkPreviews = new LinkPreviews(web);
  const saveImage = createImageSaver({ project: (dir) => files.project(dir), startWrite: deps.startWrite, now: deps.now ?? (() => new Date()) });

  // The page's own writes: claimed, so the watcher does not hand them back.
  bridge.handle(MAIN_CHANNELS.CANVAS_READ, ({ dir }) => files.read(dir));
  bridge.handle(MAIN_CHANNELS.CANVAS_WRITE, ({ dir, text, base }) => files.write(dir, checkedText(text), checkedBase(base), { claim: true }));
  bridge.handle(MAIN_CHANNELS.CANVAS_BRIEF_READ, ({ dir }) => files.readBrief(dir));
  bridge.handle(MAIN_CHANNELS.CANVAS_BRIEF_WRITE, ({ dir, text, base }) => files.writeBrief(dir, checkedText(text), checkedBase(base), { claim: true }));
  bridge.handle(MAIN_CHANNELS.CANVAS_SAVE_IMAGE, (request) => saveImage(request));
  bridge.handle(MAIN_CHANNELS.CANVAS_THUMBNAIL, (request) => thumbnails.get(request));
  bridge.handle(MAIN_CHANNELS.CANVAS_LINK_PREVIEW, ({ url }) => linkPreviews.preview(url));
  bridge.handle(MAIN_CHANNELS.CANVAS_OPEN_FILE, ({ path }) => openCanvasFile(path, { shell: deps.shell }));
  bridge.handle(MAIN_CHANNELS.CANVAS_FILE_STATUS, ({ paths }) => canvasFileStatus(paths));

  registered = { files, thumbnails, linkPreviews, mayRead };
  return registered;
}

function checkedText(text: unknown): string {
  if (typeof text !== "string") throw new Error("A canvas write needs the file's text.");
  return text;
}

function checkedBase(base: unknown): string | null {
  if (base !== null && typeof base !== "string") throw new Error("A canvas write needs the digest it was made from, or null.");
  return base;
}
