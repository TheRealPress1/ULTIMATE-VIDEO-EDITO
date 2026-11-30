/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import {
  ARRIVAL_RENAME_HOLD_MS,
  byLastOpened,
  FOLLOW_UP_MS,
  foldText,
  isFollowUpPress,
  groupProjects,
  isSidebarShortcut,
  matchesQuery,
  projectLabel,
  readCollapsed,
  readSidebarOpen,
  shouldReclaimFocus,
  toggleCollapsed,
  type SidebarCollection,
  type SidebarProject,
} from "./projects-sidebar-data";

const project = (name: string, lastOpenedAt: string, collectionId?: string): SidebarProject => ({
  dir: `/tmp/projects/${name}`,
  id: `id-${name}`,
  name: name.toLowerCase().replace(/\s+/g, "-"),
  displayName: name,
  lastOpenedAt,
  ...(collectionId ? { collectionId } : {}),
});

const folder = (id: string, name: string, createdAt = "2026-01-01T00:00:00.000Z"): SidebarCollection => ({ id, name, createdAt });

const names = (projects: readonly SidebarProject[]) => projects.map((entry) => entry.displayName);

describe("projectLabel", () => {
  it("uses the display name, the folder name when it is blank", () => {
    expect(projectLabel({ displayName: "Nike ad", name: "nike" })).toBe("Nike ad");
    expect(projectLabel({ displayName: "  ", name: "nike" })).toBe("nike");
  });
});

describe("matchesQuery", () => {
  it("matches every word, in any order, ignoring case and accents", () => {
    expect(matchesQuery("Café Racer Teaser", "teaser cafe")).toBe(true);
    expect(matchesQuery("Café Racer Teaser", "CAFÉ")).toBe(true);
    expect(matchesQuery("Café Racer Teaser", "cafe bike")).toBe(false);
  });

  it("matches everything for an empty or blank query", () => {
    expect(matchesQuery("Anything", "")).toBe(true);
    expect(matchesQuery("Anything", "   ")).toBe(true);
  });

  it("folds runs of space", () => {
    expect(foldText("  Nike \t ad ")).toBe("nike ad");
  });
});

describe("byLastOpened", () => {
  it("puts the most recently opened first and unreadable dates last", () => {
    const list = [project("Old", "2026-01-01T00:00:00Z"), project("Broken", "not a date"), project("New", "2026-11-01T00:00:00Z")];
    expect(names([...list].sort(byLastOpened))).toEqual(["New", "Old", "Broken"]);
  });

  it("breaks ties by name, numbers in order", () => {
    const same = "2026-05-05T00:00:00Z";
    const list = [project("Cut 10", same), project("Cut 2", same), project("Broken b", "x"), project("Broken a", "y")];
    expect(names([...list].sort(byLastOpened))).toEqual(["Cut 2", "Cut 10", "Broken a", "Broken b"]);
  });
});

describe("groupProjects", () => {
  const collections = [folder("c-ads", "Ads"), folder("c-docs", "Documentaries"), folder("c-empty", "Archive")];
  const projects = [
    project("Nike ad", "2026-11-20T00:00:00Z", "c-ads"),
    project("Adidas spot", "2026-11-25T00:00:00Z", "c-ads"),
    project("River film", "2026-10-01T00:00:00Z", "c-docs"),
    project("Wedding", "2026-11-26T00:00:00Z"),
    project("Holiday reel", "2026-09-01T00:00:00Z"),
    project("Lost folder", "2026-11-27T00:00:00Z", "c-deleted"),
  ];

  it("lists folders by name, each with its projects most recent first, then the rest", () => {
    const groups = groupProjects(projects, collections);
    expect(groups.folders.map((entry) => entry.collection.name)).toEqual(["Ads", "Archive", "Documentaries"]);
    expect(names(groups.folders[0]!.projects)).toEqual(["Adidas spot", "Nike ad"]);
    expect(groups.folders[1]!.projects).toEqual([]);
    expect(names(groups.ungrouped)).toEqual(["Lost folder", "Wedding", "Holiday reel"]);
    expect(groups.filtering).toBe(false);
    expect(groups.shown).toBe(6);
  });

  it("puts a project whose folder is gone with the ungrouped ones", () => {
    const groups = groupProjects(projects, collections);
    expect(groups.ungrouped.some((entry) => entry.displayName === "Lost folder")).toBe(true);
    expect(groups.folders.flatMap((entry) => entry.projects).some((entry) => entry.displayName === "Lost folder")).toBe(false);
  });

  it("keeps collapsed folders listed, closed", () => {
    const groups = groupProjects(projects, collections, { collapsed: ["c-ads"] });
    expect(groups.folders.find((entry) => entry.collection.id === "c-ads")).toMatchObject({ expanded: false });
    expect(groups.folders.find((entry) => entry.collection.id === "c-docs")).toMatchObject({ expanded: true });
  });

  it("filters projects, drops folders with nothing to show and opens the rest", () => {
    const groups = groupProjects(projects, collections, { query: "nike", collapsed: ["c-ads"] });
    expect(groups.filtering).toBe(true);
    expect(groups.folders.map((entry) => [entry.collection.name, names(entry.projects), entry.expanded])).toEqual([["Ads", ["Nike ad"], true]]);
    expect(groups.ungrouped).toEqual([]);
    expect(groups.shown).toBe(1);
  });

  it("shows a whole folder when its name matches", () => {
    const groups = groupProjects(projects, collections, { query: "docu" });
    expect(groups.folders.map((entry) => [entry.collection.name, names(entry.projects)])).toEqual([["Documentaries", ["River film"]]]);
  });

  it("finds nothing for a query nothing matches", () => {
    const groups = groupProjects(projects, collections, { query: "zebra" });
    expect(groups).toMatchObject({ folders: [], ungrouped: [], shown: 0, filtering: true });
  });

  it("does not reorder the records it was given", () => {
    const before = names(projects);
    groupProjects(projects, collections);
    expect(names(projects)).toEqual(before);
  });
});

