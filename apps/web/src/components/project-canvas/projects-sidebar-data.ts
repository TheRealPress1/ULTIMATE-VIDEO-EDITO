/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the projects sidebar lists, worked out from the app's records alone
// (no folder is read, so opening the app raises no permission prompt):
// folders (the dashboard's collections) with the projects filed in them,
// then the projects filed nowhere, each most recently opened first, and the
// filter field narrowing all of it. The component is in projects-sidebar.tsx.

/** The fields of a project record the sidebar reads (lib/db.ts ProjectRecord). */
export type SidebarProject = {
  dir: string;
  id: string;
  name: string;
  displayName: string;
  lastOpenedAt: string;
  collectionId?: string;
};

/** The fields of a collection record the sidebar reads (lib/db.ts CollectionRecord). */
export type SidebarCollection = { id: string; name: string; createdAt: string };

export type SidebarFolder<P extends SidebarProject, C extends SidebarCollection> = {
  collection: C;
  /** What the folder shows: every project in it, or the ones the filter matches. */
  projects: P[];
  /** Whether its projects are on screen: always while filtering. */
  expanded: boolean;
};

export type SidebarGroups<P extends SidebarProject, C extends SidebarCollection> = {
  folders: SidebarFolder<P, C>[];
  /** Projects filed in no folder (or in one that is gone). */
  ungrouped: P[];
  /** Whether a filter is narrowing the list. */
  filtering: boolean;
  /** Projects on screen across folders and the rest, for "No projects match". */
  shown: number;
};

/** The width the sidebar takes when open, as the old navigation sidebar did. */
export const PROJECTS_SIDEBAR_WIDTH = 240;

/** What a project is called in the list. */
export const projectLabel = (project: Pick<SidebarProject, "displayName" | "name">): string =>
  project.displayName.trim() || project.name;

/** Lower case, accents dropped, runs of space as one: what a query and a name are compared as. */
export function foldText(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Whether `text` holds every word of `query` (in any order). An empty query matches everything. */
export function matchesQuery(text: string, query: string): boolean {
  const words = foldText(query).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  const folded = foldText(text);
  return words.every((word) => folded.includes(word));
}

const openedAt = (project: SidebarProject): number => {
  const time = Date.parse(project.lastOpenedAt);
  return Number.isFinite(time) ? time : -Infinity;
};

/** Most recently opened first; a record without a readable date last; ties by name. */
export function byLastOpened(a: SidebarProject, b: SidebarProject): number {
  const difference = openedAt(b) - openedAt(a);
  if (difference !== 0 && !Number.isNaN(difference)) return difference;
  return projectLabel(a).localeCompare(projectLabel(b), undefined, { numeric: true, sensitivity: "base" });
}

const byName = (a: SidebarCollection, b: SidebarCollection): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || a.createdAt.localeCompare(b.createdAt);

/**
 * The sidebar's list. Folders in name order, as Finder lists them; projects
 * by when they were last opened. While filtering, a folder whose name
 * matches shows all its projects, any other folder only the projects that
 * match, and folders with nothing to show are left out; every folder shown
 * is open, so a match is never hidden in a collapsed one.
 */
export function groupProjects<P extends SidebarProject, C extends SidebarCollection>(
  projects: readonly P[],
  collections: readonly C[],
  options: { query?: string; collapsed?: readonly string[] } = {},
): SidebarGroups<P, C> {
  const query = options.query ?? "";
  const filtering = foldText(query) !== "";
  const collapsed = new Set(options.collapsed ?? []);
  const known = new Set(collections.map((collection) => collection.id));
  const sorted = [...projects].sort(byLastOpened);
  const matches = (project: P) => matchesQuery(projectLabel(project), query);

  const folders: SidebarFolder<P, C>[] = [];
  for (const collection of [...collections].sort(byName)) {
    const inside = sorted.filter((project) => project.collectionId === collection.id);
    const shown = filtering && !matchesQuery(collection.name, query) ? inside.filter(matches) : inside;
    if (filtering && shown.length === 0) continue;
    folders.push({ collection, projects: shown, expanded: filtering || !collapsed.has(collection.id) });
  }
  const ungrouped = sorted.filter((project) => !(project.collectionId && known.has(project.collectionId)) && matches(project));
  const shown = folders.reduce((count, folder) => count + folder.projects.length, ungrouped.length);
  return { folders, ungrouped, filtering, shown };
}

/** `ids` with `id` collapsed if it was open, opened if it was collapsed. */
export function toggleCollapsed(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id];
}

/** A stored list of collapsed folders, or none for anything that is not one. */
export function readCollapsed(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** A stored open state: anything but `false` is open, so a damaged value never hides the sidebar. */
export const readSidebarOpen = (value: unknown): boolean => value !== false;

/** How long after a press, and how near it, another still makes it a double click (macOS's default interval). */
export const FOLLOW_UP_MS = 500;
export const FOLLOW_UP_PX = 6;

/**
 * Whether `next` is the rest of a double click begun with `first`: soon
 * after it and close to it. The sidebar's button goes away when pressed, so
 * the second press would otherwise land on whatever slid under the pointer.
 */
export function isFollowUpPress(first: { x: number; y: number; time: number }, next: { x: number; y: number; time: number }): boolean {
  const elapsed = next.time - first.time;
  return elapsed >= 0 && elapsed <= FOLLOW_UP_MS && Math.hypot(next.x - first.x, next.y - first.y) <= FOLLOW_UP_PX;
}

/**
 * ⌥⌘S (Ctrl+Alt+S elsewhere), the Show/Hide Sidebar shortcut of macOS apps.
 * Matched by key code, since ⌥ changes the character the key types.
 */
export function isSidebarShortcut(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "code">,
): boolean {
  return (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && !event.repeat && event.code === "KeyS";
}

/**
 * How long a rename begun on arrival (a project just made from the sidebar)
 * holds on to the focus. The page it lands on comes up meanwhile, and the
 * chat's composer focuses itself as it does.
 */
export const ARRIVAL_RENAME_HOLD_MS = 4000;

/**
 * Whether a rename field that just lost focus should take it back: only a
 * rename begun on arrival, only within the hold, and only when the user did
 * nothing to leave it (a press elsewhere, Tab). Anything else is the page
 * moving focus on its own.
 */
export function shouldReclaimFocus(state: { arrival: boolean; elapsedMs: number; userLeft: boolean }): boolean {
  return state.arrival && !state.userLeft && state.elapsedMs >= 0 && state.elapsedMs < ARRIVAL_RENAME_HOLD_MS;
}
