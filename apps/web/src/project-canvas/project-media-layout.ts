/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// "Lay out this project's media": a project made before the Canvas opens on
// an empty board, though its media library (assets.yml) already holds the
// footage. One click puts that library on the board, a section per kind
// (Footage, Pictures, Sound) with a grid of cards in each, and the Brief
// beside them. Nothing is copied or linked again: the cards point at the
// assets' own sources, stored as canvas.json stores any path.
//
// The manifest comes from main as parsed YAML that anyone may have edited,
// so it is read defensively: a record that is not an asset, a URL source, a
// folder or anything that is not a picture, a clip or a sound gets no card.

import { BRIEF_FILE, CANVAS_GAP, CANVAS_SECTION_HEADER, CANVAS_SECTION_PADDING, defaultSize, gridLayout, gridSize, kindOfPath, relativizePath } from "@diffusionstudio/dapi";
import { assetName, isUrlSource, normalizeManifest } from "@diffusionstudio/assets";

import { BRIEF_CARD_SIZE, baseName } from "./canvas-card-data";

import type { AssetRecord } from "@diffusionstudio/assets";
import type { CanvasColor, CanvasPoint, CanvasSize } from "@diffusionstudio/dapi";
import type { NewCanvasItem } from "./types";

export type MediaKind = "video" | "image" | "audio";

/** One library asset as a card shows it: its source as canvas.json stores it, and its library name when that differs from the file's. */
export type ProjectMediaEntry = { path: string; name?: string };

/** The library's media by kind, each in library order. */
export type ProjectMedia = Record<MediaKind, ProjectMediaEntry[]>;

/** The most cards a section gets; the rest are counted in a note at its end, so a huge library never fills the canvas's item limit. */
export const PROJECT_MEDIA_CAP = 150;

/** The proportions (width ÷ height) each section's grid is about, on its own. */
const SECTION_ASPECT = 1.5;

/** The space between sections, as between the starter sections. */
const SECTION_SPACING = CANVAS_GAP * 2;

const SECTIONS: ReadonlyArray<{ kind: MediaKind; title: string; color: CanvasColor; one: string; many: string }> = [
  { kind: "video", title: "Footage", color: "blue", one: "clip", many: "clips" },
  { kind: "image", title: "Pictures", color: "purple", one: "picture", many: "pictures" },
  { kind: "audio", title: "Sound", color: "green", one: "sound", many: "sounds" },
];

const TYPE_KINDS = new Map<string, MediaKind>([
  ["VIDEO", "video"],
  ["IMAGE", "image"],
  ["AUDIO", "audio"],
]);

// Library entries that are not a card of their own: a transcript or script
// belongs to its clip, a sequence is a folder of frames, a mask a matte.
const NOT_MEDIA = new Set(["TRANSCRIPT", "SCRIPT", "SEQUENCE", "MASK"]);

const isMediaKind = (kind: string): kind is MediaKind => kind === "video" || kind === "image" || kind === "audio";

/** What card an asset gets: by its type, else its MIME type, else its file's extension; null for none. */
function mediaKindOf(record: AssetRecord): MediaKind | null {
  const byType = TYPE_KINDS.get(record.type);
  if (byType) return byType;
  if (NOT_MEDIA.has(record.type)) return null;
  const mime = /^(video|image|audio)\//i.exec(record.mimeType)?.[1].toLowerCase();
  if (mime && isMediaKind(mime)) return mime;
  const byPath = kindOfPath(record.source);
  return isMediaKind(byPath) ? byPath : null;
}

/**
 * The media in a manifest as main read it (anything: a missing file is
 * null, a hand-edited one may be malformed), by kind and in library order.
 * One entry per file: a second asset over the same source is left out.
 */