describe("collapsed folders", () => {
  it("toggles one id", () => {
    expect(toggleCollapsed([], "a")).toEqual(["a"]);
    expect(toggleCollapsed(["a", "b"], "a")).toEqual(["b"]);
  });

  it("reads only a list of strings back", () => {
    expect(readCollapsed(["a", 2, "b"])).toEqual(["a", "b"]);
    expect(readCollapsed("a")).toEqual([]);
    expect(readCollapsed(null)).toEqual([]);
  });
});

describe("readSidebarOpen", () => {
  it("is closed only when stored closed", () => {
    expect(readSidebarOpen(false)).toBe(false);
    for (const value of [true, null, undefined, "false", 0]) expect(readSidebarOpen(value)).toBe(true);
  });
});

describe("isFollowUpPress", () => {
  const first = { x: 50, y: 60, time: 1000 };

  it("is a second press soon after and close by", () => {
    expect(isFollowUpPress(first, { x: 52, y: 61, time: 1200 })).toBe(true);
    expect(isFollowUpPress(first, { ...first, time: 1000 + FOLLOW_UP_MS })).toBe(true);
  });

  it("is not a later press, one elsewhere, or one from before", () => {
    expect(isFollowUpPress(first, { ...first, time: 1001 + FOLLOW_UP_MS })).toBe(false);
    expect(isFollowUpPress(first, { x: 80, y: 60, time: 1100 })).toBe(false);
    expect(isFollowUpPress(first, { ...first, time: 900 })).toBe(false);
  });
});

describe("isSidebarShortcut", () => {
  const key = { metaKey: true, ctrlKey: false, altKey: true, shiftKey: false, repeat: false, code: "KeyS" };

  it("is ⌥⌘S and Ctrl+Alt+S, by key code", () => {
    expect(isSidebarShortcut(key)).toBe(true);
    expect(isSidebarShortcut({ ...key, metaKey: false, ctrlKey: true })).toBe(true);
  });

  it("is not ⌘S (save), ⇧⌥⌘S, a held key or another key", () => {
    expect(isSidebarShortcut({ ...key, altKey: false })).toBe(false);
    expect(isSidebarShortcut({ ...key, shiftKey: true })).toBe(false);
    expect(isSidebarShortcut({ ...key, repeat: true })).toBe(false);
    expect(isSidebarShortcut({ ...key, code: "KeyD" })).toBe(false);
    expect(isSidebarShortcut({ ...key, metaKey: false })).toBe(false);
  });
});

describe("shouldReclaimFocus", () => {
  it("takes focus back from the page coming up after a project was made", () => {
    expect(shouldReclaimFocus({ arrival: true, elapsedMs: 120, userLeft: false })).toBe(true);
  });

  it("lets go when the user left, after the hold, or for an ordinary rename", () => {
    expect(shouldReclaimFocus({ arrival: true, elapsedMs: 120, userLeft: true })).toBe(false);
    expect(shouldReclaimFocus({ arrival: true, elapsedMs: ARRIVAL_RENAME_HOLD_MS, userLeft: false })).toBe(false);
    expect(shouldReclaimFocus({ arrival: false, elapsedMs: 120, userLeft: false })).toBe(false);
  });
});
