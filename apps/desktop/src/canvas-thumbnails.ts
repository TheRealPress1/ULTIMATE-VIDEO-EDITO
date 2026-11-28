/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The pictures on the planning Canvas's cards: a Quick Look thumbnail of a
// file anywhere on the computer (video, photo, PDF, document), or a link
// card's preview image from the web. The renderer cannot point an <img> at
// a file (dev and packaged load from different origins), so main sends the
// bytes, sized to the card: JPEG at a few fixed widths, so a zoom reuses
// what is already made. They are kept in this profile's userData, never
// beside the footage (the user's folders are theirs) and never in the
// project's cache/, which the library prunes of ids it does not know.
//
// A canvas.json is anyone's text (an agent writes it, a shared project
// carries it), so a card's path is not trusted: files whose bytes are still
// in iCloud are left alone (reading them would download them), and so are
// credential stores and private app data, the places the agents' own file
// tools are kept out of. Web images come through the same public-only,
// redirect-checked fetch as the media tools, and only pictures are kept.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { decideRead } from "@diffusionstudio/agent-chat/host/policy";

import { TEMP_PREFIX, tempPathFor } from "./atomic";
import { assertBrowsablePath, isCloudOnly } from "./media-browser";
import { fetchPublic, readCapped } from "./media-search";
import { pinnedFetch } from "./web-media";
import { SNIFF_BYTES, sniff } from "./web-media-sniff";
import { checkWebUrl, systemResolve } from "./web-media-url";

import type { Stats } from "node:fs";
import type { CanvasThumbnail, CanvasThumbnailRequest } from "./canvas-types";
import type { WebFetch } from "./web-media";
import type { Resolve } from "./web-media-url";

const MB = 1024 * 1024;

/** The widths thumbnails are made at, in pixels: a request gets the smallest that is at least as wide (the library's AssetThumbnail buckets). */
export const THUMBNAIL_WIDTHS = [128, 300, 600, 1200] as const;
/** How much the cache folder holds before the least recently used thumbnails go. */
export const THUMBNAIL_CACHE_MAX = 200 * MB;
/** The largest web image fetched for a link card. */
export const URL_IMAGE_MAX = 8 * MB;
/** The cache folder's name under userData. */
export const THUMBNAIL_CACHE_DIR = "canvas-thumbnails";

const JPEG_QUALITY = 82;
const URL_REDIRECTS = 4;
const TIMEOUTS = { url: 8_000, quickLook: 20_000 };
/** A web image that failed is not asked for again for this long; a file's failure lasts until it changes. */
const URL_MISS_MS = 10 * 60_000;
const MISSES_MAX = 2000;
/** Web images kept as they come, by the type their bytes show; the rest are not pictures a card shows. */
const WEB_TYPES = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["image/gif", "gif"], ["image/avif", "avif"]]);
const MIME_OF: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };
/** The only names the cache holds, and so the only files it ever deletes. */
const CACHE_NAME = /^([0-9a-f]{40})\.(jpg|png|webp|gif|avif)$/;

/** The part of Electron's NativeImage a thumbnail needs. */
export type ThumbnailImage = {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: "good" | "better" | "best" }): ThumbnailImage;
  toJPEG(quality: number): Buffer;
};

export type CanvasThumbnailOptions = {
  /** Where thumbnails are kept: `userData/canvas-thumbnails`. */
  cacheDir: string;
  /** Quick Look (`nativeImage.createThumbnailFromPath`): the file's picture fitted in `size`. */
  createThumbnailFromPath: (path: string, size: { width: number; height: number }) => Promise<ThumbnailImage>;
  /** Whether a file may be read for its picture (see `canvasReadPolicy`). */
  mayRead: (path: string) => Promise<boolean>;
  /** What web images are fetched with; never Electron's `net.fetch`, which sends the session's cookies. */
  fetch?: WebFetch;
  resolve?: Resolve;
  now?: () => number;
  cacheMax?: number;
  /** How many Quick Look thumbnails are made at once. */
  concurrency?: number;
  timeouts?: Partial<typeof TIMEOUTS>;
  version?: string;
};

/** The folder in userData new projects live in until they are saved (projects.ts `draftsRoot`). */
const DRAFTS_DIR = "Drafts";

/**
 * Whether the canvas may read a file for its preview: anywhere except the
 * credential stores and private app data the agents' file tools may not
 * read (automatic-policy.ts `decideRead`: ~/.ssh, ~/.aws, ~/.gnupg,
 * keychains, browser profiles, ~/.codex and Claude's stores), plus this
 * app's userData (chats, keys, caches, Chromium's storage) and all of
 * ~/.claude. The drafts in userData are the user's own projects, whose
 * Canvas shows their own files, so they are the one part left readable.
 */
export function canvasReadPolicy(options: { userData: string; home?: string }): (path: string) => Promise<boolean> {
  const home = options.home ?? homedir();
  return async (path) => {
    const privateDirs = [...(await appStores(options.userData)), join(home, ".claude")];
    return (await decideRead({ cwd: dirname(path), path, home, privateDirs })).allow;
  };
}

