/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import {
  CANVAS_MAX_BYTES,
  CANVAS_MAX_ITEMS,
  isSafeWebUrl,
  kindOfPath,
  newItemId,
  parseCanvas,
  relativizePath,
  resolveItemPath,
  serializeCanvas,
} from "./canvas";

import type { CanvasFile, CanvasItem } from "./canvas";

const parsed = (text: string) => {
  const result = parseCanvas(text);
  if (!result.ok) throw new Error(result.error);
  return result;
};
const json = (value: unknown) => JSON.stringify(value);
const note = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "note", x: 0, y: 0, w: 240, h: 180, text: "", ...extra });

describe("parseCanvas", () => {
  it("reads empty or absent text as an empty canvas", () => {
    for (const text of ["", "  \n", "\uFEFF"]) {
      expect(parsed(text)).toEqual({ ok: true, canvas: { version: 1, items: [] }, warnings: [] });
    }
    expect(parsed("{}").canvas.items).toEqual([]);
  });

  it("reads every item type", () => {
    const text = json({
      version: 1,
      items: [
        { id: "n_1", type: "note", x: 0, y: 0, w: 240, h: 180, text: "# Hook\n- open on the lake", color: "yellow" },
        { id: "s_1", type: "section", x: -100, y: -100, w: 960, h: 600, title: "Footage" },
        { id: "f_1", type: "file", x: 10, y: 10, w: 320, h: 180, path: "footage/a.mov", kind: "video", in: 3, out: 7.5, by: "agent" },
        { id: "l_1", type: "link", x: 400, y: 0, w: 320, h: 260, url: "https://www.youtube.com/watch?v=abc", title: "Ref", image: "https://i.ytimg.com/vi/abc/hq.jpg" },
      ],
    });
    const { canvas, warnings } = parsed(text);
    expect(warnings).toEqual([]);
    expect(canvas.items.map((item) => item.type)).toEqual(["note", "section", "file", "link"]);
    expect(canvas.items[2]).toMatchObject({ path: "footage/a.mov", kind: "video", in: 3, out: 7.5, by: "agent" });
  });

  it("keeps unknown fields on items and at the top level, and writes them back", () => {
    const text = json({
      version: 1,
      theme: { grid: "dots" },
      items: [note("n_1", { pinned: true, tags: ["intro"] })],
    });
    const { canvas } = parsed(text);
    expect(canvas).toMatchObject({ theme: { grid: "dots" } });
    expect(canvas.items[0]).toMatchObject({ pinned: true, tags: ["intro"] });
    const again = parsed(serializeCanvas(canvas)).canvas;
    expect(again).toEqual(canvas);
    expect(JSON.parse(serializeCanvas(canvas))).toEqual(JSON.parse(text));
  });

  it("drops links with unsafe addresses and keeps the rest", () => {
    const link = (id: string, url: string) => ({ id, type: "link", x: 0, y: 0, w: 320, h: 260, url });
    const { canvas, warnings } = parsed(json({
      version: 1,
      items: [
        link("l_ok", "https://example.com/a"),
        link("l_js", "javascript:alert(1)"),
        link("l_file", "file:///etc/passwd"),
        link("l_data", "data:text/html,<script>alert(1)</script>"),
        link("l_user", "https://user:secret@example.com/"),
        link("l_space", "https://exa mple.com/"),
        note("n_1"),
      ],
    }));
    expect(canvas.items.map((item) => item.id)).toEqual(["l_ok", "n_1"]);
    expect(warnings).toHaveLength(5);
    expect(warnings[0]).toContain("l_js");
    expect(warnings[0]).toContain("http or https");
  });

  it("drops an unsafe preview image but keeps the link", () => {
    const { canvas, warnings } = parsed(json({
      version: 1,
      items: [{ id: "l_1", type: "link", x: 0, y: 0, w: 320, h: 260, url: "https://example.com", image: "javascript:alert(1)" }],
    }));
    expect(canvas.items[0]).not.toHaveProperty("image");
    expect(warnings).toEqual([expect.stringContaining("image")]);
  });

  it("drops items missing what they need, with a warning each", () => {
    const { canvas, warnings } = parsed(json({
      version: 1,
      items: [
        "not an item",
        { type: "note", x: 0, y: 0, w: 10, h: 10, text: "" },
        { id: "n_type", type: "sticker", x: 0, y: 0, w: 10, h: 10 },
        note("n_nan", { x: "12" }),
        note("n_w", { w: 0 }),
        note("n_h", { h: -5 }),
        { id: "n_text", type: "note", x: 0, y: 0, w: 10, h: 10 },
        { id: "f_1", type: "file", x: 0, y: 0, w: 10, h: 10, path: "" },
        note("n_ok"),
      ],
    }));
    expect(canvas.items.map((item) => item.id)).toEqual(["n_ok"]);
    expect(warnings).toHaveLength(8);
    expect(warnings.find((warning) => warning.includes("n_text"))).toContain("text is missing");
    expect(warnings.find((warning) => warning.includes("n_w"))).toContain("w is invalid");
  });

  it("rejects non-finite numbers", () => {
    // JSON has no Infinity, but a canvas object built in code can.
    const { canvas } = parsed(`{"version":1,"items":[${json(note("n_1"))},${json(note("n_2")).replace('"x":0', '"x":1e999')}]}`);
    expect(canvas.items.map((item) => item.id)).toEqual(["n_1"]);
  });

  it("drops an invalid optional field from its item instead of the item", () => {
    const { canvas, warnings } = parsed(json({ version: 1, items: [note("n_1", { color: "orange", by: "someone" })] }));
    expect(canvas.items[0]).not.toHaveProperty("color");
    expect(canvas.items[0]).not.toHaveProperty("by");
    expect(warnings).toHaveLength(2);
  });

  it("reads a file card's kind from its path when it is missing or invalid", () => {
    const file = (id: string, path: string, extra = {}) => ({ id, type: "file", x: 0, y: 0, w: 10, h: 10, path, ...extra });
    const { canvas } = parsed(json({ version: 1, items: [file("f_1", "a/B.MOV"), file("f_2", "notes.pdf", { kind: "spreadsheet" }), file("f_3", "/Volumes/Card/")] }));
    expect(canvas.items.map((item) => (item as { kind: string }).kind)).toEqual(["video", "document", "folder"]);
  });

  it("drops a subclip whose out is not after its in", () => {
    const { canvas, warnings } = parsed(json({ version: 1, items: [{ id: "f_1", type: "file", x: 0, y: 0, w: 10, h: 10, path: "a.mov", in: 5, out: 5 }] }));
    expect(canvas.items[0]).not.toHaveProperty("in");
    expect(canvas.items[0]).not.toHaveProperty("out");
    expect(warnings).toHaveLength(1);
  });

  it("renames duplicate ids and clamps far-off positions", () => {
    const { canvas, warnings } = parsed(json({ version: 1, items: [note("n_1"), note("n_1"), note("n_1"), note("n_far", { x: 5e9, w: 9e9 })] }));
    expect(canvas.items.map((item) => item.id)).toEqual(["n_1", "n_1_2", "n_1_3", "n_far"]);
    expect(canvas.items[3]).toMatchObject({ x: 1_000_000, w: 100_000 });
    expect(warnings).toHaveLength(4);
  });

  it("keeps at most CANVAS_MAX_ITEMS items", () => {
    const items = Array.from({ length: CANVAS_MAX_ITEMS + 5 }, (_, index) => ({ id: `${index}`, type: "note", x: 0, y: 0, w: 1, h: 1, text: "" }));
    const { canvas, warnings } = parsed(json({ version: 1, items }));
    expect(canvas.items).toHaveLength(CANVAS_MAX_ITEMS);
    expect(warnings).toEqual([expect.stringContaining(`at most ${CANVAS_MAX_ITEMS}`)]);
  });

  it("fails on what it cannot read, never throws", () => {
    for (const text of ["{", "[]", "42", "null", json({ version: 1, items: {} }), json({ version: 2, items: [] }), " ".repeat(CANVAS_MAX_BYTES + 1)]) {
      const result = parseCanvas(text);
      expect(result.ok).toBe(false);
    }
    expect(parseCanvas(json({ version: 2, items: [] }))).toMatchObject({ error: expect.stringContaining("newer") });
  });

  it("reads a file without a version as version 1, with a warning", () => {
    const result = parsed(json({ items: [note("n_1")] }));
    expect(result.canvas.version).toBe(1);
    expect(result.warnings).toHaveLength(1);
  });

  it("drops __proto__ keys", () => {
    const { canvas, warnings } = parsed(`{"version":1,"__proto__":{"polluted":true},"items":[{"id":"n_1","type":"note","x":0,"y":0,"w":1,"h":1,"text":"","__proto__":{"polluted":true}}]}`);
    expect(Object.getPrototypeOf(canvas)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(canvas.items[0])).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(warnings).toHaveLength(2);
  });
});

