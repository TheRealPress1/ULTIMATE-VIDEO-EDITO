/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Canvas card thumbnails: width buckets, the userData cache (hits, restarts,
// eviction), the files that are never read (cloud-only, sensitive, folders),
// and web images through the guarded fetch. Temp folders and synthetic
// bytes; Quick Look and the network are fakes.

import { mkdir, mkdtemp, readdir, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CanvasThumbnails, canvasReadPolicy, thumbnailWidth } from "./canvas-thumbnails";

import type { CanvasThumbnailOptions, ThumbnailImage } from "./canvas-thumbnails";

const PUBLIC = async () => [{ address: "93.184.216.34", family: 4 as const }];
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

let root: string;
let home: string;
let userData: string;
let cacheDir: string;
let footage: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canvas-thumbnails-"));
  home = join(root, "home");
  userData = join(root, "userData");
  cacheDir = join(userData, "canvas-thumbnails");
  footage = join(home, "Movies", "Nike ad");
  await mkdir(footage, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A Quick Look result: its JPEG names its size, so tests can tell what was made. */
function picture(width: number, height: number, empty = false): ThumbnailImage {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    resize: (options) => picture(options.width!, Math.round((height * options.width!) / width)),
    toJPEG: () => Buffer.from(`jpeg ${width}x${height}`),
  };
}

const text = (data: Uint8Array | undefined) => (data ? Buffer.from(data).toString() : undefined);

function thumbnails(options: Partial<CanvasThumbnailOptions> = {}) {
  let clock = 1_000_000;
  const quickLook = vi.fn(async (_path: string, size: { width: number; height: number }) => picture(size.width, Math.round(size.width * 0.5625)));
  const fetch = vi.fn(async (_url: string, _init: { signal: AbortSignal; headers: Record<string, string> }) => new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
  const service = new CanvasThumbnails({
    cacheDir,
    createThumbnailFromPath: quickLook,
    mayRead: canvasReadPolicy({ userData, home }),
    fetch,
    resolve: PUBLIC,
    now: () => (clock += 1000),
    ...options,
  });
  return { service, quickLook, fetch, advance: (ms: number) => { clock += ms; } };
}

async function file(path: string, content = "synthetic media"): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
  return path;
}

describe("thumbnailWidth", () => {
  it("rounds up to the next bucket and stops at the largest", () => {
    expect([1, 128, 129, 300, 301, 600, 601, 1200, 5000].map(thumbnailWidth)).toEqual([128, 128, 300, 300, 600, 600, 1200, 1200, 1200]);
  });

  it("refuses a width that is not a positive number", () => {
    for (const width of [0, -1, Number.NaN, Infinity, "300", undefined]) expect(() => thumbnailWidth(width)).toThrow("width");
  });
});

describe("CanvasThumbnails, files", () => {
  it("makes a JPEG through Quick Look at the bucket width, and serves it from the cache after", async () => {
    const clip = await file(join(footage, "interview_02.mov"));
    const { service, quickLook } = thumbnails();
    const first = await service.get({ path: clip, width: 250 });
    expect(first).toEqual({ data: expect.any(Uint8Array), mime: "image/jpeg" });
    expect(text(first?.data)).toBe("jpeg 300x169");
    expect(quickLook).toHaveBeenCalledTimes(1);
    expect(quickLook.mock.calls[0]![1]).toEqual({ width: 300, height: 600 });

    expect(text((await service.get({ path: clip, width: 300 }))?.data)).toBe("jpeg 300x169");
    expect(quickLook).toHaveBeenCalledTimes(1);
    // Another width is another thumbnail.
    expect(text((await service.get({ path: clip, width: 1000 }))?.data)).toBe("jpeg 1200x675");
    expect(quickLook).toHaveBeenCalledTimes(2);

    // A restart reads the folder back instead of asking Quick Look again.
    const restarted = thumbnails();
    expect(text((await restarted.service.get({ path: clip, width: 300 }))?.data)).toBe("jpeg 300x169");
    expect(restarted.quickLook).not.toHaveBeenCalled();
    expect((await readdir(cacheDir)).sort()).toHaveLength(2);
  });

  it("shrinks what Quick Look made wider than asked", async () => {
    const photo = await file(join(footage, "still.heic"));
    const { service } = thumbnails({ createThumbnailFromPath: async () => picture(2400, 1600) });
    expect(text((await service.get({ path: photo, width: 600 }))?.data)).toBe("jpeg 600x400");
  });

  it("makes a new one when the file changes", async () => {
    const clip = await file(join(footage, "a.mov"));
    const { service, quickLook } = thumbnails();
    await service.get({ path: clip, width: 128 });
    await writeFile(clip, "a longer synthetic clip");
    await utimes(clip, new Date(2_000_000_000_000), new Date(2_000_000_000_000));
    await service.get({ path: clip, width: 128 });
    expect(quickLook).toHaveBeenCalledTimes(2);
  });

  it("never reads a cloud-only file, a folder or a missing path", async () => {
    const cloud = await file(join(footage, "in-icloud.mov"), "");
    // A file with a size and no blocks on disk is what iCloud leaves until it downloads one.
    await truncate(cloud, 4 * 1024 * 1024);
    const { service, quickLook } = thumbnails();
    expect(await service.get({ path: cloud, width: 300 })).toBeNull();
    expect(await service.get({ path: footage, width: 300 })).toBeNull();
    expect(await service.get({ path: join(footage, "gone.mov"), width: 300 })).toBeNull();
    expect(quickLook).not.toHaveBeenCalled();
  });

  it("never reads credential stores, this app's data or Claude's folder, even through a link", async () => {
    const refused = [
      await file(join(home, ".ssh", "id_ed25519.png")),
      await file(join(home, ".aws", "credentials.png")),
      await file(join(home, ".gnupg", "key.png")),
      await file(join(home, "Library", "Keychains", "login.png")),
      await file(join(home, ".codex", "sessions", "x.png")),
      await file(join(home, ".claude", "skills", "x.png")),
      await file(join(userData, "agent-chat", "transcript.png")),
      await file(join(userData, "services", "keys.png")),
    ];
    const disguised = join(footage, "brief.pdf");
    await symlink(join(home, ".ssh", "id_ed25519.png"), disguised);
    const allowed = await file(join(footage, "ok.png"));
    const { service, quickLook } = thumbnails();
    for (const path of [...refused, disguised]) expect(await service.get({ path, width: 300 }), path).toBeNull();
    expect(quickLook).not.toHaveBeenCalled();
    expect(await service.get({ path: allowed, width: 300 })).not.toBeNull();
    expect(quickLook).toHaveBeenCalledTimes(1);
  });

  it("reads a draft's files, the one part of userData that is the user's, and nothing else there", async () => {
    // A new project lives in userData/Drafts until it is saved (projects.ts draftsRoot).
    const draft = join(userData, "Drafts", "a1b2c3");
    const pasted = await file(join(draft, "canvas-files", "Pasted image 1.png"));
    const downloaded = await file(join(draft, "assets", "reference", "ref.mp4"));
    const refused = [
      await file(join(userData, "agent-chat", "transcript.png")),
      await file(join(userData, "Local Storage", "leveldb", "x.png")),
      await file(join(userData, "Preferences.png")),
      await file(join(cacheDir, "thumb.png")),
    ];
    const smuggled = join(draft, "canvas-files", "transcript.png");
    await symlink(join(userData, "agent-chat", "transcript.png"), smuggled);
    const { service, quickLook } = thumbnails();
    for (const path of [...refused, smuggled]) expect(await service.get({ path, width: 300 }), path).toBeNull();
    expect(quickLook).not.toHaveBeenCalled();
    for (const path of [pasted, downloaded]) expect(await service.get({ path, width: 300 }), path).not.toBeNull();
    expect(quickLook).toHaveBeenCalledTimes(2);
    // A store made after the policy was set up is private too.
    const later = await file(join(userData, "new-store", "x.png"));
    expect(await service.get({ path: later, width: 300 })).toBeNull();
  });

  it("refuses a relative path or one with a NUL", async () => {
    const { service } = thumbnails();
    await expect(service.get({ path: "Movies/a.mov", width: 300 })).rejects.toThrow("full path");
    await expect(service.get({ path: `${footage}/a\0.mov`, width: 300 })).rejects.toThrow("full path");
    await expect(service.get({ width: 300 } as never)).rejects.toThrow("file path or a web address");
  });

  it("makes two at a time, and one for cards that ask for the same thumbnail together", async () => {
    const clips = await Promise.all(["1", "2", "3", "4", "5"].map((name) => file(join(footage, `${name}.mov`))));
    let active = 0;
    let most = 0;
    const quickLook = vi.fn(async (_path: string, size: { width: number }) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return picture(size.width, size.width);
    });
    const { service } = thumbnails({ createThumbnailFromPath: quickLook });
    const results = await Promise.all([...clips, clips[0]!, clips[0]!].map((path) => service.get({ path, width: 128 })));
    expect(results.every((result) => result !== null)).toBe(true);
    expect(most).toBe(2);
    expect(quickLook).toHaveBeenCalledTimes(5);
  });

  it("gives null when Quick Look fails, is empty or hangs, and asks again only once the file changes", async () => {
    const broken = await file(join(footage, "broken.mxf"));
    const failing = vi.fn(async () => { throw new Error("Failed to get thumbnail"); });
    const first = thumbnails({ createThumbnailFromPath: failing });
    expect(await first.service.get({ path: broken, width: 300 })).toBeNull();
    expect(await first.service.get({ path: broken, width: 300 })).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    await writeFile(broken, "fixed synthetic clip");
    await first.service.get({ path: broken, width: 300 });
    expect(failing).toHaveBeenCalledTimes(2);

    const empty = thumbnails({ createThumbnailFromPath: async () => picture(0, 0, true) });
    expect(await empty.service.get({ path: broken, width: 300 })).toBeNull();

    const stuck = thumbnails({ createThumbnailFromPath: () => new Promise<never>(() => {}), timeouts: { quickLook: 10 } });
    const other = await file(join(footage, "other.mov"));
    expect(await stuck.service.get({ path: broken, width: 300 })).toBeNull();
    expect(await stuck.service.get({ path: other, width: 300 })).toBeNull();
    expect(await readdir(cacheDir).catch(() => [])).toEqual([]);
  });

  it("evicts the least recently used down under the cap, and nothing that is not a thumbnail", async () => {
    // Each thumbnail is 12 bytes ("jpeg 128x128"), so 40 bytes holds three; a fourth evicts down to 36.
    const quickLook = async (_path: string, size: { width: number }) => picture(size.width, size.width);
    const { service } = thumbnails({ cacheMax: 40, createThumbnailFromPath: quickLook });
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "notes.txt"), "not ours to delete, whatever it is");
    const clips = await Promise.all(["a", "b", "c", "d"].map((name) => file(join(footage, `${name}.mov`))));
    for (const path of clips.slice(0, 3)) await service.get({ path, width: 128 });
    // Seen again, so b is now the oldest.
    await service.get({ path: clips[0]!, width: 128 });
    await service.get({ path: clips[3]!, width: 128 });
    const names = await readdir(cacheDir);
    expect(names).toContain("notes.txt");
    expect(names.filter((name) => name.endsWith(".jpg"))).toHaveLength(3);

    const counted = vi.fn(quickLook);
    const after = thumbnails({ cacheMax: 40, createThumbnailFromPath: counted });
    for (const path of [clips[0]!, clips[2]!, clips[3]!]) await after.service.get({ path, width: 128 });
    expect(counted).not.toHaveBeenCalled();
    await after.service.get({ path: clips[1]!, width: 128 });
    expect(counted).toHaveBeenCalledTimes(1);
  });
});

