/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import {
  BRIEF_CARD_SIZE,
  baseName,
  briefCardItem,
  displayName,
  fitToAspect,
  isBriefItem,
  isMoment,
  linkPlatform,
  momentItem,
  normalizeMarks,
  playRange,
  rangeLabel,
  starterSections,
  timecode,
} from "./canvas-card-data";

import type { CanvasFile, CanvasFileItem, CanvasItem } from "@diffusionstudio/dapi";

const DIR = "/Projects/Nike";
const clip = (fields: Partial<CanvasFileItem> = {}): CanvasFileItem => ({ id: "f_1", type: "file", x: 0, y: 0, w: 320, h: 180, path: "/Volumes/Card/A001.mov", kind: "video", ...fields });
const canvasOf = (...items: CanvasItem[]): CanvasFile => ({ version: 1, items });

describe("canvas card data", () => {
  it("names cards by their name, file, title, host or first line", () => {
    expect(displayName(clip())).toBe("A001.mov");
    expect(displayName(clip({ name: " Interview " }))).toBe("Interview");
    expect(displayName(clip({ path: "/Volumes/Card/Selects/", kind: "folder" }))).toBe("Selects");
    expect(displayName({ id: "l", type: "link", x: 0, y: 0, w: 1, h: 1, url: "https://www.vimeo.com/1" })).toBe("vimeo.com");
    expect(displayName({ id: "l", type: "link", x: 0, y: 0, w: 1, h: 1, url: "https://x.com/a", title: "A post" })).toBe("A post");
    expect(displayName({ id: "n", type: "note", x: 0, y: 0, w: 1, h: 1, text: "\n## Hook\nmore" })).toBe("Hook");
    expect(displayName({ id: "s", type: "section", x: 0, y: 0, w: 1, h: 1, title: "" })).toBe("Section");
    expect(baseName("/a/b/")).toBe("b");
  });

  it("knows the Brief card by its path, relative or absolute", () => {
    expect(isBriefItem(clip({ path: "brief.md", kind: "document" }), DIR)).toBe(true);
    expect(isBriefItem(clip({ path: `${DIR}/brief.md`, kind: "document" }), DIR)).toBe(true);
    expect(isBriefItem(clip({ path: `${DIR}/notes/brief.md`, kind: "document" }), DIR)).toBe(false);
    expect(isBriefItem(clip({ path: "/Other/brief.md", kind: "document" }), DIR)).toBe(false);
    expect(isBriefItem({ id: "n", type: "note", x: 0, y: 0, w: 1, h: 1, text: "brief.md" }, DIR)).toBe(false);
    expect(isBriefItem(undefined, DIR)).toBe(false);
  });

  it("puts a Brief card right of everything", () => {
    const item = briefCardItem(canvasOf(clip()));
    expect(item).toEqual({ type: "file", path: "brief.md", kind: "document", name: "Brief", x: 360, y: 0, ...BRIEF_CARD_SIZE });
  });

  it("writes timecodes an editor reads", () => {
    expect(timecode(0)).toBe("00:00:00");
    expect(timecode(12.5, 24)).toBe("00:12:12");
    expect(timecode(65 + 29 / 30)).toBe("01:05:29");
    expect(timecode(3600 * 2 + 1, 25)).toBe("02:00:01:00");
    expect(timecode(Number.NaN)).toBe("00:00:00");
    // A 29.97 clip never shows frame 30, and counts in drop-frame like the editor.
    expect(timecode(0.9999, 29.97)).toBe("00:00;29");
    expect(timecode(60.06, 29.97)).toBe("01:00;02");
    expect(timecode(3603.6, 23.976)).toBe("01:00:00:00");
  });

  it("labels and plays a moment's range", () => {
    expect(rangeLabel({ in: 12, out: 18.4 })).toBe("0:12 – 0:18");
    expect(rangeLabel({ in: 72 })).toBe("From 1:12");
    expect(rangeLabel({ out: 5 })).toBe("Until 0:05");
    expect(rangeLabel({})).toBeNull();
    expect(isMoment(clip({ in: 1 }))).toBe(true);
    expect(isMoment(clip())).toBe(false);
    expect(playRange({ in: 2, out: 5 }, 60)).toEqual({ start: 2, end: 5 });
    expect(playRange({}, 60)).toEqual({ start: 0, end: 60 });
    expect(playRange({ in: 80 }, 60)).toEqual({ start: 60, end: 60 });
    expect(playRange({ out: 5 })).toEqual({ start: 0, end: 5 });
    expect(playRange({})).toEqual({ start: 0, end: Infinity });
  });

  it("keeps marks inside the file, in before out, dropping what cannot be kept", () => {
    expect(normalizeMarks({ in: 2.12345, out: 5 }, 60)).toEqual({ in: 2.123, out: 5 });
    expect(normalizeMarks({ in: -3, out: 90 }, 60)).toEqual({});
    expect(normalizeMarks({ in: 10, out: 4 }, 60)).toEqual({ in: 10 });
    expect(normalizeMarks({ out: 4 })).toEqual({ out: 4 });
    expect(normalizeMarks({ in: Number.NaN })).toEqual({});
  });

  it("makes a moment card beside its source from the marks", () => {
    const source = clip({ name: "Interview" });
    const canvas = canvasOf(source);
    expect(momentItem(canvas, source, { in: 3, out: 7 }, 60)).toEqual({
      type: "file",
      path: source.path,
      kind: "video",
      name: "Interview",
      x: 360,
      y: 0,
      w: 320,
      h: 180,
      in: 3,
      out: 7,
    });
    expect(momentItem(canvas, source, {}, 60)).toBeNull();
    expect(momentItem(canvas, clip(), { in: 0, out: 60 }, 60)).toBeNull();
  });

  it("marks links on video platforms", () => {
    expect(linkPlatform("https://youtu.be/abc")).toBe("youtube");
    expect(linkPlatform("https://www.youtube.com/watch?v=abc")).toBe("youtube");
    expect(linkPlatform("https://vimeo.com/1")).toBe("vimeo");
    expect(linkPlatform("https://www.instagram.com/reel/x")).toBe("instagram");
    expect(linkPlatform("https://twitter.com/a")).toBe("x");
    expect(linkPlatform("https://notyoutube.com/a")).toBeNull();
    expect(linkPlatform("not a url")).toBeNull();
  });

  it("offers the starter sections in a row", () => {
    const sections = starterSections({ x: 0, y: 0 });
    expect(sections.map((section) => section.type === "section" && section.title)).toEqual(["Footage", "Inspiration", "Notes", "Script"]);
    expect(sections[1]).toMatchObject({ x: 800, y: 0 });
  });

  it("fits a new media card to its picture once, and leaves a sized card alone", () => {
    expect(fitToAspect(clip(), 9 / 16)).toEqual({ w: 180, h: 320 });
    expect(fitToAspect(clip(), 2.39)).toEqual({ w: 320, h: 134 });
    expect(fitToAspect(clip(), 16 / 9)).toBeNull();
    expect(fitToAspect(clip({ w: 500, h: 281 }), 9 / 16)).toBeNull();
    expect(fitToAspect(clip({ kind: "image", w: 240, h: 180 }), 1)).toEqual({ w: 240, h: 240 });
    expect(fitToAspect(clip({ kind: "audio", w: 280, h: 80 }), 1)).toBeNull();
    expect(fitToAspect(clip(), 0)).toBeNull();
    // One of a dropped grid stays inside its cell.
    expect(fitToAspect(clip(), 9 / 16, "inside")).toEqual({ w: 101, h: 180 });
    expect(fitToAspect(clip(), 2.39, "inside")).toEqual({ w: 320, h: 134 });
  });
});