describe("serializeCanvas", () => {
  const canvas = (items: CanvasItem[], extra = {}): CanvasFile => ({ version: 1, items, ...extra }) as CanvasFile;

  it("writes 2-space JSON with a trailing newline and a stable key order", () => {
    const item = { pinned: true, text: "Hi", h: 180, color: "blue", w: 240, by: "agent", y: 2, x: 1, type: "note", id: "n_1" } as CanvasItem;
    const text = serializeCanvas(canvas([item], { theme: "dark" }));
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")[1]).toBe('  "version": 1,');
    expect(Object.keys(JSON.parse(text))).toEqual(["version", "items", "theme"]);
    expect(Object.keys(JSON.parse(text).items[0])).toEqual(["id", "type", "x", "y", "w", "h", "text", "color", "by", "pinned"]);
  });

  it("stores paths inside the project relative and the rest absolute", () => {
    const file = (id: string, path: string): CanvasItem => ({ id, type: "file", x: 0, y: 0, w: 1, h: 1, path, kind: kindOfPath(path) });
    const items: CanvasItem[] = [
      file("f_1", "/Users/me/Films/Nike/footage/a.mov"),
      file("f_2", "/Users/me/Films/Nike/./footage/../brief.md"),
      file("f_3", "/Users/me/Films/Nike-old/b.mov"),
      file("f_4", "/Volumes/Card/c.mov"),
      file("f_5", "footage/d.mov"),
      file("f_6", "../e.mov"),
      file("f_7", "/Users/me/Films/Nike/assets/"),
      { id: "l_1", type: "link", x: 0, y: 0, w: 1, h: 1, url: "https://example.com", file: "/Users/me/Films/Nike/assets/reference/x.mp4" },
    ];
    for (const projectDir of ["/Users/me/Films/Nike", "/Users/me/Films/Nike/", "/Users/me/Films//Nike/."]) {
      const written = JSON.parse(serializeCanvas(canvas(items), { projectDir })).items;
      expect(written.map((item: { path?: string; file?: string }) => item.path ?? item.file)).toEqual([
        "footage/a.mov",
        "brief.md",
        "/Users/me/Films/Nike-old/b.mov",
        "/Volumes/Card/c.mov",
        "footage/d.mov",
        "/Users/me/Films/e.mov",
        "assets/",
        "assets/reference/x.mp4",
      ]);
    }
    // Without a project folder, paths are written as they are.
    expect(JSON.parse(serializeCanvas(canvas(items))).items[0].path).toBe("/Users/me/Films/Nike/footage/a.mov");
  });

  it("refuses a canvas that would not be read back", () => {
    const big = canvas([{ id: "n_1", type: "note", x: 0, y: 0, w: 1, h: 1, text: "x".repeat(CANVAS_MAX_BYTES) }]);
    expect(() => serializeCanvas(big)).toThrow(/at most 1 MB/);
    const many = canvas(Array.from({ length: CANVAS_MAX_ITEMS + 1 }, (_, index) => ({ id: `n_${index}`, type: "note", x: 0, y: 0, w: 1, h: 1, text: "" })));
    expect(() => serializeCanvas(many)).toThrow(/at most 2000/);
  });

  it("counts bytes, not characters, against the limit", () => {
    // 3 bytes per character in UTF-8: a third of the limit in characters is already over.
    const text = "€".repeat(Math.ceil(CANVAS_MAX_BYTES / 3) + 10);
    expect(() => serializeCanvas(canvas([{ id: "n_1", type: "note", x: 0, y: 0, w: 1, h: 1, text }]))).toThrow(/MB/);
    expect(parseCanvas(json({ version: 1, items: [note("n_1", { text })] })).ok).toBe(false);
  });
});

