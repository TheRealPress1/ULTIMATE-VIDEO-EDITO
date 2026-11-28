/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// canvas_read and canvas_edit in main, so they answer on the Canvas page,
// where no editor is mounted, and with no window at all. canvas.json is read
// and written through the same compare-and-swap store as the page's own
// saves (canvas-file.ts), but an agent's writes are not claimed: the watcher
// reports them and the page folds them in as one "Agent: …" undo step.
//
// canvas_edit only touches the project the app has open, by the real path
// main pinned when it opened it: the MCP server is shared by every chat and
// cannot tell which one is calling, so a turn in one project must not land
// in another the user switched to. Everything it needs from outside (a
// file's kind and whether it is there, a link's preview) is gathered before
// the file is read, and the actions run as data (./canvas-edit.ts), so a
// write that lost a race replays on the newer canvas without fetching again.
//
// Files are linked where they are, never read: a stat says whether one is
// there. canvas_read stats only where that cannot raise a macOS permission
// prompt (outside Desktop, Documents, Downloads, iCloud Drive and other
// drives, or in the one the open project lives in); elsewhere it says what
// it last learned, or null.

import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { POLICY_MESSAGES, decideRead } from "@diffusionstudio/agent-chat/host/policy";
import {
  BRIEF_FILE,
  CANVAS_ACTIONS_NEEDING_REVISION,
  CANVAS_FILE,
  DapiError,
  describeCanvasPatch,
  diffCanvas,
  itemsInSection,
  kindOfPath,
  parseCanvas,
  resolveItemPath,
  sectionOf,
  serializeCanvas,
} from "@diffusionstudio/dapi";
import { isCloudOnly } from "../../media-browser";
import { PROJECT_MOVED, stillPinned } from "../output-policy";
import { applyCanvasActions } from "./canvas-edit";

import type { CanvasEditAction, CanvasFile, CanvasItem, CanvasReadItem } from "@diffusionstudio/dapi";
import type { CanvasFiles } from "../../canvas-file";
import type { CanvasServices } from "../../canvas-ipc";
import type { CanvasFileRead, CanvasLinkPreview } from "../../canvas-types";
import type { MainContext, MainHandler } from "../handler";
import type { CanvasPathFacts } from "./canvas-edit";

/** What a stat says about a path; nothing here reads the file. */
export type CanvasPathInfo = { isFile(): boolean; isDirectory(): boolean; size: number; blocks: number };

/** What a web page says about itself, for a link card (canvas-link-preview.ts); empty when it says nothing. */
export type CanvasLinkPreviewer = (url: string, signal: AbortSignal) => Promise<CanvasLinkPreview>;

/** What the canvas tools work with, given by main.ts; tests pass temp folders and fakes. */
export type CanvasToolDeps = {
  files: Pick<CanvasFiles, "read" | "write">;
  /** Fetches a link's preview before canvas_edit writes its card; without it links get none. */
  linkPreview?: CanvasLinkPreviewer;
  stat?: (path: string) => Promise<CanvasPathInfo>;
  /** The app's own data (userData): never put on a canvas, like the credential stores decideRead refuses. */
  privateDirs?: readonly string[];
  /** The Canvas page's own read policy (canvas-thumbnails.ts), which a file card must pass too. */
  mayRead?: (path: string) => Promise<boolean>;
  /** The home folder (default: the user's), where the permission-prompting folders are. */
  home?: string;
  /** Randomness for new item ids (default Math.random). */
  random?: () => number;
};

/** The tools' share of what main runs the Canvas page on: its file queue, link-preview cache and read policy. */
export function canvasToolDeps(services: Pick<CanvasServices, "files" | "linkPreviews" | "mayRead">): CanvasToolDeps {
  return { files: services.files, linkPreview: (url, signal) => services.linkPreviews.preview(url, signal), mayRead: services.mayRead };
}

/** How long a link's page has to answer before its card is written without a preview. */
export const CANVAS_PREVIEW_TIMEOUT_MS = 8000;

/** How many files canvas_read stats at once. */
const STAT_CONCURRENCY = 16;

