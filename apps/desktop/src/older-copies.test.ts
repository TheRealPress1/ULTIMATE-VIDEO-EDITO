/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readTextFile } from "./app-bundle";
import { olderCopies, oncePerLaunch, runningBundle, trashOlderCopy } from "./older-copies";
import type { OlderCopiesDeps } from "./older-copies";

let root: string;
let applications: string;
let home: string;
let deps: OlderCopiesDeps;

const realpath = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

// A bundle with just an Info.plist; null: none at all.
function bundle(path: string, id: string | null, version = "0.228.0"): string {
  mkdirSync(join(path, "Contents"), { recursive: true });
  if (id !== null) {
    writeFileSync(join(path, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>${id}</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict>\n</plist>\n`);
  }
  return path;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cutroom-older-copies-"));
  applications = join(root, "Applications");
  home = join(root, "home", "Applications");
  mkdirSync(home, { recursive: true });
  bundle(join(applications, "Eclipse.app"), "app.cutroom.editor", "0.229.0");
  deps = { directories: [applications, home], running: join(applications, "Eclipse.app"), readText: readTextFile, realpath };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("older copies of the app", () => {
  it("lists Blackout.app and Cutroom.app in both Applications folders when they carry this app's id", () => {
    bundle(join(applications, "Blackout.app"), "app.cutroom.editor");
    bundle(join(home, "Cutroom.app"), "app.cutroom.editor", "0.200.0");
    expect(olderCopies(deps)).toEqual([
      { path: join(applications, "Blackout.app"), name: "Blackout.app", version: "0.228.0" },
      { path: join(home, "Cutroom.app"), name: "Cutroom.app", version: "0.200.0" },
    ]);
  });

  it.each([["another bundle id", "org.example.blackout"], ["no Info.plist", null]])("leaves out a bundle with %s", (_kind, id) => {
    bundle(join(applications, "Blackout.app"), id);
    expect(olderCopies(deps)).toEqual([]);
  });

  it("leaves out the bundle that is running, even under an older name or through a link", () => {
    const running = bundle(join(applications, "Blackout.app"), "app.cutroom.editor");
    symlinkSync(running, join(home, "Cutroom.app"));
    expect(olderCopies({ ...deps, running })).toEqual([]);
  });

  it.each([
    ["a development build", null],
    ["a copy run from its disk image", "/Volumes/Eclipse/Eclipse.app"],
  ])("lists nothing for %s", (_kind, running) => {
    bundle(join(applications, "Blackout.app"), "app.cutroom.editor");
    const image = running && bundle(join(root, running), "app.cutroom.editor");
    expect(olderCopies({ ...deps, running: image })).toEqual([]);
  });

  it("lists one bundle once when both folders lead to it", () => {
    bundle(join(applications, "Blackout.app"), "app.cutroom.editor");
    symlinkSync(join(applications, "Blackout.app"), join(home, "Blackout.app"));
    expect(olderCopies(deps).map((copy) => copy.path)).toEqual([join(applications, "Blackout.app")]);
  });

  it("trashes a path only while a fresh listing still names it", async () => {
    const older = bundle(join(applications, "Blackout.app"), "app.cutroom.editor");
    const trash = vi.fn(async () => {});
    await trashOlderCopy(older, { ...deps, trash });
    expect(trash).toHaveBeenCalledWith(older);
    trash.mockClear();
    for (const path of [deps.running, join(applications, "Other.app"), join(older, "Contents"), `${older}/`, 42, undefined]) {
      await expect(trashOlderCopy(path, { ...deps, trash })).rejects.toThrow("left alone");
    }
    rmSync(join(older, "Contents", "Info.plist"));
    await expect(trashOlderCopy(older, { ...deps, trash })).rejects.toThrow("left alone");
    expect(trash).not.toHaveBeenCalled();
  });

  it("gives the notice its listing once per launch, however many windows ask", () => {
    const copy = { path: "/Applications/Blackout.app", name: "Blackout.app", version: "0.228.0" };
    const list = vi.fn(() => [copy]);
    const ask = oncePerLaunch(list);
    expect(ask()).toEqual([copy]);
    expect(ask()).toEqual([]);
    expect(list).toHaveBeenCalledOnce();
  });

  it("finds the bundle a macOS executable runs from", () => {
    expect(runningBundle("/Applications/Eclipse.app/Contents/MacOS/Eclipse")).toBe("/Applications/Eclipse.app");
    expect(runningBundle("/usr/local/bin/node")).toBeNull();
    expect(runningBundle("/Applications/Eclipse.app/Contents/Frameworks/Helper")).toBeNull();
  });
});