describe("paths", () => {
  it("resolves stored paths against the project", () => {
    expect(resolveItemPath("footage/a.mov", "/p/Nike")).toBe("/p/Nike/footage/a.mov");
    expect(resolveItemPath("./footage//a.mov", "/p/Nike/")).toBe("/p/Nike/footage/a.mov");
    expect(resolveItemPath("../shared/a.mov", "/p/Nike")).toBe("/p/shared/a.mov");
    expect(resolveItemPath("/abs/../x/a.mov", "/p/Nike")).toBe("/x/a.mov");
    expect(resolveItemPath("assets/", "/p/Nike")).toBe("/p/Nike/assets/");
    expect(resolveItemPath(".", "/p/Nike")).toBe("/p/Nike");
    expect(resolveItemPath("a.mov", "")).toBe("a.mov");
  });

  it("relativizes only paths inside the project, idempotently", () => {
    expect(relativizePath("/p/Nike/a.mov", "/p/Nike")).toBe("a.mov");
    expect(relativizePath("a.mov", "/p/Nike")).toBe("a.mov");
    expect(relativizePath("/p/Nike", "/p/Nike/")).toBe(".");
    expect(relativizePath("/p/Nike/", "/p/Nike")).toBe("./");
    expect(relativizePath("/p/Nikes/a.mov", "/p/Nike")).toBe("/p/Nikes/a.mov");
    expect(relativizePath("../../etc/hosts", "/p/Nike")).toBe("/etc/hosts");
    expect(relativizePath(relativizePath("/p/Nike/x/../y/b.mov", "/p/Nike"), "/p/Nike")).toBe("y/b.mov");
    expect(relativizePath("/a/b.mov", "relative/dir")).toBe("/a/b.mov");
  });
});

