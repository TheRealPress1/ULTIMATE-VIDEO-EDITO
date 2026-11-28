/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A project's planning Canvas, `canvas.json` at the project root: a free
// board the user throws footage, references, web links and notes onto while
// planning a video. It is not the stage and not the Board (the scenes view).
// The app's Canvas page draws it, agents read it with `canvas_read` and change
// it with `canvas_edit`, and the user may open it in any text editor. So the
// parser is tolerant like parseBrief: it never throws, keeps the fields it
// does not know (a newer app's, a hand edit's) so a save gives them back, and
// drops only what it cannot draw, with a warning instead of refusing the file.
// The format is documented in docs/reference/canvas.md. Pure: no file system,
// no clock, no randomness of its own (newItemId takes the caller's).

import { z } from "zod";

/** The file name inside the project folder. */
export const CANVAS_FILE = "canvas.json";

/** The format version this parser reads and the serializer writes. */
export const CANVAS_VERSION = 1;

/**
 * The largest canvas.json the app writes, in UTF-8 bytes, and the largest it
 * reads. Well under the 2 MB at which an agent checkpoint gives up on the
 * whole project, so the serializer refuses first.
 */
export const CANVAS_MAX_BYTES = 1_000_000;

/** The most items a canvas holds; a file with more keeps the first ones. */
export const CANVAS_MAX_ITEMS = 2000;

/** How far from the origin an item may sit, in canvas units; further is clamped. */
export const CANVAS_COORD_MAX = 1_000_000;

/** The largest width or height an item may have, in canvas units; larger is clamped. */
export const CANVAS_EXTENT_MAX = 100_000;

/** The longest web address a link card keeps. */
export const CANVAS_URL_MAX = 2048;