type FileStatus = { exists: boolean; cloud: boolean; directory: boolean };

// What this session learned about paths it could check (an agent's
// add_file, an earlier read), for canvas_read to say about the same paths
// when it may not check them itself. Oldest dropped first.
const known = new Map<string, FileStatus>();
const KNOWN_MAX = 4000;
function remember(path: string, status: FileStatus): void {
  known.delete(path);
  known.set(path, status);
  if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!);
}

/** Forgets what this session learned about paths (for tests). */
export function forgetCanvasFileStatus(): void {
  known.clear();
}

const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException | null)?.code ?? "");

function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
}

/**
 * The folder macOS asks the user about before an app first reads in it,
 * when `path` is in one: Desktop, Documents, Downloads, iCloud Drive, or a
 * drive other than the startup disk. Null elsewhere.
 */
export function permissionPlace(path: string, home: string): string | null {
  for (const name of ["Desktop", "Documents", "Downloads", join("Library", "Mobile Documents")]) {
    const root = join(home, name);
    if (within(root, path)) return root;
  }
  return /^\/Volumes\/[^/]+/.exec(path)?.[0] ?? null;
}

function deps(ctx: MainContext): CanvasToolDeps {
  if (!ctx.canvas) throw new DapiError("unsupported", "The planning Canvas is unavailable in this app session.");
  return ctx.canvas;
}

/** A stat of `path`; null when it cannot be told (no access). */
async function statPath(tools: CanvasToolDeps, path: string): Promise<FileStatus | null> {
  try {
    const info = await (tools.stat ?? stat)(path);
    const status = { exists: true, cloud: isCloudOnly(info), directory: info.isDirectory() };
    remember(path, status);
    return status;
  } catch (error) {
    if (!missing(error)) return null;
    const status = { exists: false, cloud: false, directory: false };
    remember(path, status);
    return status;
  }
}

/** Whether `path` is there, checked only where a stat cannot raise a permission prompt; else what was learned before, or null. */
async function statusFor(tools: CanvasToolDeps, path: string, project: string): Promise<FileStatus | null> {
  const place = permissionPlace(path, tools.home ?? homedir());
  // The project's own folder is open already, so its place has let the app in.
  if (place && !within(project, path) && !within(place, project)) return known.get(path) ?? null;
  return statPath(tools, path);
}

/** The path a file card or a link's local copy points at, absolute. */
function pointedPath(item: CanvasItem, project: string): string | undefined {
  const stored = item.type === "file" ? item.path : item.type === "link" ? item.file : undefined;
  return stored === undefined ? undefined : resolveItemPath(stored, project);
}

async function readItem(tools: CanvasToolDeps, canvas: CanvasFile, item: CanvasItem, project: string): Promise<CanvasReadItem> {
  const section = sectionOf(canvas, item.id)?.id ?? null;
  const resolvedPath = pointedPath(item, project);
  if (resolvedPath === undefined) return { ...item, section } as CanvasReadItem;
  const status = await statusFor(tools, resolvedPath, project);
  return { ...item, section, resolvedPath, exists: status?.exists ?? null, ...(status?.cloud ? { cloud: true } : {}) } as CanvasReadItem;
}

