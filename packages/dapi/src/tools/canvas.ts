/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The project's planning Canvas for agents (canvas.json, see ../canvas.ts and
// docs/reference/canvas.md): canvas_read and canvas_edit, both main tools so
// they work on the Canvas page, where no editor is mounted. canvas_edit is
// the one way an agent changes the board: it places cards where a person
// would (canvas-layout.ts), marks them as the agent's, never overwrites a
// change it has not seen (`revision`), and fetches a link's preview before
// writing, so nothing rewrites the file after the turn's checkpoint.
// Placement fields are `near`, `section` and `at`; none is named `output`,
// `folder` or `dir`, which the write policy would judge as a place on disk.

import { z } from "zod";
import { defineTool } from "../tool";
import { BRIEF_FILE } from "../brief";
import {
  CANVAS_COLORS,
  CANVAS_COORD_MAX,
  CANVAS_EXTENT_MAX,
  CANVAS_FILE,
  CANVAS_ITEM_TYPES,
  CanvasFileItemSchema,
  CanvasItemIdSchema,
  CanvasLinkSchema,
  CanvasNoteSchema,
  CanvasSectionSchema,
  CanvasWebUrlSchema,
} from "../canvas";

/** The most changes one canvas_edit call makes. */
export const CANVAS_EDIT_MAX_ACTIONS = 50;

/** The longest note canvas_edit writes, in characters. */
export const CANVAS_NOTE_MAX = 20_000;

/** The longest section title, card name or link title canvas_edit writes. */
export const CANVAS_TITLE_MAX = 200;

/** How many items canvas_read returns unless asked for more. */
export const CANVAS_READ_DEFAULT_LIMIT = 500;

/** The most items one canvas_read returns (a canvas holds at most this many). */
export const CANVAS_READ_MAX_LIMIT = 2000;

/** A canvas.json version as canvas_read reports it: the sha1 of its bytes. */
export const CanvasRevision = z.string().regex(/^[0-9a-f]{40}$/, "use the revision canvas_read or canvas_edit returned");

const ProjectFolder = z.string().trim().min(1).max(4096);
const ItemId = CanvasItemIdSchema.describe("an item's id, as canvas_read lists it");
const Color = z.enum(CANVAS_COLORS);
const Coordinate = z.number().min(-CANVAS_COORD_MAX).max(CANVAS_COORD_MAX);
const Extent = z.number().min(1).max(CANVAS_EXTENT_MAX);
const Seconds = z.number().min(0).max(24 * 3600);

const newId = CanvasItemIdSchema.optional().describe(
  "an id of your choosing that no item has yet, so later actions in the same call can name the new item (near, section); default: a fresh one, returned in results",
);
const near = ItemId.optional().describe("place it to the right of this item, top-aligned, past whatever is in the way");
const section = ItemId.optional().describe("place it inside this section, in rows below its title; the section grows when it is full");
const at = z
  .object({ x: Coordinate, y: Coordinate })
  .optional()
  .describe("its top-left in canvas units (CSS pixels at 100%), or the nearest free spot to the right of it");

const AddNote = z.object({
  action: z.literal("add_note"),
  id: newId,
  text: z.string().min(1).max(CANVAS_NOTE_MAX).describe("markdown-lite: # headings, - or 1. lists, **bold**, *emphasis*, `code`, > quotes"),
  color: Color.optional().describe("the note's tint (default: default)"),
  w: Extent.optional().describe("width in canvas units (default 240)"),
  h: Extent.optional().describe("height in canvas units (default: grown to fit the text)"),
  near,
  section,
  at,
});

const UpdateNote = z.object({
  action: z.literal("update_note"),
  id: ItemId,
  text: z.string().max(CANVAS_NOTE_MAX).optional().describe("the note's whole new text"),
  color: Color.optional(),
});

const AddSection = z.object({
  action: z.literal("add_section"),
  id: newId,
  title: z.string().max(CANVAS_TITLE_MAX),
  color: Color.optional(),
  around: z
    .array(ItemId)
    .min(1)
    .max(500)
    .optional()
    .describe("draw the section around these items, so they become its content; exclusive with near, at, w and h"),
  w: Extent.optional().describe("width (default 960)"),
  h: Extent.optional().describe("height (default 600)"),
  near,
  at,
});

const AddLink = z.object({
  action: z.literal("add_link"),
  id: newId,
  url: CanvasWebUrlSchema.describe("an http or https address; Blackout fetches the page's title and preview image before the card is written"),
  title: z.string().max(CANVAS_TITLE_MAX).optional().describe("the card's title (default: the page's own)"),
  file: z
    .string()
    .min(1)
    .max(4096)
    .optional()
    .describe("an absolute or project-relative path of a local copy of what the link shows, such as a media_download result's `path`"),
  near,
  section,
  at,
});

