/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What canvas_edit's actions do to a canvas, as data: no file system, no
// network, no clock. The handler (./canvas.ts) gathers what the actions need
// from outside first (each file's kind and whether it is there, each link's
// preview), then runs them here on the canvas it read, so a retry after a
// write conflict replays them on the newer canvas without fetching again.
// New items are placed by the same rules as the Canvas page's own
// (canvas-layout.ts placeNew) and marked `by: "agent"`.

import {
  CANVAS_COORD_MAX,
  CANVAS_SECTION_HEADER,
  CANVAS_SECTION_PADDING,
  CANVAS_TITLE_MAX,
  DapiError,
  boundsOf,
  containsRect,
  defaultSize,
  isSafeWebUrl,
  itemsInSection,
  newItemId,
  placeNew,
} from "@diffusionstudio/dapi";

import type { CanvasEditAction, CanvasFile, CanvasItem, CanvasItemType, CanvasPoint, CanvasSection, CanvasSize, FileKind } from "@diffusionstudio/dapi";
import type { CanvasLinkPreview } from "../../canvas-types";

/** A path an action names, as the handler found it: absolute (a folder's ends with "/"), and what kind of card it makes. */
export type CanvasPathFacts = { path: string; kind: FileKind };

export type CanvasEditInputs = {
  /** By the path as the action gave it. */
  files: ReadonlyMap<string, CanvasPathFacts>;
  /** By url; a link without one gets no preview fields. */
  previews: ReadonlyMap<string, CanvasLinkPreview>;
  /** Randomness for new ids (Math.random in the app). */
  random: () => number;
};

export type CanvasEditOutcome = {
  canvas: CanvasFile;
  /** Each action's item, in order. */
  results: { action: CanvasEditAction["action"]; id: string }[];
  /** Items the call added or changed, in the order first touched. */
  touched: string[];
  removed: string[];
  warnings: string[];
};

/** The longest preview description a link card keeps. */
const DESCRIPTION_MAX = 600;

/** A note's text area: the card's padding and a line of 12.5 px text, roughly, so a long note starts tall enough to read. */
const NOTE_PADDING = 28;
const NOTE_LINE = 19;
const NOTE_CHAR = 7;
const NOTE_HEIGHT_MAX = 2400;

/** How tall a note of `text` starts at width `w`: the default, or more for a long one. */
export function noteHeight(text: string, w: number): number {
  const perLine = Math.max(8, Math.floor((w - NOTE_PADDING) / NOTE_CHAR));
  const lines = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.min(NOTE_HEIGHT_MAX, Math.max(defaultSize("note").h, NOTE_PADDING + lines * NOTE_LINE));
}

const clampCoordinate = (value: number) => Math.min(CANVAS_COORD_MAX, Math.max(-CANVAS_COORD_MAX, value));

/** A preview string as a card keeps it: one trimmed line, capped. */
function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

const notFound = (id: string) =>
  new DapiError("not-found", `No item "${id}" is on the canvas. Call canvas_read for the items as they are now.`);

/**
 * Runs `actions` in order on a copy of `canvas`. Throws a DapiError naming
 * the action at fault (and changes nothing) when one cannot be done: an id
 * that is not there, a section that is not a section, a user's item to
 * remove without `force`, a moment on a file that is not video or audio.
 */
