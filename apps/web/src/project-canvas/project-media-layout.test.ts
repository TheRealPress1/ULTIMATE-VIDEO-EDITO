/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { CANVAS_SECTION_HEADER, CANVAS_SECTION_PADDING, boundsOf, containsRect, itemsInSection, rectsOverlap } from "@diffusionstudio/dapi";

import { PROJECT_MEDIA_CAP, layoutProjectMedia, projectMediaSummary, readProjectMedia } from "./project-media-layout";

import type { CanvasFile, CanvasItem } from "@diffusionstudio/dapi";
import type { NewCanvasItem } from "./types";

const DIR = "/Projects/Nike";
const ORIGIN = { x: 0, y: 0 };

let next = 0;
const asset = (type: string, source: string, fields: Record<string, unknown> = {}) => {
  const name = source.split("/").pop()!;
  const mimeType = { VIDEO: "video/quicktime", IMAGE: "image/jpeg", AUDIO: "audio/wav" }[type] ?? "application/octet-stream";
  return { id: `a${next++}`, path: `Footage/${name}`, source, type, mimeType, createdAt: "2026-11-01T00:00:00Z", ...fields };
};
const manifestOf = (...assets: unknown[]) => ({ version: 1, folders: [], assets });

/** The items as the session would hold them, ids given in order. */
const canvasOf = (items: readonly NewCanvasItem[]): CanvasFile => ({ version: 1, items: items.map((item, index) => ({ ...item, id: `i${index}` }) as CanvasItem) });

const sectionTitles = (items: readonly NewCanvasItem[]) => items.flatMap((item) => (item.type === "section" ? [item.title] : []));