const AddFile = z.object({
  action: z.literal("add_file"),
  id: newId,
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe("the file or folder, absolute or project-relative; it must exist, and it is linked where it is, never copied"),
  name: z.string().max(CANVAS_TITLE_MAX).optional().describe("shown instead of the file's own name, e.g. a moment's label"),
  in: Seconds.optional().describe("video or audio only: where the moment (a subclip card) starts, in source seconds"),
  out: Seconds.optional().describe("video or audio only: where it ends, in source seconds; after `in`"),
  near,
  section,
  at,
});

const Move = z.object({
  action: z.literal("move"),
  id: ItemId,
  x: Coordinate.optional().describe("new left edge; with y"),
  y: Coordinate.optional().describe("new top edge; with x"),
  near: ItemId.optional().describe("move it beside this item instead"),
  section: ItemId.optional().describe("move it into this section instead"),
});

const Resize = z.object({ action: z.literal("resize"), id: ItemId, w: Extent, h: Extent });

const SetColor = z.object({
  action: z.literal("set_color"),
  id: ItemId.describe("a note or a section"),
  color: Color,
});

const Remove = z.object({
  action: z.literal("remove"),
  id: ItemId,
  force: z
    .boolean()
    .optional()
    .describe("also remove an item the user made (by default only items marked by: \"agent\" are removed); only when the user asked for it"),
});

export const CanvasEditAction = z.discriminatedUnion("action", [AddNote, UpdateNote, AddSection, AddLink, AddFile, Move, Resize, SetColor, Remove]);
export type CanvasEditAction = z.output<typeof CanvasEditAction>;

/** canvas_edit's action names, in the order the schema lists them. */
export const CANVAS_EDIT_ACTIONS: readonly CanvasEditAction["action"][] = CanvasEditAction.options.map((option) => option.shape.action.value);

/** The actions that change an item already on the canvas, which need the revision they were decided on. */
export const CANVAS_ACTIONS_NEEDING_REVISION = ["update_note", "move", "resize", "set_color", "remove"] as const;

const readExtras = {
  section: z.string().nullable().describe("the id of the smallest section holding the item, or null"),
  resolvedPath: z.string().optional().describe("a file card's path, or a link's local copy, as an absolute path"),
  exists: z
    .boolean()
    .nullable()
    .optional()
    .describe("whether that file is there; null when it was not checked (outside the project in a folder macOS asks permission for)"),
  cloud: z.boolean().optional().describe("true when the file's bytes are still in iCloud or OneDrive: ask the user to download it before inspecting it"),
};

/** An item as the canvas tools return it: its stored fields (unknown ones too), plus where it is and what it points at. */
export const CanvasReadItem = z.discriminatedUnion("type", [
  CanvasNoteSchema.extend(readExtras),
  CanvasSectionSchema.extend(readExtras),
  CanvasFileItemSchema.extend(readExtras),
  CanvasLinkSchema.extend(readExtras),
]);
export type CanvasReadItem = z.output<typeof CanvasReadItem>;

