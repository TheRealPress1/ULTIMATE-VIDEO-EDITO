/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Canvas cards say and the small decisions behind them, apart from
// the components so they are tested without rendering: a card's name, a
// moment's range and timecodes, which card is the Brief, which platform a
// link is on, the moment a viewer's marks make, the starter sections, and
// when a new media card takes its picture's proportions.

import { BRIEF_FILE, CANVAS_GAP, defaultSize, placeNew, relativizePath } from "@diffusionstudio/dapi";

import { formatDuration } from "@/components/sidebar-left/media-browser-data";

import type { CanvasColor, CanvasFile, CanvasFileItem, CanvasItem, CanvasPoint, CanvasSize } from "@diffusionstudio/dapi";
import type { NewCanvasItem } from "./types";

/** The last part of a path, a folder's without its trailing "/". */
export const baseName = (path: string): string => path.replace(/\/+$/, "").split("/").pop() || path;

/** What a card is called: the name given to it, else its file's name, its page's title or its address's host. */
export function displayName(item: CanvasItem): string {
  switch (item.type) {
    case "file": return item.name?.trim() || baseName(item.path);
    case "link": return item.title?.trim() || item.site?.trim() || hostOf(item.url) || item.url;
    case "note": return item.text.split("\n").find((line) => line.trim())?.replace(/^#+\s*/, "").trim() || "Note";
    case "section": return item.title.trim() || "Section";
  }
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** The card for brief.md: a file item whose path is the project's brief.md. */
export function isBriefItem(item: CanvasItem | undefined, projectDir: string): boolean {
  return item?.type === "file" && relativizePath(item.path, projectDir) === BRIEF_FILE;
}

/** The size a Brief card starts at: room for a page of script. */
export const BRIEF_CARD_SIZE: CanvasSize = { w: 440, h: 560 };

/** A Brief card for "Show brief", at a free spot right of everything. */
export function briefCardItem(canvas: CanvasFile): NewCanvasItem {
  const at = placeNew(canvas, BRIEF_CARD_SIZE);
  return { type: "file", path: BRIEF_FILE, kind: "document", name: "Brief", ...at, ...BRIEF_CARD_SIZE };
}

/** Clock time as the Media tab shows it: "0:42", "1:02:03". */
export const clock = (seconds: number): string => formatDuration(seconds);

/**
 * An editor's timecode, hours:minutes:seconds:frames ("00:00:12:05"),
 * without the hours under an hour ("00:12:05"). Frames count at `fps`
 * (whole frames of a 29.97 clip count to 29).
 */
export function timecode(seconds: number, fps = 30): string {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const whole = Math.floor(safe + 1e-9);
  const frames = Math.min(Math.ceil(rate) - 1, Math.floor((safe - whole) * rate + 1e-6));
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  const body = `${two(Math.floor(whole / 60) % 60)}:${two(whole % 60)}:${two(frames)}`;
  return hours ? `${two(hours)}:${body}` : body;
}

/** A moment's range on its badge: "0:12 – 0:18", "From 0:12", "Until 0:18"; null for a whole file. */
export function rangeLabel(item: Pick<CanvasFileItem, "in" | "out">): string | null {
  const start = item.in;
  const end = item.out;
  if (start === undefined && end === undefined) return null;
  if (start !== undefined && end !== undefined) return `${clock(start)} – ${clock(end)}`;
  return start !== undefined ? `From ${clock(start)}` : `Until ${clock(end!)}`;
}

/** Whether the card is a moment of its file (a subclip), not the whole of it. */
export const isMoment = (item: CanvasItem): boolean => item.type === "file" && (item.in !== undefined || item.out !== undefined);

/** Where a card plays: from its in to its out, the whole file without them (to `duration` when known). */
export function playRange(item: Pick<CanvasFileItem, "in" | "out">, duration?: number): { start: number; end: number } {
  const known = duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const start = Math.min(Math.max(0, item.in ?? 0), known);
  const end = Math.max(start, Math.min(item.out ?? known, known));
  return { start, end };
}

export type Marks = { in?: number; out?: number };

/**
 * The marks as a moment can hold them: inside the file, the in before the
 * out, a frame apart at least. A mark that cannot be kept is dropped.
 */
export function normalizeMarks(marks: Marks, duration?: number): Marks {
  const limit = duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const clampTime = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? undefined : Math.min(limit, Math.max(0, value)));
  let start = clampTime(marks.in);
  let end = clampTime(marks.out);
  if (start === 0) start = undefined;
  if (end !== undefined && end >= limit) end = undefined;
  if (start !== undefined && end !== undefined && end - start < 1 / 60) end = undefined;
  const round = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * 1000) / 1000);
  return { ...(start !== undefined && { in: round(start) }), ...(end !== undefined && { out: round(end) }) };
}