describe("CanvasThumbnails, web images", () => {
  it("fetches a picture once, as its bytes say it is, and keeps it", async () => {
    const { service, fetch } = thumbnails();
    expect(await service.get({ url: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg", width: 300 })).toEqual({ data: JPEG, mime: "image/jpeg" });
    expect(await service.get({ url: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg#x", width: 1200 })).toEqual({ data: JPEG, mime: "image/jpeg" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![1].headers["user-agent"]).toMatch(/^Blackout\//);

    const restarted = thumbnails({ fetch: vi.fn(async () => { throw new Error("offline"); }) });
    expect(await restarted.service.get({ url: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg", width: 300 })).toEqual({ data: JPEG, mime: "image/jpeg" });
  });

  it("follows redirects, checking every hop, and gives up after four", async () => {
    const hops = (count: number, last: string) => vi.fn(async (url: string) => {
      const at = Number(new URL(url).searchParams.get("hop") ?? 0);
      if (at < count) return new Response(null, { status: 302, headers: { location: `/img?hop=${at + 1}` } });
      if (last) return new Response(null, { status: 301, headers: { location: last } });
      return new Response(PNG, { headers: { "content-type": "image/png" } });
    });
    const four = thumbnails({ fetch: hops(4, "") });
    expect(await four.service.get({ url: "https://cdn.example/img", width: 300 })).toEqual({ data: PNG, mime: "image/png" });
    // Separate addresses: the cache folder outlives each service.
    const five = thumbnails({ fetch: hops(5, "") });
    expect(await five.service.get({ url: "https://cdn.example/img?five", width: 300 })).toBeNull();
    // A hop into the local network is refused before it is asked.
    const toRouter = hops(0, "http://192.168.1.1/admin.png");
    const inside = thumbnails({ fetch: toRouter });
    expect(await inside.service.get({ url: "https://cdn.example/img?inside", width: 300 })).toBeNull();
    expect(toRouter.mock.calls.map(([url]) => url)).toEqual(["https://cdn.example/img?inside"]);
  });

  it("refuses private hosts and other schemes without asking the network", async () => {
    const { service, fetch } = thumbnails();
    for (const url of ["http://localhost:5173/x.png", "http://10.0.0.2/x.png", "http://printer.local/x.png", "file:///etc/hosts", "javascript:alert(1)", "not a url"]) {
      expect(await service.get({ url, width: 300 }), url).toBeNull();
    }
    const rebinding = thumbnails({ resolve: async () => [{ address: "127.0.0.1", family: 4 as const }] });
    expect(await rebinding.service.get({ url: "https://evil.example/x.png", width: 300 })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(rebinding.fetch).not.toHaveBeenCalled();
  });

  it("keeps only pictures it can show, and only small enough ones", async () => {
    const cases: Array<[string, () => Response]> = [
      ["page", () => new Response("<html><head><title>x</title></head></html>", { headers: { "content-type": "text/html" } })],
      ["svg", () => new Response("<svg xmlns='http://www.w3.org/2000/svg'></svg>", { headers: { "content-type": "image/svg+xml" } })],
      ["mislabelled", () => new Response("<html></html>", { headers: { "content-type": "image/jpeg" } })],
      ["declared big", () => new Response(JPEG, { headers: { "content-type": "image/jpeg", "content-length": String(9 * 1024 * 1024) } })],
      ["streams big", () => new Response(new Uint8Array(9 * 1024 * 1024).fill(0xff), { headers: { "content-type": "image/jpeg" } })],
      ["missing", () => new Response("no", { status: 404, headers: { "content-type": "image/jpeg" } })],
    ];
    for (const [name, respond] of cases) {
      const { service } = thumbnails({ fetch: vi.fn(async () => respond()) });
      expect(await service.get({ url: `https://cdn.example/${encodeURIComponent(name)}`, width: 300 }), name).toBeNull();
    }
  });

  it("reads nothing of a response that says it is not a picture", async () => {
    let pulled = 0;
    const video = () => new Response(new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(64 * 1024).fill(0xff)); } }), { headers: { "content-type": "video/mp4" } });
    const { service } = thumbnails({ fetch: vi.fn(async () => video()) });
    expect(await service.get({ url: "https://cdn.example/clip.mp4", width: 300 })).toBeNull();
    expect(pulled).toBeLessThanOrEqual(2);
  });

  it("asks again for a web image that failed only after a while", async () => {
    let up = false;
    const fetch = vi.fn(async () => (up ? new Response(JPEG) : new Response("busy", { status: 503 })));
    const { service, advance } = thumbnails({ fetch });
    expect(await service.get({ url: "https://cdn.example/a.jpg", width: 300 })).toBeNull();
    up = true;
    expect(await service.get({ url: "https://cdn.example/a.jpg", width: 300 })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    advance(11 * 60_000);
    expect(await service.get({ url: "https://cdn.example/a.jpg", width: 300 })).toEqual({ data: JPEG, mime: "image/jpeg" });
  });
});