export function applyCanvasActions(canvas: CanvasFile, actions: readonly CanvasEditAction[], inputs: CanvasEditInputs): CanvasEditOutcome {
  // Items are copied before anything changes, so unknown fields ride along and the input stays as read.
  const items: CanvasItem[] = canvas.items.map((item) => ({ ...item }));
  const next = (): CanvasFile => ({ ...canvas, items });
  const results: CanvasEditOutcome["results"] = [];
  const touched: string[] = [];
  const removed: string[] = [];
  const warnings: string[] = [];
  const touch = (id: string) => {
    if (!touched.includes(id)) touched.push(id);
  };

  const existing = (id: string): CanvasItem => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw notFound(id);
    return item;
  };
  const existingSection = (id: string): CanvasSection => {
    const item = existing(id);
    if (item.type !== "section") throw new DapiError("wrong-kind", `"${id}" is a ${item.type}, not a section.`);
    return item;
  };
  const taken = { has: (id: string) => items.some((item) => item.id === id) };
  const takeId = (given: string | undefined, type: CanvasItemType): string => {
    if (given === undefined) return newItemId(inputs.random, type, taken);
    if (taken.has(given)) throw new DapiError("invalid-input", `id "${given}" is already on the canvas; choose another or leave id out.`);
    return given;
  };

  /** Grows `section` to hold `rect` with its usual margin; a section never shrinks for an agent. */
  const grow = (section: CanvasSection, rect: CanvasPoint & CanvasSize) => {
    if (containsRect(section, { x: rect.x, y: rect.y, w: rect.w + CANVAS_SECTION_PADDING, h: rect.h + CANVAS_SECTION_PADDING })) return;
    const right = Math.max(section.x + section.w, rect.x + rect.w + CANVAS_SECTION_PADDING);
    const bottom = Math.max(section.y + section.h, rect.y + rect.h + CANVAS_SECTION_PADDING);
    section.w = right - section.x;
    section.h = bottom - section.y;
    touch(section.id);
  };

  /** Where a new item of `size` goes, on the canvas as it is now (earlier actions included). */
  const place = (size: CanvasSize, where: { near?: string; section?: string; at?: CanvasPoint }, among: CanvasItem[] = items): CanvasPoint => {
    if (where.near !== undefined) existing(where.near);
    const into = where.section !== undefined ? existingSection(where.section) : undefined;
    const point = placeNew({ ...canvas, items: among }, size, { near: where.near, in: into?.id, at: where.at });
    const spot = { x: clampCoordinate(point.x), y: clampCoordinate(point.y) };
    if (into) grow(into, { ...spot, ...size });
    return spot;
  };

  const add = (item: CanvasItem, action: CanvasEditAction["action"]) => {
    items.push(item);
    touch(item.id);
    results.push({ action, id: item.id });
  };

  for (const [index, action] of actions.entries()) {
    try {
      switch (action.action) {
        case "add_note": {
          const w = action.w ?? defaultSize("note").w;
          const size = { w, h: action.h ?? noteHeight(action.text, w) };
          const id = takeId(action.id, "note");
          add({ id, type: "note", ...place(size, action), ...size, text: action.text, ...(action.color && action.color !== "default" ? { color: action.color } : {}), by: "agent" }, action.action);
          break;
        }
        case "update_note": {
          const item = existing(action.id);
          if (item.type !== "note") throw new DapiError("wrong-kind", `"${action.id}" is a ${item.type}, not a note.`);
          if (action.text !== undefined) item.text = action.text;
          if (action.color === "default") delete item.color;
          else if (action.color !== undefined) item.color = action.color;
          touch(item.id);
          results.push({ action: action.action, id: item.id });
          break;
        }
        case "add_section": {
          const id = takeId(action.id, "section");
          let rect: CanvasPoint & CanvasSize;
          if (action.around) {
            const bounds = boundsOf(action.around.map(existing))!;
            rect = {
              x: clampCoordinate(bounds.x - CANVAS_SECTION_PADDING),
              y: clampCoordinate(bounds.y - CANVAS_SECTION_HEADER),
              w: bounds.w + 2 * CANVAS_SECTION_PADDING,
              h: bounds.h + CANVAS_SECTION_HEADER + CANVAS_SECTION_PADDING,
            };
          } else {
            const size = { w: action.w ?? defaultSize("section").w, h: action.h ?? defaultSize("section").h };
            rect = { ...place(size, { near: action.near, at: action.at }), ...size };
          }
          add({ id, type: "section", ...rect, title: action.title, ...(action.color && action.color !== "default" ? { color: action.color } : {}), by: "agent" }, action.action);
          break;
        }
        case "add_link": {
          const preview = inputs.previews.get(action.url) ?? {};
          const title = clean(action.title, CANVAS_TITLE_MAX) ?? clean(preview.title, CANVAS_TITLE_MAX);
          const site = clean(preview.site, CANVAS_TITLE_MAX);
          const description = clean(preview.description, DESCRIPTION_MAX);
          const image = typeof preview.image === "string" && isSafeWebUrl(preview.image) ? preview.image : undefined;
          const file = action.file === undefined ? undefined : facts(inputs, action.file).path;
          if (!title && !image) warnings.push(`actions[${index}]: ${action.url} gave no title or preview image; the card shows the address.`);
          const size = defaultSize("link");
          const id = takeId(action.id, "link");
          add({
            id, type: "link", ...place(size, action), ...size, url: action.url,
            ...(title ? { title } : {}), ...(site ? { site } : {}), ...(description ? { description } : {}), ...(image ? { image } : {}), ...(file ? { file } : {}),
            by: "agent",
          }, action.action);
          break;
        }
        case "add_file": {
          const { path, kind } = facts(inputs, action.path);
          if ((action.in !== undefined || action.out !== undefined) && kind !== "video" && kind !== "audio") {
            throw new DapiError("invalid-input", `in and out make a moment of a video or audio file; ${path} is ${kind === "other" ? "not a media file" : `a ${kind}`}.`);
          }
          const size = defaultSize(kind);
          const id = takeId(action.id, "file");
          const name = clean(action.name, CANVAS_TITLE_MAX);
          add({
            id, type: "file", ...place(size, action), ...size, path, ...(name ? { name } : {}), kind,
            ...(action.in !== undefined ? { in: action.in } : {}), ...(action.out !== undefined ? { out: action.out } : {}),
            by: "agent",
          }, action.action);
          break;
        }
        case "move": {
          const item = existing(action.id);
          // A section carries what lies fully inside it, as a drag on the Canvas does.
          const carried = item.type === "section" ? itemsInSection(next(), item.id) : [];
          let target: CanvasPoint;
          if (action.x !== undefined && action.y !== undefined) target = { x: action.x, y: action.y };
          else {
            if (action.section !== undefined && (action.section === item.id || carried.some((inner) => inner.id === action.section))) {
              throw new DapiError("invalid-input", `"${action.id}" cannot move into itself or a section inside it.`);
            }
            const staying = items.filter((other) => other !== item && !carried.includes(other));
            target = place({ w: item.w, h: item.h }, { near: action.near, section: action.section }, staying);
          }
          const dx = clampCoordinate(target.x) - item.x;
          const dy = clampCoordinate(target.y) - item.y;
          for (const moving of [item, ...carried]) {
            if (!dx && !dy) break;
            moving.x = clampCoordinate(moving.x + dx);
            moving.y = clampCoordinate(moving.y + dy);
            touch(moving.id);
          }
          touch(item.id);
          results.push({ action: action.action, id: item.id });
          break;
        }
        case "resize": {
          const item = existing(action.id);
          item.w = action.w;
          item.h = action.h;
          touch(item.id);
          results.push({ action: action.action, id: item.id });
          break;
        }
        case "set_color": {
          const item = existing(action.id);
          if (item.type !== "note" && item.type !== "section") throw new DapiError("wrong-kind", `"${action.id}" is a ${item.type} card; only notes and sections have a color.`);
          if (action.color === "default") delete item.color;
          else item.color = action.color;
          touch(item.id);
          results.push({ action: action.action, id: item.id });
          break;
        }
        case "remove": {
          const item = existing(action.id);
          if (item.by !== "agent" && !action.force) {
            throw new DapiError(
              "invalid-input",
              `"${action.id}" is the user's ${item.type}; canvas_edit removes only items an agent made. Leave it, or pass force: true if the user asked for it to go.`,
            );
          }
          items.splice(items.indexOf(item), 1);
          removed.push(item.id);
          const at = touched.indexOf(item.id);
          if (at >= 0) touched.splice(at, 1);
          results.push({ action: action.action, id: item.id });
          break;
        }
      }
    } catch (error) {
      if (error instanceof DapiError) throw new DapiError(error.code, `actions[${index}] (${action.action}): ${error.message} Nothing was changed.`);
      throw error;
    }
  }
  return { canvas: next(), results, touched, removed, warnings };
}

function facts(inputs: CanvasEditInputs, path: string): CanvasPathFacts {
  const found = inputs.files.get(path);
  // The handler looks every path up before running the actions; one it missed is a bug, not the agent's mistake.
  if (!found) throw new Error(`canvas_edit: ${path} was not looked up`);
  return found;
}
