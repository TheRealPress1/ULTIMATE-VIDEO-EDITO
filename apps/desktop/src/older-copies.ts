/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The APP_OLDER_COPIES and APP_TRASH_OLDER_COPY channels (main-channels.ts).
// Updates are manual DMG installs and the bundle was renamed (Cutroom.app,
// then Blackout.app, now Eclipse.app), so dragging a new build into
// Applications replaces nothing: the older copy stays, and the Dock or Finder
// may still open it. It shares this build's bundle id and profile, so
// whichever starts first holds the single-instance lock. This finds those
// copies so the page can say so, and moves one to the Trash when the user
// asks: never a path a fresh listing does not return.

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { BUNDLE_ID, plistString, readTextFile } from "./app-bundle";
import { MAIN_CHANNELS } from "./main-channels";

import type { MainRequestChannel, MainRequestMap } from "./main-channels";

/** An earlier build's bundle in an Applications folder. */
export type OlderCopy = { path: string; name: string; version: string | null };

/** The names earlier builds were installed under. */
const OLDER_NAMES = ["Blackout.app", "Cutroom.app"];

export type OlderCopiesDeps = {
  /** The folders apps are installed in: /Applications and ~/Applications. */
  directories: readonly string[];
  /** The bundle this process runs from; null for a development build, which replaces nothing. */
  running: string | null;
  /** A file's text, or null when it cannot be read. */
  readText: (path: string) => string | null;
  /** Where a path really leads, or null when it leads nowhere. */
  realpath: (path: string) => string | null;
};

/** The `.app` an executable inside `Contents/MacOS` belongs to, or null. */
export function runningBundle(execPath: string): string | null {
  return /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1] ?? null;
}

// The default macOS volume ignores case, so two spellings may be one bundle; folding errs towards listing less.
const fold = (path: string): string => path.toLowerCase();

export function olderCopies(deps: OlderCopiesDeps): OlderCopy[] {
  const running = deps.running === null ? null : deps.realpath(deps.running);
  if (running === null) return [];
  const directories = deps.directories.map((directory) => deps.realpath(directory)).filter((directory) => directory !== null);
  // Only an installed build asks: one run from its disk image, or translocated, has not been dragged in yet.
  if (!directories.some((directory) => fold(directory) === fold(dirname(running)))) return [];
  const seen = new Set([fold(running)]);
  const copies: OlderCopy[] = [];
  for (const directory of deps.directories) {
    for (const name of OLDER_NAMES) {
      const path = join(directory, name);
      const real = deps.realpath(path);
      if (real === null || seen.has(fold(real))) continue;
      const plist = deps.readText(join(path, "Contents", "Info.plist"));
      if (plist === null || plistString(plist, "CFBundleIdentifier") !== BUNDLE_ID) continue;
      seen.add(fold(real));
      copies.push({ path, name, version: plistString(plist, "CFBundleShortVersionString") });
    }
  }
  return copies;
}

/** Moves an older copy to the Trash, only when a fresh listing still names exactly that path. */
export async function trashOlderCopy(path: unknown, deps: OlderCopiesDeps & { trash: (path: string) => Promise<void> }): Promise<void> {
  if (typeof path !== "string" || !olderCopies(deps).some((copy) => copy.path === path)) {
    throw new Error("That is not an older copy of Eclipse in Applications, so it was left alone.");
  }
  await deps.trash(path);
}

/**
 * The listing for the notice, given once per launch and empty after: a hidden window is closed when
 * idle, and the next one would otherwise show the notice again for a copy the user chose to keep.
 */
export function oncePerLaunch(list: () => OlderCopy[]): () => OlderCopy[] {
  let asked = false;
  return () => {
    if (asked) return [];
    asked = true;
    return list();
  };
}

export type OlderCopiesBridge = {
  handle<C extends MainRequestChannel>(channel: C, handler: (data: MainRequestMap[C]["request"]) => MainRequestMap[C]["response"] | Promise<MainRequestMap[C]["response"]>): void;
};

function realpath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

export function registerOlderCopiesIpc(bridge: OlderCopiesBridge, deps: { packaged: boolean; shell: { trashItem: (path: string) => Promise<void> } }): void {
  const listing: OlderCopiesDeps = {
    directories: ["/Applications", join(homedir(), "Applications")],
    running: deps.packaged && process.platform === "darwin" ? runningBundle(process.execPath) : null,
    readText: readTextFile,
    realpath,
  };
  bridge.handle(MAIN_CHANNELS.APP_OLDER_COPIES, oncePerLaunch(() => olderCopies(listing)));
  bridge.handle(MAIN_CHANNELS.APP_TRASH_OLDER_COPY, (request) => trashOlderCopy(request?.path, { ...listing, trash: (path) => deps.shell.trashItem(path) }));
}
