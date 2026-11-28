/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { createThumbnailCache, widthBucket } from "./canvas-thumbnail-cache";

import type { CanvasThumbnail, CanvasThumbnailRequest } from "@desktop/canvas-types";

function harness(options: { capacity?: number; answer?: (request: CanvasThumbnailRequest) => CanvasThumbnail | Promise<CanvasThumbnail> } = {}) {
  const requests: CanvasThumbnailRequest[] = [];
  const live = new Set<string>();
  const revoked: string[] = [];
  let next = 0;
  const cache = createThumbnailCache({
    capacity: options.capacity,
    fetch: async (request) => {
      requests.push(request);
      return options.answer ? options.answer(request) : { data: new Uint8Array([1, 2, 3]), mime: "image/jpeg" };
    },
    createUrl: () => {
      const url = `blob:${++next}`;
      live.add(url);
      return url;
    },
    revokeUrl: (url) => {
      live.delete(url);
      revoked.push(url);
    },
  });
  return { cache, requests, live, revoked };
}

describe("canvas thumbnail cache", () => {
  it("rounds the on-screen width × DPR up to main's widths", () => {
    expect(widthBucket(100, 1)).toBe(128);
    expect(widthBucket(100, 2)).toBe(300);
    expect(widthBucket(300, 2)).toBe(600);
    expect(widthBucket(5000, 2)).toBe(1200);
    expect(widthBucket(0)).toBe(128);
    expect(widthBucket(Number.NaN)).toBe(128);
    expect(widthBucket(200, Number.NaN)).toBe(300);
  });

  it("asks main once per preview however many cards ask at once", async () => {
    const { cache, requests } = harness();
    const [a, b] = await Promise.all([cache.load({ path: "/a.mov" }, 300), cache.load({ path: "/a.mov" }, 300)]);
    expect(a).toBe("blob:1");
    expect(b).toBe("blob:1");
    expect(await cache.load({ path: "/a.mov" }, 300)).toBe("blob:1");
    expect(requests).toEqual([{ path: "/a.mov", width: 300 }]);
    await cache.load({ url: "https://i.ytimg.com/vi/x/hq.jpg" }, 300);
    expect(requests[1]).toEqual({ url: "https://i.ytimg.com/vi/x/hq.jpg", width: 300 });
  });

  it("keeps a 'none' so a card without a preview does not ask again, and a failure counts as none", async () => {
    let fail = false;
    const { cache, requests } = harness({ answer: () => (fail ? Promise.reject(new Error("gone")) : null) });
    expect(await cache.load({ path: "/cloud.mov" }, 128)).toBeNull();
    expect(await cache.load({ path: "/cloud.mov" }, 128)).toBeNull();
    expect(requests).toHaveLength(1);
    fail = true;
    expect(await cache.load({ path: "/b.mov" }, 128)).toBeNull();
    expect(cache.best({ path: "/cloud.mov" }, 128)).toEqual({ url: null, width: 128 });
  });

  it("offers the best preview it has: sharp enough, else the widest smaller one", async () => {
    const { cache } = harness();
    expect(cache.best({ path: "/a.mov" }, 300)).toBeUndefined();
    await cache.load({ path: "/a.mov" }, 128);
    expect(cache.best({ path: "/a.mov" }, 600)).toEqual({ url: "blob:1", width: 128 });
    await cache.load({ path: "/a.mov" }, 1200);
    await cache.load({ path: "/a.mov" }, 600);
    expect(cache.best({ path: "/a.mov" }, 300)).toEqual({ url: "blob:3", width: 600 });
    expect(cache.best({ path: "/other.mov" }, 300)).toBeUndefined();
  });

  it("revokes the least recently used past its cap, never one a card holds", async () => {
    const { cache, live, revoked } = harness({ capacity: 2 });
    const first = (await cache.load({ path: "/1" }, 128))!;
    const release = cache.hold(first);
    await cache.load({ path: "/2" }, 128);
    await cache.load({ path: "/3" }, 128);
    // /1 is the oldest but held: /2 goes instead.
    expect(revoked).toEqual(["blob:2"]);
    expect(live.has(first)).toBe(true);
    await cache.load({ path: "/4" }, 128);
    expect(revoked).toEqual(["blob:2", "blob:3"]);
    release();
    release();
    // Let go of, it is the oldest and goes next.
    await cache.load({ path: "/5" }, 128);
    expect(revoked).toEqual(["blob:2", "blob:3", "blob:1"]);
    expect(cache.size()).toBe(2);
  });

  it("never revokes the preview it is handing out, running over its cap while every other one is held", async () => {
    const { cache, live } = harness({ capacity: 3 });
    const releases: (() => void)[] = [];
    for (const path of ["/1", "/2", "/3"]) releases.push(cache.hold((await cache.load({ path }, 128))!));
    const fourth = (await cache.load({ path: "/4" }, 128))!;
    expect(live.has(fourth)).toBe(true);
    expect(cache.best({ path: "/4" }, 128)).toEqual({ url: fourth, width: 128 });
    expect(cache.size()).toBe(4);
    // Held now, as a card does once load answers; letting go of another brings it back to the cap.
    releases.push(cache.hold(fourth));
    releases[0]!();
    expect(cache.size()).toBe(3);
    expect(live.has(fourth)).toBe(true);
  });

  it("forgets a source on invalidate, revoking a held preview only when let go", async () => {
    const { cache, live, requests } = harness();
    const url = (await cache.load({ path: "/a.mov" }, 300))!;
    const release = cache.hold(url);
    cache.invalidate({ path: "/a.mov" });
    expect(live.has(url)).toBe(true);
    expect(cache.best({ path: "/a.mov" }, 300)).toBeUndefined();
    release();
    expect(live.has(url)).toBe(false);
    await cache.load({ path: "/a.mov" }, 300);
    expect(requests).toHaveLength(2);
  });

  it("drops an answer that arrives after its source was invalidated or the page cleared", async () => {
    let resolve: (value: CanvasThumbnail) => void = () => {};
    const { cache, live } = harness({ answer: () => new Promise((done) => (resolve = done)) });
    const pending = cache.load({ path: "/a.mov" }, 300);
    cache.invalidate({ path: "/a.mov" });
    resolve({ data: new Uint8Array([1]), mime: "image/jpeg" });
    expect(await pending).toBeNull();
    expect(live.size).toBe(0);

    const other = cache.load({ path: "/b.mov" }, 300);
    cache.clear();
    resolve({ data: new Uint8Array([1]), mime: "image/jpeg" });
    expect(await other).toBeNull();
    expect(live.size).toBe(0);
  });

  it("revokes everything on clear", async () => {
    const { cache, live } = harness();
    await cache.load({ path: "/a" }, 128);
    await cache.load({ path: "/b" }, 128);
    cache.clear();
    expect(live.size).toBe(0);
    expect(cache.size()).toBe(0);
  });
});