describe("kindOfPath", () => {
  it("knows kinds by extension", () => {
    expect(kindOfPath("/a/clip.MOV")).toBe("video");
    expect(kindOfPath("A001.braw")).toBe("video");
    expect(kindOfPath("still.HEIC")).toBe("image");
    expect(kindOfPath("raw.cr3")).toBe("image");
    expect(kindOfPath("vo.wav")).toBe("audio");
    expect(kindOfPath("brief.md")).toBe("document");
    expect(kindOfPath("script.fountain")).toBe("document");
    expect(kindOfPath("/Volumes/Card/")).toBe("folder");
    expect(kindOfPath("project.prproj")).toBe("other");
    expect(kindOfPath(".env")).toBe("other");
    expect(kindOfPath("Makefile")).toBe("other");
    expect(kindOfPath("dir.mov/file")).toBe("other");
  });
});

describe("isSafeWebUrl", () => {
  it("allows plain http(s) pages only", () => {
    expect(isSafeWebUrl("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(isSafeWebUrl("http://example.com")).toBe(true);
    for (const url of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "file:///etc/passwd", "data:text/html,x", "blob:https://a/b", "ftp://a/b", "vbscript:x",
      "https://user@example.com", "https://:pw@example.com", " https://example.com", "https://exa\nmple.com", "//example.com", "", "https://"]) {
      expect(isSafeWebUrl(url), url).toBe(false);
    }
    expect(isSafeWebUrl(`https://example.com/${"a".repeat(3000)}`)).toBe(false);
  });
});

describe("newItemId", () => {
  it("makes short ids from the caller's randomness, prefixed by type", () => {
    let seed = 0;
    const random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    expect(newItemId(random, "note")).toMatch(/^n_[0-9a-z]{6}$/);
    expect(newItemId(random, "link")).toMatch(/^l_[0-9a-z]{6}$/);
    expect(newItemId(random)).toMatch(/^i_[0-9a-z]{6}$/);
  });

  it("never returns a taken id, even with a stuck random", () => {
    const taken = new Set<string>();
    for (let index = 0; index < 5; index++) taken.add(newItemId(() => 0, "note", taken));
    expect(taken.size).toBe(5);
    expect(newItemId(() => 0.999999, "note")).toBe("n_zzzzzz");
    expect(newItemId(() => Number.NaN, "note")).toBe("n_000000");
  });
});
