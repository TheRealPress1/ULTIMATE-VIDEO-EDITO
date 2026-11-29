/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { accessSync, constants, lstatSync, mkdirSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { isOurBundle } from "./app-bundle";

import type { CliInstallResult, CliStatus, CliUninstallResult } from "./main-channels";

export type MacCliOptions = {
  target: string;
  directories: readonly string[];
  installDirectory: string;
  elevate?: (shell: string) => Promise<void>;
  /** A file's text, or null when it cannot be read: how an earlier bundle's Info.plist is read. */
  readText: (path: string) => string | null;
  /** Where apps are installed (/Applications, ~/Applications): only a copy there repoints the link at launch. */
  applicationFolders?: readonly string[];
};

const linkPaths = (options: MacCliOptions): string[] => [...new Set(options.directories.map((dir) => join(dir, "cutroom")))];
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
const permissionError = (error: unknown): boolean => ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");
const cancelled = (error: unknown): boolean => message(error).includes("-128");
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

function executable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Returns the original link text only when this build owns the target. */
function ownedLink(path: string, target: string): string | null {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  const destination = readlinkSync(path);
  return resolve(dirname(path), destination) === resolve(target) ? destination : null;
}

// Earlier builds were called Cutroom.app, then Blackout.app, and linked the command into their own bundle.
const EARLIER_TARGET = /^(.*\/(?:Cutroom|Blackout)\.app)\/Contents\/Resources\/cli\/bin\/dapi$/;
// A copy of this build under its own name, elsewhere: its link is ours only once that copy is gone.
const SAME_NAME_TARGET = /\/Eclipse\.app\/Contents\/Resources\/cli\/bin\/dapi$/;
const BUNDLE_OF_TARGET = /^(.+\.app)\/Contents\/Resources\/cli\/bin\/dapi$/;

/**
 * The original link text when an earlier build made the link: this build's to replace once that
 * build's app is gone, or while it is still there with this app's bundle id. A DMG install of the
 * renamed app replaces nothing, so that copy is an older one of this app, not another installation.
 */
function staleLink(path: string, options: MacCliOptions): string | null {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  const destination = readlinkSync(path);
  const resolved = resolve(dirname(path), destination);
  if (resolved === resolve(options.target)) return null;
  // Another Eclipse.app made it (a copy moved or deleted since): only a dangling one is ours to take.
  if (SAME_NAME_TARGET.test(resolved)) return executable(resolved) ? null : destination;
  const bundle = EARLIER_TARGET.exec(resolved)?.[1];
  // This build run under an earlier name owns its link (ownedLink).
  if (bundle === undefined) return null;
  return !executable(resolved) || isOurBundle(bundle, options.readText) ? destination : null;
}

export function macCliStatus(options: MacCliOptions): CliStatus {
  const available = executable(options.target);
  for (const path of linkPaths(options)) {
    try {
      if (!lstatSync(path, { throwIfNoEntry: false })) continue;
      // A link into an earlier build is not this build's command yet: Install repoints it.
      if (staleLink(path, options) !== null) return { installed: false, path, managed: true, available };
      return { installed: executable(path), path, managed: ownedLink(path, options.target) !== null, available };
    } catch {
      // An inaccessible location is not evidence of an install we can manage.
    }
  }
  return { installed: false, path: null, managed: false, available };
}

export async function installMacCli(options: MacCliOptions): Promise<CliInstallResult> {
  if (!executable(options.target)) {
    return { status: "error", error: "The Eclipse command-line tool is missing or not executable. Rebuild or reinstall Eclipse, then try again." };
  }
  const target = resolve(options.target);
  const path = join(options.installDirectory, "cutroom");
  // Each stale link with its text as judged, so the elevated shell removes only that exact link.
  const stale = new Map<string, string>();
  try {
    let installed = false;
    for (const candidate of new Set([...linkPaths(options), path])) {
      if (!lstatSync(candidate, { throwIfNoEntry: false })) continue;
      const destination = staleLink(candidate, options);
      if (destination !== null) {
        stale.set(candidate, destination);
        continue;
      }
      if (ownedLink(candidate, target) === null) {
        return { status: "error", error: `${candidate} already exists and belongs to another installation. It was left alone.` };
      }
      installed = true;
    }
    for (const candidate of stale.keys()) {
      unlinkSync(candidate);
      symlinkSync(target, candidate);
      installed = true;
    }
    if (installed) return { status: "installed" };
    mkdirSync(options.installDirectory, { recursive: true });
    symlinkSync(target, path);
    return { status: "installed" };
  } catch (error) {
    if (!permissionError(error) || !options.elevate) return { status: "error", error: message(error) };
  }
  const judged = stale.get(path);
  try {
    // Never replace an entry that appeared while the administrator prompt was open. The one exception is the
    // link into an earlier Cutroom.app or Blackout.app judged stale above, and only while it reads exactly as it did.
    await options.elevate!(
      `[ -f ${quote(target)} ] && [ -x ${quote(target)} ] && ` +
      `mkdir -p ${quote(options.installDirectory)} && ` +
      (judged === undefined ? "" : `{ if [ -L ${quote(path)} ] && [ "$(readlink ${quote(path)})" = ${quote(judged)} ]; then rm ${quote(path)}; fi; } && `) +
      `[ ! -e ${quote(path)} ] && [ ! -L ${quote(path)} ] && ln -s ${quote(target)} ${quote(path)}`,
    );
    if (ownedLink(path, target) === null || !executable(path)) throw new Error("The Eclipse CLI link could not be verified.");
    return { status: "installed" };
  } catch (error) {
    return cancelled(error) ? { status: "cancelled" } : { status: "error", error: message(error) };
  }
}

/**
 * At launch, never with a prompt: points a `cutroom` link an earlier build made (staleLink) at this
 * build. Null when there is none. A fresh install, a foreign command and a link only an administrator
 * may change are left to Settings.
 */
export async function healMacCli(options: MacCliOptions): Promise<CliInstallResult | null> {
  // Only the installed copy takes the link: one run from its disk image, translocated, from a build
  // folder or the Desktop is not where the command should lead, and would leave it dangling later.
  if (!installedInApplications(options)) return null;
  const stale = linkPaths(options).some((path) => {
    try {
      return staleLink(path, options) !== null;
    } catch {
      return false;
    }
  });
  return stale ? installMacCli({ ...options, elevate: undefined }) : null;
}

// The default macOS volume ignores case, so compare real paths folded.
function installedInApplications(options: MacCliOptions): boolean {
  const bundle = BUNDLE_OF_TARGET.exec(resolve(options.target))?.[1];
  const real = (path: string): string | null => {
    try {
      return realpathSync.native(path).toLowerCase();
    } catch {
      return null;
    }
  };
  const parent = bundle === undefined ? null : real(dirname(bundle));
  return parent !== null && (options.applicationFolders ?? []).some((folder) => real(folder) === parent);
}

export async function uninstallMacCli(options: MacCliOptions): Promise<CliUninstallResult> {
  let removed = false;
  try {
    for (const path of linkPaths(options)) {
      const destination = ownedLink(path, options.target) ?? staleLink(path, options);
      if (destination === null) continue;
      try {
        unlinkSync(path);
      } catch (error) {
        if (!permissionError(error) || !options.elevate) throw error;
        // Compare the exact link again after the prompt, including relative targets.
        await options.elevate(
          `if [ -L ${quote(path)} ] && [ "$(readlink ${quote(path)})" = ${quote(destination)} ]; then ` +
          `rm ${quote(path)}; elif [ -e ${quote(path)} ] || [ -L ${quote(path)} ]; then exit 1; fi`,
        );
        if (ownedLink(path, options.target) !== null || staleLink(path, options) !== null) throw new Error("The Eclipse CLI link could not be removed.");
      }
      removed = true;
    }
    return { status: removed ? "removed" : "absent" };
  } catch (error) {
    return cancelled(error) ? { status: "cancelled" } : { status: "error", error: message(error) };
  }
}