export const CANVAS_COLORS = ["default", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type CanvasColor = (typeof CANVAS_COLORS)[number];

/** What a file card shows: decided by the path's extension (see kindOfPath), never by reading the file. */
export const FILE_KINDS = ["video", "image", "audio", "document", "folder", "other"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export const CANVAS_ITEM_TYPES = ["note", "section", "file", "link"] as const;
export type CanvasItemType = (typeof CANVAS_ITEM_TYPES)[number];

/**
 * What every item has. Canvas units are CSS pixels at 100% zoom; `x`/`y` is
 * the top-left corner and grows right and down.
 *
 * Items read from disk may carry fields this type does not name: they are
 * kept, and written back after the known ones. Code that rebuilds an item
 * should spread the original rather than copy the fields it knows.
 */
export type CanvasItemBase = {
  /** Unique within the canvas; stable across edits (see newItemId). */
  id: string;
  x: number;
  y: number;
  /** Greater than 0. */
  w: number;
  /** Greater than 0. */
  h: number;
  /** "agent" when an agent made the item (canvas_edit sets it); absent for the user's own. */
  by?: "agent";
};

/** A sticky note. `text` is markdown-lite (headings, lists, bold, emphasis, code, quotes). */
export type CanvasNote = CanvasItemBase & { type: "note"; text: string; color?: CanvasColor };

/** A titled area drawn behind everything; it holds the items fully inside it. */
export type CanvasSection = CanvasItemBase & { type: "section"; title: string; color?: CanvasColor };

/**
 * A card for a file anywhere on the computer, linked where it is (never
 * copied). `path` is project-relative for a file inside the project and
 * absolute otherwise (see relativizePath); a folder's path ends with "/".
 * `in`/`out` (seconds) make the card a subclip, a "moment", of a video or
 * audio file; either may be missing (the start, the end).
 */
export type CanvasFileItem = CanvasItemBase & {
  type: "file";
  path: string;
  /** Shown instead of the file's own name. */
  name?: string;
  kind: FileKind;
  in?: number;
  out?: number;
};

/**
 * A web link. `url` and `image` are http(s) only (see isSafeWebUrl): the card
 * is opened in the browser, never navigated to inside the app. The preview
 * fields are what the page said about itself when the card was made.
 * `file` is a local copy of what the link points at (a download in
 * `assets/reference/`, say), stored like a file card's path.
 */
export type CanvasLink = CanvasItemBase & {
  type: "link";
  url: string;
  title?: string;
  site?: string;
  description?: string;
  /** The page's preview image (og:image or a video still), http(s) only. */
  image?: string;
  file?: string;
};

export type CanvasItem = CanvasNote | CanvasSection | CanvasFileItem | CanvasLink;

/**
 * The whole file. Array order is z-order: later items draw on top (sections
 * still draw behind every other item). Unknown top-level fields are kept.
 */
export type CanvasFile = { version: typeof CANVAS_VERSION; items: CanvasItem[] };

export type CanvasParseResult =
  | { ok: true; canvas: CanvasFile; warnings: string[] }
  | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Schemas: what a valid stored item is. The parser checks fields one at a
// time against these so a bad optional field costs only that field; tools
// can use them for their own input and output shapes.

export const CanvasColorSchema = z.enum(CANVAS_COLORS);
export const FileKindSchema = z.enum(FILE_KINDS);

/** Ids are opaque: any short string without control characters. */
export const CanvasItemIdSchema = z.string().min(1).max(100).regex(/^[^\u0000-\u001f\u007f]+$/, "has control characters");

/** A stored path: project-relative or absolute, without NULs. */
export const CanvasPathSchema = z.string().min(1).max(4096).refine((path) => !path.includes("\0"), "has a NUL character");

export const CanvasWebUrlSchema = z.string().refine((url) => isSafeWebUrl(url), "must be an http or https address without a user name or password");

const seconds = z.number().min(0);

const itemBase = {
  id: CanvasItemIdSchema,
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  by: z.literal("agent").optional(),
};

export const CanvasNoteSchema = z.looseObject({ ...itemBase, type: z.literal("note"), text: z.string(), color: CanvasColorSchema.optional() });
export const CanvasSectionSchema = z.looseObject({ ...itemBase, type: z.literal("section"), title: z.string(), color: CanvasColorSchema.optional() });
export const CanvasFileItemSchema = z.looseObject({
  ...itemBase,
  type: z.literal("file"),
  path: CanvasPathSchema,
  name: z.string().optional(),
  kind: FileKindSchema,
  in: seconds.optional(),
  out: seconds.optional(),
});
export const CanvasLinkSchema = z.looseObject({
  ...itemBase,
  type: z.literal("link"),
  url: CanvasWebUrlSchema,
  title: z.string().optional(),
  site: z.string().optional(),
  description: z.string().optional(),
  image: CanvasWebUrlSchema.optional(),
  file: CanvasPathSchema.optional(),
});
export const CanvasItemSchema = z.discriminatedUnion("type", [CanvasNoteSchema, CanvasSectionSchema, CanvasFileItemSchema, CanvasLinkSchema]);

/**
 * Each type's own fields in the order they are written, each with whether an
 * item is useless without it. The common fields come first (COMMON_KEYS), `by`
 * after the type's fields, unknown fields last.
 */
const TYPE_FIELDS: Record<CanvasItemType, Record<string, { schema: z.ZodType; required: boolean }>> = {
  note: { text: { schema: z.string(), required: true }, color: { schema: CanvasColorSchema, required: false } },
  section: { title: { schema: z.string(), required: true }, color: { schema: CanvasColorSchema, required: false } },
  file: {
    path: { schema: CanvasPathSchema, required: true },
    name: { schema: z.string(), required: false },
    kind: { schema: FileKindSchema, required: false },
    in: { schema: seconds, required: false },
    out: { schema: seconds, required: false },
  },
  link: {
    url: { schema: CanvasWebUrlSchema, required: true },
    title: { schema: z.string(), required: false },
    site: { schema: z.string(), required: false },
    description: { schema: z.string(), required: false },
    image: { schema: CanvasWebUrlSchema, required: false },
    file: { schema: CanvasPathSchema, required: false },
  },
};
const COMMON_KEYS = ["id", "type", "x", "y", "w", "h"] as const;
const knownKeys = (type: CanvasItemType): readonly string[] => [...COMMON_KEYS, ...Object.keys(TYPE_FIELDS[type]), "by"];
const KNOWN_KEYS: Record<CanvasItemType, readonly string[]> = {
  note: knownKeys("note"),
  section: knownKeys("section"),
  file: knownKeys("file"),
  link: knownKeys("link"),
};

/** Fields that hold a stored path, by item type: relativized on save. */
const PATH_FIELDS: Partial<Record<CanvasItemType, readonly string[]>> = { file: ["path"], link: ["file"] };

// A JSON key that would set an object's prototype when assigned. Dropped on
// read so nothing downstream has to think about it.
const PROTO = "__proto__";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The first thing wrong, as `key` and a phrase to follow it ("is missing", "must be …"). */
function firstIssue(error: z.ZodError, value: unknown): { key: string; text: string } {
  const issue = error.issues[0];
  const key = issue?.path.map(String).join(".") ?? "";
  if (!issue) return { key, text: "is invalid" };
  const at = issue.path.length === 1 && isRecord(value) ? value[String(issue.path[0])] : issue.path.length ? value : undefined;
  if (at === undefined) return { key, text: "is missing" };
  if (issue.code === "custom") return { key, text: issue.message };
  return { key, text: `is invalid (${issue.message.replace(/^Invalid (input|option): /, "")})` };
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

// ---------------------------------------------------------------------------
// Parsing

/**
 * Reads canvas.json. Empty text (a file that is not there yet, or one emptied
 * by hand) is an empty canvas. Fails only when there is nothing to draw from:
 * text that is not JSON, not an object, `items` that is not a list, a file
 * from a newer format version, or a file over CANVAS_MAX_BYTES. Everything
 * else comes back with warnings: an item it cannot draw (missing or invalid
 * id, position, size, text, path, url) is dropped; an optional field that is
 * invalid (a color it does not know, an unsafe preview image) is dropped from
 * its item; a duplicate id is renamed (`id_2`); a position or size out of
 * range is clamped; a file card's missing kind is read from its path.
 */
export function parseCanvas(text: string): CanvasParseResult {
  if (utf8Length(text) > CANVAS_MAX_BYTES) {
    return { ok: false, error: `${CANVAS_FILE} is larger than ${CANVAS_MAX_BYTES / 1_000_000} MB.` };
  }
  const source = text.replace(/^\uFEFF/, "");
  if (!source.trim()) return { ok: true, canvas: { version: CANVAS_VERSION, items: [] }, warnings: [] };

  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    return { ok: false, error: `${CANVAS_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!isRecord(data)) return { ok: false, error: `${CANVAS_FILE} must hold a JSON object.` };

  const warnings: string[] = [];
  const version = data.version;
  if (typeof version === "number" && version > CANVAS_VERSION) {
    // Writing back a newer format's file as v1 could lose what it means.
    return { ok: false, error: `${CANVAS_FILE} is format version ${version}, newer than this app reads (${CANVAS_VERSION}). Update Blackout to open it.` };
  }
  if (version !== CANVAS_VERSION) warnings.push(`version ${JSON.stringify(version) ?? "is missing"}: read as version ${CANVAS_VERSION}`);

  const raw = data.items ?? [];
  if (!Array.isArray(raw)) return { ok: false, error: `${CANVAS_FILE}: "items" must be a list.` };

  const items: CanvasItem[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < raw.length; index++) {
    if (items.length >= CANVAS_MAX_ITEMS) {
      warnings.push(`items[${index}] and after: dropped, a canvas holds at most ${CANVAS_MAX_ITEMS} items`);
      break;
    }
    const item = parseItem(raw[index], index, warnings);
    if (!item) continue;
    if (ids.has(item.id)) {
      let n = 2;
      while (ids.has(`${item.id}_${n}`)) n++;
      warnings.push(`items[${index}]: id "${item.id}" is used twice, renamed "${item.id}_${n}"`);
      item.id = `${item.id}_${n}`;
    }
    ids.add(item.id);
    items.push(item);
  }

  const canvas: Record<string, unknown> = { version: CANVAS_VERSION, items };
  for (const [key, value] of Object.entries(data)) {
    if (key === "version" || key === "items") continue;
    if (key === PROTO) {
      warnings.push(`"${PROTO}": dropped`);
      continue;
    }
    canvas[key] = value;
  }
  return { ok: true, canvas: canvas as CanvasFile, warnings };
}

function parseItem(raw: unknown, index: number, warnings: string[]): CanvasItem | null {
  const where = (id?: unknown) => `items[${index}]${typeof id === "string" && id ? ` ("${id}")` : ""}`;
  if (!isRecord(raw)) {
    warnings.push(`${where()}: dropped, not an object`);
    return null;
  }
  const type = raw.type;
  if (typeof type !== "string" || !(CANVAS_ITEM_TYPES as readonly string[]).includes(type)) {
    warnings.push(`${where(raw.id)}: dropped, type ${JSON.stringify(type) ?? "is missing"} is not one of ${CANVAS_ITEM_TYPES.join(", ")}`);
    return null;
  }
  const itemType = type as CanvasItemType;
  const item: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === PROTO) warnings.push(`${where(raw.id)}: "${PROTO}" dropped`);
    else item[key] = value;
  }

  const fields = TYPE_FIELDS[itemType];
  for (const [key, field] of Object.entries(fields)) {
    if (field.required || item[key] === undefined) continue;
    const checked = field.schema.safeParse(item[key]);
    if (!checked.success) {
      warnings.push(`${where(raw.id)}: ${key} ${firstIssue(checked.error, item[key]).text}, dropped`);
      delete item[key];
    }
  }
  if (item.by !== undefined && item.by !== "agent") {
    warnings.push(`${where(raw.id)}: by ${JSON.stringify(item.by)} is not "agent", dropped`);
    delete item.by;
  }
  if (itemType === "file") {
    if (item.kind === undefined && typeof item.path === "string") item.kind = kindOfPath(item.path);
    if (typeof item.in === "number" && typeof item.out === "number" && item.out <= item.in) {
      warnings.push(`${where(raw.id)}: out (${item.out}) is not after in (${item.in}), both dropped`);
      delete item.in;
      delete item.out;
    }
  }

  const schema = { note: CanvasNoteSchema, section: CanvasSectionSchema, file: CanvasFileItemSchema, link: CanvasLinkSchema }[itemType];
  const checked = schema.safeParse(item);
  if (!checked.success) {
    const issue = firstIssue(checked.error, item);
    warnings.push(`${where(raw.id)}: dropped, ${issue.key || "item"} ${issue.text}`);
    return null;
  }

  for (const key of ["x", "y"] as const) {
    const value = item[key] as number;
    const clamped = clamp(value, -CANVAS_COORD_MAX, CANVAS_COORD_MAX);
    if (clamped !== value) {
      warnings.push(`${where(raw.id)}: ${key} ${value} is out of range, clamped to ${clamped}`);
      item[key] = clamped;
    }
  }
  for (const key of ["w", "h"] as const) {
    const value = item[key] as number;
    if (value > CANVAS_EXTENT_MAX) {
      warnings.push(`${where(raw.id)}: ${key} ${value} is too large, clamped to ${CANVAS_EXTENT_MAX}`);
      item[key] = CANVAS_EXTENT_MAX;
    }
  }
  return item as CanvasItem;
}

// ---------------------------------------------------------------------------
// Writing

export type SerializeCanvasOptions = {
  /**
   * The project folder (absolute). Paths inside it are written
   * project-relative so the project can move; others stay absolute. Without
   * it paths are written as they are.
   */
  projectDir?: string;
};

/**
 * The file's text: 2-space JSON and a trailing newline, keys in a stable
 * order (an item's id, type, x, y, w, h, its type's fields, `by`, then
 * unknown fields as they came) so a save changes only the lines that changed.
 * Throws over CANVAS_MAX_ITEMS items or CANVAS_MAX_BYTES bytes: a file that
 * big would not be read back.
 */
export function serializeCanvas(canvas: CanvasFile, options: SerializeCanvasOptions = {}): string {
  if (canvas.items.length > CANVAS_MAX_ITEMS) {
    throw new Error(`The canvas has ${canvas.items.length} items; it can hold at most ${CANVAS_MAX_ITEMS}. Remove some before saving.`);
  }
  const out: Record<string, unknown> = { version: CANVAS_VERSION, items: canvas.items.map((item) => orderedItem(item, options.projectDir)) };
  for (const key of Object.keys(canvas)) {
    if (key === "version" || key === "items" || key === PROTO) continue;
    out[key] = (canvas as Record<string, unknown>)[key];
  }
  const text = `${JSON.stringify(out, null, 2)}\n`;
  const bytes = utf8Length(text);
  if (bytes > CANVAS_MAX_BYTES) {
    throw new Error(`The canvas would take ${(bytes / 1_000_000).toFixed(1)} MB; ${CANVAS_FILE} can be at most ${CANVAS_MAX_BYTES / 1_000_000} MB. Shorten long notes or remove items before saving.`);
  }
  return text;
}

function orderedItem(item: CanvasItem, projectDir: string | undefined): Record<string, unknown> {
  const source = item as Record<string, unknown>;
  const known: readonly string[] = KNOWN_KEYS[item.type] ?? COMMON_KEYS;
  const paths = PATH_FIELDS[item.type] ?? [];
  const out: Record<string, unknown> = {};
  const put = (key: string) => {
    const value = source[key];
    if (value === undefined) return;
    out[key] = paths.includes(key) && typeof value === "string" && projectDir ? relativizePath(value, projectDir) : value;
  };
  for (const key of known) put(key);
  for (const key of Object.keys(source)) if (!known.includes(key) && key !== PROTO) put(key);
  return out;
}

/** UTF-8 byte length without allocating the bytes. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Paths. String logic on `/`-separated paths, never the file system: the
// model runs in the renderer too, and a path is stored as the user gave it
// (symlinks are not resolved, case is compared as written).

const isAbsolutePath = (path: string): boolean => path.startsWith("/");

/** Collapses `//`, `.` and `..` segments; keeps a trailing `/` (a folder). */
function normalizePath(path: string): string {
  const absolute = isAbsolutePath(path);
  const folder = path.length > 1 && path.endsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  const joined = (absolute ? "/" : "") + parts.join("/");
  if (!joined) return folder ? "./" : ".";
  return folder && !joined.endsWith("/") ? `${joined}/` : joined;
}

/**
 * The absolute path a stored path names: an absolute one as it is (cleaned
 * up), a relative one against the project folder. Without an absolute
 * `projectDir` a relative path comes back relative.
 */
export function resolveItemPath(path: string, projectDir: string): string {
  if (isAbsolutePath(path) || !isAbsolutePath(projectDir)) return normalizePath(path);
  return normalizePath(`${projectDir}/${path}`);
}

/**
 * The form a path is stored in: relative to the project for a path inside
 * it (the project folder itself is `.`), absolute for anything else,
 * including a relative path whose `..` leads out of the project. Safe to
 * call on a path already stored (idempotent).
 */
export function relativizePath(path: string, projectDir: string): string {
  if (!isAbsolutePath(projectDir)) return normalizePath(path);
  const absolute = resolveItemPath(path, projectDir);
  const root = normalizePath(projectDir).replace(/\/+$/, "");
  if (!root) return absolute; // the file system root holds every path; keep them absolute
  if (absolute === root) return ".";
  if (absolute === `${root}/`) return "./";
  return absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute;
}

// The extensions each kind is known by. Video, image and audio follow the
// Media tab (apps/web/src/components/sidebar-left/media-browser-data.ts
// KINDS), which this package cannot import, plus a few camera raw formats.
const KIND_EXTENSIONS: Record<Exclude<FileKind, "folder" | "other">, readonly string[]> = {
  video: ["mp4", "mov", "m4v", "mkv", "webm", "avi", "mxf", "braw", "r3d", "mts", "m2ts", "3gp", "mpg", "mpeg", "insv", "lrv"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tif", "tiff", "bmp", "svg", "avif", "raw", "cr2", "cr3", "nef", "arw", "dng", "psd", "exr"],
  audio: ["wav", "mp3", "m4a", "aac", "aif", "aiff", "flac", "ogg", "opus", "caf", "bwf"],
  document: ["pdf", "txt", "md", "rtf", "doc", "docx", "pages", "key", "numbers", "xls", "xlsx", "ppt", "pptx", "csv", "fdx", "fountain"],
};
const KIND_BY_EXTENSION = new Map<string, FileKind>(
  (Object.entries(KIND_EXTENSIONS) as [FileKind, readonly string[]][]).flatMap(([kind, extensions]) => extensions.map((extension) => [extension, kind] as const)),
);

/** A path's kind by its extension; "folder" for a path ending with "/", "other" for anything unknown. */
export function kindOfPath(path: string): FileKind {
  if (path.endsWith("/")) return "folder";
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "other";
  return KIND_BY_EXTENSION.get(name.slice(dot + 1).toLowerCase()) ?? "other";
}

/**
 * Whether `url` may be stored on a link card: http or https, a host, no user
 * name or password, no spaces or control characters, at most CANVAS_URL_MAX
 * characters. Everything else (`javascript:`, `file:`, `data:`, app schemes)
 * would run or open something on a click instead of showing a page.
 */
export function isSafeWebUrl(url: string): boolean {
  if (typeof url !== "string" || !url || url.length > CANVAS_URL_MAX || /[\s\u0000-\u001f\u007f]/.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (parsed.protocol === "http:" || parsed.protocol === "https:") && !!parsed.hostname && !parsed.username && !parsed.password;
}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const ID_PREFIX: Record<CanvasItemType, string> = { note: "n", section: "s", file: "f", link: "l" };

/**
 * A short id such as `n_7f3k2a`: a letter for the type (`i` without one) and
 * six base-36 characters drawn from `random` (a `Math.random`-like function
 * returning [0, 1)). Pass the ids in use as `taken` to never repeat one.
 */
export function newItemId(random: () => number, type?: CanvasItemType, taken?: { has(id: string): boolean }): string {
  const prefix = `${type ? ID_PREFIX[type] : "i"}_`;
  const draw = (length: number) => {
    let id = prefix;
    for (let index = 0; index < length; index++) {
      const value = random();
      id += ID_ALPHABET[Number.isFinite(value) ? clamp(Math.floor(value * 36), 0, 35) : 0];
    }
    return id;
  };
  for (let attempt = 0; attempt < 16; attempt++) {
    const id = draw(attempt < 8 ? 6 : 10);
    if (!taken?.has(id)) return id;
  }
  // A `random` that keeps repeating itself; a counter still ends the search.
  const id = draw(10);
  let n = 2;
  while (taken?.has(`${id}${n}`)) n++;
  return `${id}${n}`;
}