/**
 * Everything in userData but the drafts, listed on each ask rather than
 * named, so a store added later is private from its first day. All of
 * userData when it cannot be listed.
 */
async function appStores(userData: string): Promise<string[]> {
  try {
    return (await readdir(userData)).filter((name) => name !== DRAFTS_DIR).map((name) => join(userData, name));
  } catch {
    return [userData];
  }
}

/** The width a thumbnail of about `width` pixels is made at. */
export function thumbnailWidth(width: unknown): number {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) throw new Error("A thumbnail needs a width in pixels.");
  return THUMBNAIL_WIDTHS.find((bucket) => bucket >= width) ?? THUMBNAIL_WIDTHS[THUMBNAIL_WIDTHS.length - 1]!;
}

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

/** Runs at most `limit` tasks at a time, in the order they ask (as media-browser.ts does). */
function limiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/** `promise`, or null once `ms` pass; Quick Look cannot be canceled, so a stuck one only loses its slot. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

type Made = { bytes: Uint8Array; ext: string };
type Entry = { name: string; size: number; used: number };

/**
 * The thumbnails on disk, by key: an index read from the folder once, then
 * kept, so a lookup is a map read and eviction needs no listing. Least
 * recently used goes first, down to 90% of the cap.
 */
class ThumbnailCache {
  private readonly dir: string;
  private readonly max: number;
  private readonly now: () => number;
  private entries: Promise<Map<string, Entry>> | undefined;
  private total = 0;

  constructor(dir: string, max: number, now: () => number) {
    this.dir = dir;
    this.max = max;
    this.now = now;
  }

  async read(key: string): Promise<Made | null> {
    const entries = await this.load();
    const entry = entries.get(key);
    if (!entry) return null;
    const path = join(this.dir, entry.name);
    try {
      const bytes = await readFile(path);
      entry.used = this.now();
      // The clock survives a restart in the file's times, which the index is rebuilt from.
      void utimes(path, new Date(entry.used), new Date(entry.used)).catch(() => {});
      return { bytes: new Uint8Array(bytes), ext: CACHE_NAME.exec(entry.name)![2]! };
    } catch {
      this.forget(entries, key);
      return null;
    }
  }