export function readProjectMedia(manifest: unknown, projectDir: string): ProjectMedia {
  const media: ProjectMedia = { video: [], image: [], audio: [] };
  const seen = new Set<string>();
  for (const record of normalizeManifest(manifest).assets) {
    if (isUrlSource(record.source) || /[/\\]$/.test(record.source)) continue;
    const kind = mediaKindOf(record);
    if (!kind) continue;
    const path = relativizePath(record.source, projectDir);
    if (path === "." || seen.has(path)) continue;
    seen.add(path);
    // A renamed asset keeps its file's name on disk; the card shows the name the Project panel does.
    const name = assetName(record);
    media[kind].push(name && name !== baseName(path) ? { path, name } : { path });
  }
  return media;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What the button lays out ("12 clips, 3 pictures and the brief"); null when there is nothing to lay out. */
export function projectMediaSummary(media: ProjectMedia, brief: boolean): string | null {
  const parts = SECTIONS.filter((section) => media[section.kind].length).map((section) => plural(media[section.kind].length, section.one, section.many));
  if (!parts.length) return brief ? "The brief" : null;
  const list = parts.join(", ");
  return brief ? `${list} and the brief` : list;
}

/** How tall a grid of `cells` is on its own, at about SECTION_ASPECT. */
function naturalHeight(cells: number, cell: CanvasSize): number {
  const columns = Math.max(1, Math.min(cells, Math.round(Math.sqrt((cells * (cell.h + CANVAS_GAP) * SECTION_ASPECT) / (cell.w + CANVAS_GAP)))));
  return gridSize(cells, cell, { columns }).h;
}

export type ProjectMediaLayoutOptions = {
  /** Whether the project has a brief.md, which gets its card beside the sections. */
  brief: boolean;
  /** The top-left of the whole layout. */
  origin: CanvasPoint;
};

/**
 * The cards for `media`: a section per kind that has any, side by side and
 * top-aligned from `origin`, each holding its cards fully inside it (so
 * dragging the section carries them), and the Brief card to their right.
 * The sections are one band: each grid is as tall as the tallest section
 * would be on its own, a short list taking fewer, longer columns, so the
 * band frames well on a wide screen. Past PROJECT_MEDIA_CAP a section's last
 * cell is a note counting the rest.
 */
export function layoutProjectMedia(media: ProjectMedia, options: ProjectMediaLayoutOptions): NewCanvasItem[] {
  const { origin } = options;
  const plans = SECTIONS.filter((section) => media[section.kind].length).map((section) => {
    const entries = media[section.kind];
    const shown = entries.slice(0, PROJECT_MEDIA_CAP);
    const rest = entries.length - shown.length;
    const cell = defaultSize(section.kind);
    return { section, shown, rest, cell, cells: shown.length + (rest ? 1 : 0) };
  });
  const height = Math.max(0, ...plans.map((plan) => naturalHeight(plan.cells, plan.cell)));

  const items: NewCanvasItem[] = [];
  let x = origin.x;
  for (const { section, shown, rest, cell, cells } of plans) {
    const rows = Math.max(1, Math.min(cells, Math.floor((height + CANVAS_GAP) / (cell.h + CANVAS_GAP))));
    const columns = Math.ceil(cells / rows);
    const grid = gridSize(cells, cell, { columns });
    const w = grid.w + 2 * CANVAS_SECTION_PADDING;
    items.push({ type: "section", title: section.title, color: section.color, x, y: origin.y, w, h: CANVAS_SECTION_HEADER + grid.h + CANVAS_SECTION_PADDING });
    const points = gridLayout(cells, cell, { x: x + CANVAS_SECTION_PADDING, y: origin.y + CANVAS_SECTION_HEADER }, { columns });
    shown.forEach((entry, index) => items.push({ type: "file", ...entry, kind: section.kind, ...points[index], ...cell }));
    if (rest) items.push({ type: "note", text: `…and ${plural(rest, `more ${section.one}`, `more ${section.many}`)} in the Project panel`, ...points[shown.length], ...cell });
    x += w + SECTION_SPACING;
  }
  if (options.brief) items.push({ type: "file", path: BRIEF_FILE, kind: "document", name: "Brief", x, y: origin.y, ...BRIEF_CARD_SIZE });
  return items;
}