async function mapLimit<T, R>(values: readonly T[], limit: number, run: (value: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(values.length);
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const index = next++;
      out[index] = await run(values[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return out;
}

async function readCanvasFile(tools: CanvasToolDeps, project: string): Promise<CanvasFileRead> {
  try {
    return await tools.files.read(project);
  } catch (error) {
    throw new DapiError("not-found", error instanceof Error ? error.message : String(error));
  }
}

function parsed(read: CanvasFileRead): { canvas: CanvasFile; warnings: string[] } {
  const result = parseCanvas(read.text ?? "");
  if (result.ok) return result;
  // Writing over it would lose what the user can still repair; the page shows the same error.
  throw new DapiError(
    "invalid-input",
    `${result.error} Blackout will not overwrite it: the Canvas page offers Reload file and Keep my canvas, or fix the file by hand.`,
  );
}

/** The project canvas_read reads: the one asked for, or the one the app has open. */
function readableProject(given: string | undefined, ctx: MainContext): string {
  if (given === undefined) {
    const open = ctx.project?.() ?? null;
    if (!open) {
      throw new DapiError("no-project", "No project is open in Blackout, so there is no Canvas to read. Pass `project` (a project folder), or ask the user to open one.");
    }
    return resolve(open);
  }
  if (!isAbsolute(given)) throw new DapiError("invalid-input", `project: "${given}" is not an absolute folder path.`);
  return resolve(given);
}

/** The project canvas_edit may change: only the one the app has open, by the real path it was pinned at. */
async function editableProject(given: string, ctx: MainContext): Promise<{ project: string; real: string }> {
  if (!isAbsolute(given)) throw new DapiError("invalid-input", `project: "${given}" is not an absolute folder path; pass the folder this chat works in.`);
  const open = ctx.project?.() ?? null;
  const pinned = ctx.projectRoot?.() ?? null;
  if (!open) {
    throw new DapiError("no-project", "No project is open in Blackout, and canvas_edit changes only the open project's Canvas. Ask the user to open the project first.");
  }
  if (!pinned || !(await stillPinned(open, pinned))) throw new DapiError("no-project", PROJECT_MOVED);
  const real = await realpath(resolve(given)).catch(() => null);
  if (real !== pinned) {
    throw new DapiError("invalid-input", `canvas_edit changes only the project open in Blackout, ${open}; ${given} is another folder. Pass the folder this chat works in, or ask the user to open that project.`);
  }
  return { project: resolve(open), real: pinned };
}

/**
 * What a path an action names is: refused where an agent may not read
 * (credential stores, the app's own data), not-found when nothing is there.
 * A path through the project's real location is spelled the app's way, so
 * the card is stored project-relative.
 */
async function lookUp(tools: CanvasToolDeps, given: string, project: string, real: string): Promise<CanvasPathFacts> {
  if (given.includes("\0") || /^[a-z][a-z\d+.-]+:/i.test(given)) {
    throw new DapiError("invalid-input", `"${given}" is not a file path; add a web address with add_link.`);
  }
  let path = isAbsolute(given) ? resolve(given) : resolve(project, given);
  if (!within(project, path) && within(real, path)) path = join(project, relative(real, path));
  const decision = await decideRead({ cwd: project, path, home: tools.home, privateDirs: tools.privateDirs ?? [] });
  if (!decision.allow) throw new DapiError("invalid-input", `${path}: ${decision.message}`);
  if (tools.mayRead && !(await tools.mayRead(path))) throw new DapiError("invalid-input", `${path}: ${POLICY_MESSAGES.sensitive}`);
  const status = await statPath(tools, path);
  if (!status) throw new DapiError("not-found", `${path} cannot be read; macOS may not have let Blackout into that folder yet. Ask the user to add it by dropping it on the Canvas.`);
  if (!status.exists) throw new DapiError("not-found", `No file or folder at ${path}. Add only what exists, by its full path.`);
  return status.directory ? { path: `${path}/`, kind: "folder" } : { path, kind: kindOfPath(path) };
}

/** Each link's preview, fetched once per address with a deadline; a page that does not answer gives none. */
async function previews(tools: CanvasToolDeps, urls: readonly string[], signal: AbortSignal): Promise<Map<string, CanvasLinkPreview>> {
  const fetchPreview = tools.linkPreview;
  if (!fetchPreview || !urls.length) return new Map();
  const entries = await Promise.all([...new Set(urls)].map(async (url): Promise<[string, CanvasLinkPreview]> => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(CANVAS_PREVIEW_TIMEOUT_MS)]);
    const late = new Promise<CanvasLinkPreview>((done) => deadline.addEventListener("abort", () => done({}), { once: true }));
    try {
      return [url, await Promise.race([fetchPreview(url, deadline), late])];
    } catch {
      return [url, {}];
    }
  }));
  return new Map(entries);
}