  async write(key: string, made: Made): Promise<void> {
    const entries = await this.load();
    const name = `${key}.${made.ext}`;
    const path = join(this.dir, name);
    const temp = tempPathFor(path);
    try {
      await writeFile(temp, made.bytes, { flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    const previous = entries.get(key);
    if (previous) {
      this.forget(entries, key);
      if (previous.name !== name) await unlink(join(this.dir, previous.name)).catch(() => {});
    }
    entries.set(key, { name, size: made.bytes.byteLength, used: this.now() });
    this.total += made.bytes.byteLength;
    await this.evict(entries, key);
  }

  private forget(entries: Map<string, Entry>, key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    this.total -= entry.size;
  }

  private async evict(entries: Map<string, Entry>, keep: string): Promise<void> {
    if (this.total <= this.max) return;
    const target = this.max * 0.9;
    const oldest = [...entries].filter(([key]) => key !== keep).sort(([, a], [, b]) => a.used - b.used);
    for (const [key, entry] of oldest) {
      if (this.total <= target) break;
      this.forget(entries, key);
      await unlink(join(this.dir, entry.name)).catch(() => {});
    }
  }

  private load(): Promise<Map<string, Entry>> {
    this.entries ??= (async () => {
      const entries = new Map<string, Entry>();
      await mkdir(this.dir, { recursive: true });
      for (const name of await readdir(this.dir)) {
        // A write that never finished: ours, in our folder.
        if (name.startsWith(TEMP_PREFIX)) {
          await unlink(join(this.dir, name)).catch(() => {});
          continue;
        }
        const match = CACHE_NAME.exec(name);
        if (!match) continue;
        try {
          const info = await stat(join(this.dir, name));
          entries.set(match[1]!, { name, size: info.size, used: Math.max(info.atimeMs, info.mtimeMs) });
          this.total += info.size;
        } catch {
          // Gone since the listing.
        }
      }
      return entries;
    })().catch((error: unknown) => {
      // A folder that could not be made now may be later; ask again next time.
      this.entries = undefined;
      this.total = 0;
      throw error;
    });
    return this.entries;
  }
}

export class CanvasThumbnails {
  private readonly cache: ThumbnailCache;
  private readonly slot: ReturnType<typeof limiter>;
  private readonly fetch: WebFetch;
  private readonly resolve: Resolve;
  private readonly now: () => number;
  private readonly timeouts: typeof TIMEOUTS;
  private readonly userAgent: string;
  /** Work under way, by key, so cards asking for the same thumbnail share one. */
  private readonly pending = new Map<string, Promise<CanvasThumbnail>>();
  /** Keys that gave no picture, with when to try again (Infinity: until the file changes, which changes its key). */
  private readonly misses = new Map<string, number>();

  private readonly options: CanvasThumbnailOptions;

  constructor(options: CanvasThumbnailOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.cache = new ThumbnailCache(options.cacheDir, options.cacheMax ?? THUMBNAIL_CACHE_MAX, this.now);
    this.slot = limiter(options.concurrency ?? 2);
    this.resolve = options.resolve ?? systemResolve;
    this.fetch = options.fetch ?? pinnedFetch(this.resolve);
    this.timeouts = { ...TIMEOUTS, ...options.timeouts };
    this.userAgent = `Blackout/${options.version ?? "dev"} (desktop video editor)`;
  }

  /** A card's picture: of `path` (absolute) through Quick Look, or of the web image at `url`; null when there is none to show. */
  async get(request: CanvasThumbnailRequest): Promise<CanvasThumbnail> {
    const width = thumbnailWidth(request?.width);
    if ("path" in request && request.path !== undefined) return this.ofPath(request.path, width);
    if ("url" in request && typeof request.url === "string") return this.ofUrl(request.url);
    throw new Error("A thumbnail needs a file path or a web address.");
  }

  private async ofPath(path: string, width: number): Promise<CanvasThumbnail> {
    assertBrowsablePath(path);
    let real: string;
    let info: Stats;
    try {
      real = await realpath(path);
      info = await stat(real);
    } catch {
      return null;
    }
    // Folders and bundles get a tile, and a cloud-only file's bytes must not be asked for.
    if (!info.isFile() || isCloudOnly(info)) return null;
    const key = sha1(`file\0${real}\0${info.size}\0${info.mtimeMs}\0${width}`);
    return this.cached(key, Infinity, async () => {
      if (!(await this.options.mayRead(path))) return null;
      return this.slot(async () => {
        // As wide as asked and up to twice as tall, so a portrait clip is as wide as a landscape one.
        const image = await within(this.options.createThumbnailFromPath(real, { width, height: width * 2 }), this.timeouts.quickLook);
        if (!image || image.isEmpty()) return null;
        const fitted = image.getSize().width > width ? image.resize({ width, quality: "good" }) : image;
        const jpeg = fitted.toJPEG(JPEG_QUALITY);
        return jpeg.byteLength ? { bytes: new Uint8Array(jpeg), ext: "jpg" } : null;
      });
    });
  }

  private async ofUrl(value: string): Promise<CanvasThumbnail> {
    let start: URL;
    try {
      start = checkWebUrl(value);
    } catch {
      return null;
    }
    return this.cached(sha1(`url\0${start.href}`), URL_MISS_MS, async () => {
      const signal = AbortSignal.timeout(this.timeouts.url);
      const fetched = await fetchPublic(start, {
        fetch: this.fetch, resolve: this.resolve, signal, redirects: URL_REDIRECTS,
        headers: { "user-agent": this.userAgent, accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1" },
      });
      if (!fetched) return null;
      const { response } = fetched;
      const type = (response.headers.get("content-type") ?? "").toLowerCase();
      // A page or a video is not read to find that out; a picture says so or says nothing.
      const declared = !type || type.startsWith("image/") || type.startsWith("application/octet-stream") || type.startsWith("binary/octet-stream");
      if (!response.ok || !declared || Number(response.headers.get("content-length")) > URL_IMAGE_MAX) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      const bytes = await readCapped(response, URL_IMAGE_MAX);
      if (!bytes) return null;
      const sniffed = sniff(bytes.subarray(0, SNIFF_BYTES));
      const ext = "mimeType" in sniffed ? WEB_TYPES.get(sniffed.mimeType) : undefined;
      return ext ? { bytes, ext } : null;
    });
  }

  /** The cached picture for `key`, else `make`'s, kept for next time; a miss is remembered for `missFor` ms. */
  private async cached(key: string, missFor: number, make: () => Promise<Made | null>): Promise<CanvasThumbnail> {
    const retry = this.misses.get(key);
    if (retry !== undefined && retry > this.now()) return null;
    const running = this.pending.get(key);
    if (running) return running;
    const work = (async (): Promise<CanvasThumbnail> => {
      const hit = await this.cache.read(key).catch(() => null);
      if (hit) return { data: hit.bytes, mime: MIME_OF[hit.ext]! };
      const made = await make().catch(() => null);
      if (!made) {
        if (this.misses.size >= MISSES_MAX) this.misses.delete(this.misses.keys().next().value!);
        this.misses.set(key, this.now() + missFor);
        return null;
      }
      this.misses.delete(key);
      // A cache that cannot be written still shows the picture.
      await this.cache.write(key, made).catch(() => {});
      return { data: made.bytes, mime: MIME_OF[made.ext]! };
    })();
    this.pending.set(key, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(key) === work) this.pending.delete(key);
    }
  }
}