describe("project media layout", () => {
  it("lays out clips, pictures and sounds in their sections, in library order", () => {
    const media = readProjectMedia(
      manifestOf(
        asset("VIDEO", "/Volumes/Shoot/A001.mov"),
        asset("IMAGE", "/Users/me/Pictures/mood.jpg"),
        asset("VIDEO", "/Volumes/Shoot/A002.mov"),
        asset("AUDIO", "assets/music/track.wav"),
      ),
      DIR,
    );
    expect(media.video.map((entry) => entry.path)).toEqual(["/Volumes/Shoot/A001.mov", "/Volumes/Shoot/A002.mov"]);
    const items = layoutProjectMedia(media, { brief: false, origin: ORIGIN });
    expect(sectionTitles(items)).toEqual(["Footage", "Pictures", "Sound"]);
    const files = items.filter((item) => item.type === "file");
    expect(files.map((item) => item.type === "file" && [item.kind, item.path])).toEqual([
      ["video", "/Volumes/Shoot/A001.mov"],
      ["video", "/Volumes/Shoot/A002.mov"],
      ["image", "/Users/me/Pictures/mood.jpg"],
      ["audio", "assets/music/track.wav"],
    ]);
    expect(files[0]).toMatchObject({ w: 320, h: 180 });
    expect(projectMediaSummary(media, false)).toBe("2 clips, 1 picture, 1 sound");
  });

  it("keeps a project-relative source relative, an outside one absolute, and stores one inside the project relative", () => {
    const media = readProjectMedia(
      manifestOf(asset("VIDEO", "assets/downloads/ref.mp4"), asset("VIDEO", "/Volumes/Shoot/A001.mov"), asset("VIDEO", `${DIR}/footage/B002.mov`)),
      DIR,
    );
    expect(media.video.map((entry) => entry.path)).toEqual(["assets/downloads/ref.mp4", "/Volumes/Shoot/A001.mov", "footage/B002.mov"]);
  });

  it("names a card by its library name when the asset was renamed there", () => {
    const media = readProjectMedia(manifestOf(asset("VIDEO", "/Volumes/Shoot/A001.mov", { path: "Selects/The jump.mov" }), asset("VIDEO", "/Volumes/Shoot/A002.mov")), DIR);
    expect(media.video).toEqual([{ path: "/Volumes/Shoot/A001.mov", name: "The jump.mov" }, { path: "/Volumes/Shoot/A002.mov" }]);
  });

  it("puts every card fully inside its section, and no two cards or sections over each other", () => {
    const media = readProjectMedia(
      manifestOf(
        ...Array.from({ length: 23 }, (_, index) => asset("VIDEO", `/Volumes/Shoot/C${index}.mov`)),
        ...Array.from({ length: 5 }, (_, index) => asset("IMAGE", `/Volumes/Shoot/P${index}.jpg`)),
        ...Array.from({ length: 9 }, (_, index) => asset("AUDIO", `/Volumes/Shoot/S${index}.wav`)),
      ),
      DIR,
    );
    const items = layoutProjectMedia(media, { brief: true, origin: { x: 120, y: -40 } });
    const canvas = canvasOf(items);
    const sections = canvas.items.filter((item) => item.type === "section");
    const held = new Map(sections.map((section) => [section.title, itemsInSection(canvas, section.id)]));
    expect(held.get("Footage")?.map((item) => item.type === "file" && item.kind)).toEqual(Array(23).fill("video"));
    expect(held.get("Pictures")).toHaveLength(5);
    expect(held.get("Sound")).toHaveLength(9);
    // Inside with room: the padding at the sides and bottom, the title strip on top.
    for (const section of sections) {
      const content = boundsOf(held.get(section.title)!)!;
      expect(containsRect(section, content)).toBe(true);
      expect([content.x - section.x, content.y - section.y, section.x + section.w - (content.x + content.w), section.y + section.h - (content.y + content.h)]).toEqual([
        CANVAS_SECTION_PADDING,
        CANVAS_SECTION_HEADER,
        CANVAS_SECTION_PADDING,
        CANVAS_SECTION_PADDING,
      ]);
    }
    for (const [index, a] of sections.entries()) {
      for (const b of sections.slice(index + 1)) expect(rectsOverlap(a, b)).toBe(false);
    }
    const cards = canvas.items.filter((item) => item.type !== "section");
    for (const [index, a] of cards.entries()) {
      for (const b of cards.slice(index + 1)) expect(rectsOverlap(a, b)).toBe(false);
    }
    // Side by side from the origin, top-aligned.
    expect(sections.map((section) => section.y)).toEqual([-40, -40, -40]);
    expect(sections[0].x).toBe(120);
    expect(sections[1].x).toBeGreaterThan(sections[0].x + sections[0].w);
  });

  it("caps a section and counts the rest in a note inside it", () => {
    const count = PROJECT_MEDIA_CAP + 23;
    const media = readProjectMedia(manifestOf(...Array.from({ length: count }, (_, index) => asset("VIDEO", `/Volumes/Shoot/C${index}.mov`))), DIR);
    expect(projectMediaSummary(media, false)).toBe(`${count} clips`);
    const items = layoutProjectMedia(media, { brief: false, origin: ORIGIN });
    const canvas = canvasOf(items);
    const [footage] = canvas.items;
    const held = itemsInSection(canvas, footage.id);
    expect(held.filter((item) => item.type === "file")).toHaveLength(PROJECT_MEDIA_CAP);
    const notes = held.filter((item) => item.type === "note");
    expect(notes.map((note) => note.type === "note" && note.text)).toEqual(["…and 23 more clips in the Project panel"]);
    expect(canvas.items).toHaveLength(1 + PROJECT_MEDIA_CAP + 1);

    const one = readProjectMedia(manifestOf(...Array.from({ length: PROJECT_MEDIA_CAP + 1 }, (_, index) => asset("AUDIO", `/Volumes/Sound/S${index}.wav`))), DIR);
    const last = layoutProjectMedia(one, { brief: false, origin: ORIGIN }).at(-1);
    expect(last).toMatchObject({ type: "note", text: "…and 1 more sound in the Project panel" });
  });

  it("lays out nothing for an empty or missing library", () => {
    for (const manifest of [null, undefined, {}, manifestOf(), "assets: []", 42]) {
      const media = readProjectMedia(manifest, DIR);
      expect(layoutProjectMedia(media, { brief: false, origin: ORIGIN })).toEqual([]);
      expect(projectMediaSummary(media, false)).toBeNull();
    }
  });

  it("skips what is not an asset, a URL, a folder, a sequence, a transcript and an unknown file", () => {
    const media = readProjectMedia(
      {
        version: 1,
        assets: [
          null,
          "A001.mov",
          { id: "x", path: "a.mov", type: "VIDEO", mimeType: "video/quicktime" },
          { id: "y", path: "b.mov", source: 7, type: "VIDEO", mimeType: "video/quicktime" },
          asset("VIDEO", "https://example.com/clip.mp4"),
          asset("VIDEO", "/Volumes/Shoot/Card/"),
          // A sequence's frames are pictures, but it is a folder of them.
          asset("SEQUENCE", "/Volumes/Shoot/frames", { mimeType: "image/png" }),
          asset("TRANSCRIPT", "assets/transcripts/A001.json"),
          asset("MASK", "assets/masks/m.bin"),
          asset("THING", "/Volumes/Shoot/notes.bin"),
          asset("VIDEO", "/Volumes/Shoot/A001.mov"),
          // The same file twice: one card.
          asset("VIDEO", "/Volumes/Shoot/A001.mov"),
        ],
      },
      DIR,
    );
    expect(media).toEqual({ video: [{ path: "/Volumes/Shoot/A001.mov" }], image: [], audio: [] });
  });

  it("takes a kind it does not know by type from the MIME type, then the extension", () => {
    const media = readProjectMedia(
      manifestOf(asset("GIF", "/Volumes/Shoot/loop.bin", { mimeType: "image/gif" }), asset("CLIP", "/Volumes/Shoot/B001.mxf", { mimeType: "" })),
      DIR,
    );
    expect(media.image).toEqual([{ path: "/Volumes/Shoot/loop.bin" }]);
    expect(media.video).toEqual([{ path: "/Volumes/Shoot/B001.mxf" }]);
  });

  it("adds the Brief card beside the sections only when the project has a brief", () => {
    const media = readProjectMedia(manifestOf(asset("VIDEO", "/Volumes/Shoot/A001.mov")), DIR);
    expect(layoutProjectMedia(media, { brief: false, origin: ORIGIN }).some((item) => item.type === "file" && item.path === "brief.md")).toBe(false);
    const items = layoutProjectMedia(media, { brief: true, origin: ORIGIN });
    const brief = items.at(-1)!;
    const footage = items[0];
    expect(brief).toMatchObject({ type: "file", path: "brief.md", kind: "document", name: "Brief", y: 0 });
    expect(brief.x).toBeGreaterThan(footage.x + footage.w);
    expect(projectMediaSummary(media, true)).toBe("1 clip and the brief");

    // A brief and no media: the Brief alone, at the origin.
    const none = readProjectMedia(null, DIR);
    expect(layoutProjectMedia(none, { brief: true, origin: { x: 10, y: 20 } })).toEqual([{ type: "file", path: "brief.md", kind: "document", name: "Brief", x: 10, y: 20, w: 440, h: 560 }]);
    expect(projectMediaSummary(none, true)).toBe("The brief");
  });

  it("makes the sections one band: a short list takes fewer, longer columns", () => {
    const media = readProjectMedia(
      manifestOf(...Array.from({ length: 12 }, (_, index) => asset("VIDEO", `/Volumes/Shoot/C${index}.mov`)), asset("IMAGE", "/a/1.jpg"), asset("IMAGE", "/a/2.jpg"), asset("IMAGE", "/a/3.jpg")),
      DIR,
    );
    const items = layoutProjectMedia(media, { brief: false, origin: ORIGIN });
    const [footage, pictures] = items.filter((item) => item.type === "section");
    // Three pictures in one column, no taller than the footage beside them.
    const pictureXs = new Set(items.filter((item) => item.type === "file" && item.kind === "image").map((item) => item.x));
    expect(pictureXs.size).toBe(1);
    expect(pictures.h).toBeLessThanOrEqual(footage.h);
  });
});
