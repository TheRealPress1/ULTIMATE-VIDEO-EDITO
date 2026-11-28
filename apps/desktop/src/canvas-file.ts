/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The project's planning Canvas on disk: canvas.json, and the brief.md its
// Brief card edits. Two writers share these files, the Canvas page and an
// agent (canvas_edit here, or its own file tools), and each writes the file
// whole, so a write says which version it was made from (`base`, the sha1
// of the bytes it read) and is refused when the file is no longer that
// version: the caller merges and retries instead of overwriting work it has
// not seen. The check and the write happen in one turn of a per-folder
// queue, inside the project's write barrier (`startWrite`, which saving or
// moving a draft waits for, and `withProjectLock`, which compiles and
// restores hold), so nothing of ours lands between them.
//
// The page's own writes are claimed with `noteContent` first, so the watcher
// does not hand them back as changes; an agent's are not, so the page hears
// of them. Everything with a side effect comes in as a dependency, so tests
// run on temp folders without Electron (projects.ts, which owns
// `noteContent` and `startWrite`, loads Electron).

import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { BRIEF_FILE, CANVAS_FILE, CANVAS_MAX_BYTES, parseCanvas } from "@diffusionstudio/dapi";

import { writeFileAtomic } from "./atomic";
import { withProjectLock } from "./project-write-transactions";

import type { CanvasFileRead, CanvasWriteResult } from "./canvas-types";

/** The largest brief.md the Brief card writes, in bytes; the same as a canvas. */
export const BRIEF_WRITE_MAX = CANVAS_MAX_BYTES;

/**
 * Above this a file is not read back for a CAS check or a read: neither file
 * is ever this big unless something else wrote it, and reading it whole into
 * memory to say so would be the wrong way to find out.
 */
const READ_MAX = 8 * 1024 * 1024;

// The files that make a folder a Blackout project (projects.ts `describe`
// finds its entry among ENTRY_FILES, or package.json names it). Copied: that
// module loads Electron.
const PROJECT_MARKERS = ["package.json", "index.tsx", "index.ts", "index.jsx", "index.js"];

export type CanvasFileDeps = {
  readFile: (path: string) => Promise<Buffer>;
  lstat: (path: string) => Promise<{ isFile(): boolean; isSymbolicLink(): boolean; size: number }>;
  /** Writes `text` whole (temp file + rename); see atomic.ts. */
  writeFileAtomic: (path: string, text: string) => Promise<void>;
  /** Marks a write into `dir` as running; returns its "done" (projects.ts). */
  startWrite: (dir: string) => () => void;
  /** Runs `task` with the project's lock held (project-write-transactions.ts). */
  withProjectLock: <T>(dir: string, task: () => Promise<T>) => Promise<T>;
  /** Claims the content about to land at `path`, so the watcher keeps quiet about it (projects.ts). */
  noteContent: (path: string, text: string | null) => void;
};

export type CanvasWriteOptions = {
  /**
   * True for the Canvas page's own writes (the page already shows them, so
   * the watcher must not report them back); false for an agent's
   * (`canvas_edit`), which the page has to hear about.
   */
  claim: boolean;
};

/** The sha1 (hex) of `content`'s bytes: a file's digest, as the watcher computes it. */
export const canvasDigest = (content: string | Buffer): string => createHash("sha1").update(content).digest("hex");

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === "ENOENT" || (error as NodeJS.ErrnoException)?.code === "ENOTDIR";

/** An empty canvas: no items and nothing else worth a file. */
function emptyCanvas(text: string): boolean {
  const parsed = parseCanvas(text);
  return parsed.ok && parsed.canvas.items.length === 0 && Object.keys(parsed.canvas).every((key) => key === "version" || key === "items");
}

export class CanvasFiles {
  private readonly deps: CanvasFileDeps;
  /** The tail of each folder's queue of reads-then-writes, by resolved folder. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(deps: CanvasFileDeps) {
    this.deps = deps;
  }

  /** canvas.json as it is now; both null when the project has none yet. */
  async read(dir: string): Promise<CanvasFileRead> {
    const folder = await this.project(dir);
    return this.current(join(folder, CANVAS_FILE));
  }

  /**
   * Replaces canvas.json with `text` if it still is version `base` (null:
   * if there is none). Throws, writing nothing, when `dir` is not a project
   * or `text` is not a canvas parseCanvas reads (or is over CANVAS_MAX_BYTES).
   */
  write(dir: string, text: string, base: string | null, options: CanvasWriteOptions): Promise<CanvasWriteResult> {
    return this.swap(dir, CANVAS_FILE, text, base, options, () => {
      if (Buffer.byteLength(text) > CANVAS_MAX_BYTES) throw new Error(`The canvas is larger than ${CANVAS_MAX_BYTES / 1_000_000} MB; ${CANVAS_FILE} was not written.`);
      const parsed = parseCanvas(text);
      if (!parsed.ok) throw new Error(`Not a canvas; ${CANVAS_FILE} was not written. ${parsed.error}`);
      return emptyCanvas(text);
    });
  }