export const canvasRead = defineTool({
  name: "canvas_read",
  title: "Read the planning Canvas",
  description: `Read a project's planning Canvas (${CANVAS_FILE} at the project root; not the stage, the scene canvas or the Board): the free board the user fills with footage, images, documents, web links, notes and sections while planning a video. Returns every item in z-order with its stored fields: notes (text, color), sections (title; they hold the items fully inside them), file cards (path, kind video, image, audio, document, folder or other, optional name, and in/out seconds for a moment of a video) and link cards (url, title, site, description, preview image, optional local copy), each with its position and size in canvas units, by: "agent" on items an agent made, the section that holds it, and for files the absolute path to pass to analyze, grab, transcribe or probe, and whether the file is there. Also says whether the project's ${BRIEF_FILE} (the script and plan, which a Brief card shows) exists, and the revision to pass to canvas_edit. Always pass project, the folder this chat works in: the user can open another project while you work. Reads only.`,
  input: z.object({
    project: ProjectFolder.describe("the project folder (absolute): the folder this chat works in; there is no default, since the project open in Blackout can change while you work"),
    section: ItemId.optional().describe("only the items inside this section (and the section itself)"),
    types: z.array(z.enum(CANVAS_ITEM_TYPES)).min(1).optional().describe("only items of these types: note, section, file, link"),
    limit: z
      .int()
      .min(1)
      .max(CANVAS_READ_MAX_LIMIT)
      .default(CANVAS_READ_DEFAULT_LIMIT)
      .describe(`the most items to return, in z-order (default ${CANVAS_READ_DEFAULT_LIMIT})`),
  }),
  output: z.object({
    project: z.string().describe("the project folder, absolute"),
    file: z.string().describe(`${CANVAS_FILE}'s absolute path`),
    revision: z.string().nullable().describe(`the version read: pass it to canvas_edit; null while the project has no ${CANVAS_FILE} yet`),
    total: z.int().nonnegative().describe("items on the canvas (or in the section and types asked for)"),
    truncated: z.boolean().describe("true when more items match than `limit` returned"),
    items: z.array(CanvasReadItem),
    brief: z.object({
      path: z.string().describe(`the project's ${BRIEF_FILE}, absolute`),
      exists: z.boolean(),
    }),
    warnings: z.array(z.string()).optional().describe(`what the parser dropped or repaired in a hand-edited ${CANVAS_FILE}`),
  }),
  environment: "main",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

export const canvasEdit = defineTool({
  name: "canvas_edit",
  title: "Change the planning Canvas",
  description: `Change the planning Canvas (${CANVAS_FILE}) of the project open in Blackout, in one undoable step: the Canvas page shows the change at once, tags the new cards Agent, and ⌘Z there takes it back. Use this, never your own file tools, for every change to ${CANVAS_FILE}. Actions run in order: add_note, update_note, add_section (around: ids makes existing items its content), add_link (Blackout fetches the page's title and preview image first), add_file (a file or folder that exists, linked where it is; in/out seconds make a moment of a video or audio), move (x and y, or near, or section; a section carries the items inside it), resize, set_color (notes and sections) and remove (takes a card off the canvas, the file stays; only items marked by: "agent" unless force, and never the user's items unless they asked). New items land where a person would put them: near an item, inside a section, at a point, or right of everything. Pass the revision canvas_read returned: update_note, move, resize, set_color and remove need it, and a call with any of them fails when the canvas changed since (the user is working on it too), so read it again and redo the call; additions are placed on the canvas as it is when the call lands. Returns the new revision, a summary ("added 3 notes"), each action's item id, and the items as they now are.`,
  input: z
    .object({
      project: ProjectFolder.describe("the project folder (absolute): the project open in Blackout, the folder this chat works in"),
      revision: CanvasRevision.nullable()
        .optional()
        .describe(`the revision canvas_read (or the last canvas_edit) returned; null when there was no ${CANVAS_FILE} yet`),
      actions: z.array(CanvasEditAction).min(1).max(CANVAS_EDIT_MAX_ACTIONS),
    })
    .superRefine((value, ctx) => {
      value.actions.forEach((action, index) => {
        const issue = (message: string, field?: string) => ctx.addIssue({ code: "custom", path: ["actions", index, ...(field ? [field] : [])], message });
        if (action.action === "update_note" && action.text === undefined && action.color === undefined) issue("give text, color or both");
        if (action.action === "move") {
          const modes = [action.x !== undefined || action.y !== undefined, action.near !== undefined, action.section !== undefined].filter(Boolean).length;
          if (modes !== 1) issue("give x and y, or near, or section");
          else if ((action.x === undefined) !== (action.y === undefined)) issue("give x and y together");
        }
        if (action.action === "add_section" && action.around && (action.near || action.at || action.w !== undefined || action.h !== undefined)) {
          issue("around sizes and places the section itself; leave out near, at, w and h", "around");
        }
        if (action.action === "add_file" && action.in !== undefined && action.out !== undefined && action.out <= action.in) {
          issue(`out (${action.out}) must be after in (${action.in})`, "out");
        }
      });
    }),
  output: z.object({
    project: z.string().describe("the project folder, absolute"),
    file: z.string().describe(`${CANVAS_FILE}'s absolute path`),
    revision: z.string().nullable().describe("the version now on disk: pass it to the next canvas_edit"),
    summary: z.string().describe("what changed, as the Canvas's undo menu names it, e.g. \"added 3 notes\""),
    results: z.array(z.object({ action: z.string(), id: z.string().describe("the item the action made or changed") })),
    items: z.array(CanvasReadItem).describe("the items the call added or changed, as they now are"),
    removed: z.array(z.string()).describe("ids taken off the canvas"),
    warnings: z.array(z.string()).optional().describe("what could not be done as asked, such as a link whose page gave no preview"),
  }),
  environment: "main",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
});
