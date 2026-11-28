/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { createAsyncCache, createFileAccess, createSessionIds, createStatusBatcher, isQuietPath } from "./file-access";

import type { BrowserPlace } from "@/components/sidebar-left/media-browser-data";
import type { CanvasFileStatus } from "@desktop/canvas-types";

const HOME = "/Users/someone";
const places: BrowserPlace[] = [
  { label: "Movies", path: `${HOME}/Movies`, group: "favorites" },
  { label: "Desktop", path: `${HOME}/Desktop`, group: "favorites" },
  { label: "Documents", path: `${HOME}/Documents`, group: "favorites" },
  { label: "Downloads", path: `${HOME}/Downloads`, group: "favorites" },
  { label: "Macintosh HD", path: "/", group: "volumes", startup: true },
  { label: "Card", path: "/Volumes/Card", group: "volumes" },
];
const facts = { places, seen: [] as string[] };

describe("file access", () => {
  it("is quiet outside the places macOS asks about", () => {
    expect(isQuietPath(`${HOME}/Movies/Nike/a.mov`, facts)).toBe(true);
    expect(isQuietPath("/Volumes/Macintosh HD/Users/x/a.mov", facts)).toBe(true);
    expect(isQuietPath(`${HOME}/Library/Application Support/Blackout/projects/p/assets/a.mov`, facts)).toBe(true);
  });

  it("is not quiet in Desktop, Documents, Downloads, iCloud Drive or another drive", () => {
    for (const path of [
      `${HOME}/Desktop/a.mov`,
      `${HOME}/Documents/Brief.pdf`,
      `${HOME}/Downloads/ref.mp4`,
      `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/a.mov`,
      "/Volumes/Card/DCIM/a.mov",
    ]) {
      expect(isQuietPath(path, facts)).toBe(false);
    }
  });

  it("is quiet in a place the Media tab already asked about", () => {
    expect(isQuietPath("/Volumes/Card/DCIM/a.mov", { places, seen: ["/Volumes/Card"] })).toBe(true);
    // A prefix of the name is not the place.
    expect(isQuietPath("/Volumes/CardB/a.mov", { places, seen: ["/Volumes/Card"] })).toBe(false);
  });

  it("is never quiet before the places are known, or for a relative path", () => {
    expect(isQuietPath(`${HOME}/Movies/a.mov`, { places: null, seen: [] })).toBe(false);
    expect(isQuietPath("assets/a.mov", facts)).toBe(false);
  });

  it("reads nothing and fetches nothing before the first input, except for granted cards", () => {
    const access = createFileAccess(() => facts);
    expect(access.mayTouch("f_1", `${HOME}/Movies/a.mov`)).toBe(false);
    expect(access.mayFetch("l_1")).toBe(false);
    access.grant("l_1");
    expect(access.mayFetch("l_1")).toBe(true);
    access.activate();
    expect(access.active()).toBe(true);
    expect(access.mayTouch("f_1", `${HOME}/Movies/a.mov`)).toBe(true);
    expect(access.mayFetch("l_2")).toBe(true);
  });

  it("lets a card read its file once granted, wherever it is", () => {
    const access = createFileAccess(() => facts);
    access.activate();
    const path = `${HOME}/Desktop/a.mov`;
    expect(access.mayTouch("f_1", path)).toBe(false);
    access.grant("f_1");
    expect(access.mayTouch("f_1", path)).toBe(true);
    expect(access.isGranted("f_1")).toBe(true);
    expect(access.mayTouch("f_2", path)).toBe(false);
    expect(access.mayTouch("f_2", `${HOME}/Movies/a.mov`)).toBe(true);
  });

  it("tells restored items from those added this session", () => {
    const ids = createSessionIds();
    expect(ids.isNew("a")).toBe(false);
    ids.remember(["a", "b"]);
    ids.remember(["c"]);
    expect(ids.ready()).toBe(true);
    expect(ids.isNew("a")).toBe(false);
    expect(ids.isNew("c")).toBe(true);
  });
});

describe("shared caches", () => {
  it("asks once per key however many ask, and forgets failures", async () => {
    let calls = 0;
    let fail = true;
    const cache = createAsyncCache(async (key) => {
      calls++;
      if (fail) throw new Error("no");
      return key.length;
    });
    await expect(cache.get("abc")).rejects.toThrow("no");
    fail = false;
    const [a, b] = await Promise.all([cache.get("abc"), cache.get("abc")]);
    expect([a, b, calls]).toEqual([3, 3, 2]);
    expect(cache.peek("abc")).toBe(3);
    cache.invalidate("abc");
    expect(cache.peek("abc")).toBeUndefined();
  });

  it("keeps only the most recently asked keys", async () => {
    const cache = createAsyncCache(async (key) => key, 2);
    await cache.get("a");
    await cache.get("b");
    await cache.get("a");
    await cache.get("c");
    expect(cache.peek("a")).toBe("a");
    expect(cache.peek("b")).toBeUndefined();
  });

  it("asks main for the statuses of one tick in one batch", async () => {
    const batches: string[][] = [];
    let flush: () => void = () => {};
    const statuses = createStatusBatcher(
      async (paths) => {
        batches.push(paths);
        return paths.map((path): CanvasFileStatus => ({ path, exists: !path.includes("gone"), cloud: path.includes("cloud") }));
      },
      (run) => (flush = run),
    );
    const pending = Promise.all([statuses.get("/a.mov"), statuses.get("/gone.mov"), statuses.get("/a.mov"), statuses.get("/cloud.mov")]);
    flush();
    const [a, gone, again, cloud] = await pending;
    expect(batches).toEqual([["/a.mov", "/gone.mov", "/cloud.mov"]]);
    expect([a.exists, gone.exists, again.exists, cloud.cloud]).toEqual([true, false, true, true]);
    // Answered from the cache afterwards.
    expect(statuses.peek("/gone.mov")?.exists).toBe(false);
    await statuses.get("/gone.mov");
    expect(batches).toHaveLength(1);
  });

  it("answers 'nothing known' when a batch fails, and asks again next time", async () => {
    let flush: () => void = () => {};
    let fail = true;
    const statuses = createStatusBatcher(
      async (paths) => {
        if (fail) throw new Error("main is gone");
        return paths.map((path) => ({ path, exists: false, cloud: false }));
      },
      (run) => (flush = run),
    );
    const first = statuses.get("/a.mov");
    flush();
    expect(await first).toEqual({ path: "/a.mov", exists: true, cloud: false });
    fail = false;
    const second = statuses.get("/a.mov");
    flush();
    expect((await second).exists).toBe(false);
  });
});