  /** brief.md as it is now; both null when the project has none. */
  async readBrief(dir: string): Promise<CanvasFileRead> {
    const folder = await this.project(dir);
    return this.current(join(folder, BRIEF_FILE));
  }

  /** Replaces brief.md with `text` if it still is version `base`, like `write`. Any text is a brief. */
  writeBrief(dir: string, text: string, base: string | null, options: CanvasWriteOptions): Promise<CanvasWriteResult> {
    return this.swap(dir, BRIEF_FILE, text, base, options, () => {
      if (Buffer.byteLength(text) > BRIEF_WRITE_MAX) throw new Error(`The brief is larger than ${BRIEF_WRITE_MAX / 1_000_000} MB; ${BRIEF_FILE} was not written.`);
      return !text.trim();
    });
  }

  /**
   * The compare-and-swap. `check` validates the text (throwing to refuse it)
   * and says whether it is empty, which is only written over a file that
   * exists: opening a project must never leave a file it did not need.
   */
  private swap(dir: string, name: string, text: string, base: string | null, options: CanvasWriteOptions, check: () => boolean): Promise<CanvasWriteResult> {
    // Before the first await, so a save or move of the draft that starts
    // after this call waits for it (see projects.ts `startWrite`).
    const finish = this.deps.startWrite(dir);
    const run = async (): Promise<CanvasWriteResult> => {
      try {
        const empty = check();
        const folder = await this.project(dir);
        const path = join(folder, name);
        return await this.deps.withProjectLock(folder, async () => {
          const current = await this.current(path);
          if (current.digest !== base) return { status: "conflict", text: current.text, digest: current.digest };
          if (current.digest === null && empty) return { status: "ok", digest: null };
          const digest = canvasDigest(text);
          if (digest === current.digest) return { status: "ok", digest };
          if (options.claim) this.deps.noteContent(path, text);
          await this.deps.writeFileAtomic(path, text);
          return { status: "ok", digest };
        });
      } finally {
        finish();
      }
    };
    return this.enqueue(dir, run);
  }

  /** Runs `task` after every earlier task for the same folder, however they ended. */
  private enqueue<T>(dir: string, task: () => Promise<T>): Promise<T> {
    const key = isAbsolute(dir) ? resolve(dir) : dir;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.queues.set(key, next);
    void next.catch(() => {}).finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return next;
  }

  /** `dir` as an absolute folder that is a Blackout project, or a thrown error saying why not. */
  private async project(dir: string): Promise<string> {
    if (typeof dir !== "string" || !isAbsolute(dir) || dir.includes("\0")) throw new Error(`Not a project folder: ${String(dir)}`);
    const folder = resolve(dir);
    for (const marker of PROJECT_MARKERS) {
      try {
        if ((await this.deps.lstat(join(folder, marker))).isFile()) return folder;
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    throw new Error(`${folder} is not a Blackout project (no package.json or index.tsx).`);
  }

  /** The text and digest at `path`, refusing anything but a regular file there. */
  private async current(path: string): Promise<CanvasFileRead> {
    let info: Awaited<ReturnType<CanvasFileDeps["lstat"]>>;
    try {
      info = await this.deps.lstat(path);
    } catch (error) {
      if (missing(error)) return { text: null, digest: null };
      throw error;
    }
    // A link could point anywhere (a write would replace the link, a read
    // would hand out what it points at), and a folder is not a file.
    if (info.isSymbolicLink() || !info.isFile()) throw new Error(`${path} is not a regular file; move it aside to use the canvas.`);
    if (info.size > READ_MAX) throw new Error(`${path} is too large to read (${Math.round(info.size / 1024 / 1024)} MB).`);
    const bytes = await this.deps.readFile(path);
    return { text: bytes.toString("utf8"), digest: canvasDigest(bytes) };
  }
}

/**
 * The CanvasFiles main uses: the real file system, writes and lock, with
 * the watcher's claim hook and the draft write barrier from projects.ts:
 * `createCanvasFiles({ noteContent, startWrite })`.
 */
export function createCanvasFiles(hooks: Pick<CanvasFileDeps, "noteContent" | "startWrite"> & Partial<CanvasFileDeps>): CanvasFiles {
  return new CanvasFiles({ readFile: (path) => readFile(path), lstat: (path) => lstat(path), writeFileAtomic, withProjectLock, ...hooks });
}