/**
 * The card "Add moment" makes from the viewer's marks: the same file, its
 * range, beside the card it came from. Null when the marks make no range.
 */
export function momentItem(canvas: CanvasFile, source: CanvasFileItem, marks: Marks, duration?: number): NewCanvasItem | null {
  const range = normalizeMarks(marks, duration);
  if (range.in === undefined && range.out === undefined) return null;
  const size = { w: source.w, h: source.h };
  const at = placeNew(canvas, size, { near: source.id });
  const item: NewCanvasItem = { type: "file", path: source.path, kind: source.kind, ...at, ...size, ...range };
  if (source.name) (item as CanvasFileItem).name = source.name;
  return item;
}

/** The video platforms a link card marks with a glyph, by host. */
export type LinkPlatform = "youtube" | "vimeo" | "instagram" | "tiktok" | "x";

const PLATFORM_HOSTS: Array<[LinkPlatform, RegExp]> = [
  ["youtube", /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/],
  ["vimeo", /(^|\.)vimeo\.com$/],
  ["instagram", /(^|\.)instagram\.com$/],
  ["tiktok", /(^|\.)tiktok\.com$/],
  ["x", /(^|\.)(x\.com|twitter\.com)$/],
];

export const PLATFORM_NAMES: Record<LinkPlatform, string> = { youtube: "YouTube", vimeo: "Vimeo", instagram: "Instagram", tiktok: "TikTok", x: "X" };

export function linkPlatform(url: string): LinkPlatform | null {
  const host = hostOf(url)?.toLowerCase();
  if (!host) return null;
  return PLATFORM_HOSTS.find(([, pattern]) => pattern.test(host))?.[0] ?? null;
}

/** The starter sections the empty canvas offers, in a row from `origin`. */
export const STARTER_SECTIONS: ReadonlyArray<{ title: string; color: CanvasColor }> = [
  { title: "Footage", color: "blue" },
  { title: "Inspiration", color: "purple" },
  { title: "Notes", color: "yellow" },
  { title: "Script", color: "green" },
];

export const STARTER_SECTION_SIZE: CanvasSize = { w: 720, h: 900 };

export function starterSections(origin: CanvasPoint = { x: 0, y: 0 }): NewCanvasItem[] {
  return STARTER_SECTIONS.map((section, index) => ({
    type: "section",
    title: section.title,
    color: section.color,
    x: origin.x + index * (STARTER_SECTION_SIZE.w + CANVAS_GAP * 2),
    y: origin.y,
    ...STARTER_SECTION_SIZE,
  }));
}

/**
 * The size a freshly added picture or video card takes once its picture's
 * proportions (width ÷ height) are known. Alone, its long side is as long
 * as the default card's and the other matches ("long"); one of a grid keeps
 * inside its default box so it never runs into its neighbours ("inside").
 * Null when the card is not at its default size any more (the user sized
 * it) or already about right.
 */
export function fitToAspect(item: CanvasItem, aspect: number, mode: "long" | "inside" = "long"): CanvasSize | null {
  if (item.type !== "file" || (item.kind !== "video" && item.kind !== "image")) return null;
  if (!Number.isFinite(aspect) || aspect <= 0) return null;
  const standard = defaultSize(item.kind);
  if (item.w !== standard.w || item.h !== standard.h) return null;
  if (Math.abs(item.w / item.h / aspect - 1) < 0.02) return null;
  if (mode === "inside") {
    return aspect >= standard.w / standard.h
      ? { w: standard.w, h: Math.max(1, Math.round(standard.w / aspect)) }
      : { w: Math.max(1, Math.round(standard.h * aspect)), h: standard.h };
  }
  const long = Math.max(standard.w, standard.h);
  return aspect >= 1 ? { w: long, h: Math.round(long / aspect) } : { w: Math.round(long * aspect), h: long };
}

/** How long the latest agent step's cards glow. */
export const AGENT_GLOW_MS = 2400;