export const canvasRead: MainHandler<"canvas_read"> = async (args, ctx) => {
  const tools = deps(ctx);
  const project = readableProject(args.project, ctx);
  const read = await readCanvasFile(tools, project);
  const { canvas, warnings } = parsed(read);

  let matching = canvas.items;
  if (args.section !== undefined) {
    const section = canvas.items.find((item) => item.id === args.section);
    if (!section) throw new DapiError("not-found", `No item "${args.section}" is on the canvas.`);
    if (section.type !== "section") throw new DapiError("wrong-kind", `"${args.section}" is a ${section.type}, not a section.`);
    const inside = new Set(itemsInSection(canvas, section.id).map((item) => item.id));
    matching = matching.filter((item) => item.id === section.id || inside.has(item.id));
  }
  if (args.types) matching = matching.filter((item) => args.types!.includes(item.type));
  const returned = matching.slice(0, args.limit);
  const items = await mapLimit(returned, STAT_CONCURRENCY, (item) => readItem(tools, canvas, item, project));
  const brief = join(project, BRIEF_FILE);

  return {
    project,
    file: join(project, CANVAS_FILE),
    revision: read.digest,
    total: matching.length,
    truncated: returned.length < matching.length,
    items,
    brief: { path: brief, exists: await (tools.stat ?? stat)(brief).then((info) => info.isFile(), () => false) },
    ...(warnings.length ? { warnings: warnings.slice(0, 20) } : {}),
  };
};

const STALE =
  "The Canvas changed since that revision (the user or another agent edited it), and these actions change items already on it. Call canvas_read and redo them on what it returns.";

const needsRevision = (action: CanvasEditAction) => (CANVAS_ACTIONS_NEEDING_REVISION as readonly string[]).includes(action.action);

export const canvasEdit: MainHandler<"canvas_edit"> = async (args, ctx) => {
  const tools = deps(ctx);
  const { project, real } = await editableProject(args.project, ctx);
  // Adds land on the canvas as it is now, wherever the user moved things since; changes to items
  // already there were decided on a version, and must not undo what the user did after it.
  const guarded = args.actions.some(needsRevision);
  if (guarded && args.revision === undefined) {
    throw new DapiError("invalid-input", "revision: update_note, move, resize, set_color and remove need the revision canvas_read returned, so they never undo a change you have not seen.");
  }

  const files = new Map<string, CanvasPathFacts>();
  for (const action of args.actions) {
    const path = action.action === "add_file" ? action.path : action.action === "add_link" ? action.file : undefined;
    if (path !== undefined && !files.has(path)) files.set(path, await lookUp(tools, path, project, real));
  }
  const fetched = await previews(tools, args.actions.flatMap((action) => (action.action === "add_link" ? [action.url] : [])), ctx.signal);

  for (let attempt = 1; ; attempt++) {
    if (ctx.signal.aborted) throw new DapiError("canceled", "The call was canceled.");
    const read = await readCanvasFile(tools, project);
    if (guarded && read.digest !== args.revision) throw new DapiError("invalid-input", STALE);
    const before = parsed(read).canvas;
    const outcome = applyCanvasActions(before, args.actions, { files, previews: fetched, random: tools.random ?? Math.random });
    let text: string;
    try {
      text = serializeCanvas(outcome.canvas, { projectDir: project });
    } catch (error) {
      throw new DapiError("invalid-input", error instanceof Error ? error.message : String(error));
    }
    const written = await tools.files.write(project, text, read.digest, { claim: false });
    if (written.status === "conflict") {
      // The page saved between the read and the write. Adds replay on its version; anything else is stale now.
      if (attempt < 3) continue;
      throw new DapiError("busy", "The Canvas kept changing while canvas_edit wrote it. Call canvas_read and try again.");
    }
    const after = outcome.canvas;
    const byId = new Map(after.items.map((item) => [item.id, item]));
    const changed = outcome.touched.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    return {
      project,
      file: join(project, CANVAS_FILE),
      revision: written.digest,
      summary: describeCanvasPatch(diffCanvas(before, after), after),
      results: outcome.results,
      items: await mapLimit(changed, STAT_CONCURRENCY, (item) => readItem(tools, after, item, project)),
      removed: outcome.removed,
      ...(outcome.warnings.length ? { warnings: outcome.warnings } : {}),
    };
  }
};
