/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { isOurBundle, plistString } from "./app-bundle";

const plist = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`;

describe("Info.plist strings", () => {
  it("reads a string value as Electron writes it", () => {
    const text = plist("\t<key>CFBundleIdentifier</key>\n\t<string>app.cutroom.editor</string>\n\t<key>CFBundleShortVersionString</key>\n\t<string>0.228.0</string>\n");
    expect(plistString(text, "CFBundleIdentifier")).toBe("app.cutroom.editor");
    expect(plistString(text, "CFBundleShortVersionString")).toBe("0.228.0");
  });

  it("decodes the XML entities", () => {
    expect(plistString(plist("<key>CFBundleName</key><string>Cut &amp; Room</string>"), "CFBundleName")).toBe("Cut & Room");
  });

  it.each([
    ["a binary plist", "bplist00Ñ\u0001\u0002_\u0010\u0012CFBundleIdentifier"],
    ["text that is no plist", "<key>CFBundleIdentifier</key><string>app.cutroom.editor</string>"],
    ["a missing key", plist("<key>CFBundleName</key><string>Eclipse</string>")],
    ["a key given twice", plist("<key>CFBundleIdentifier</key><string>app.cutroom.editor</string><key>CFBundleIdentifier</key><string>org.example</string>")],
    ["a value that is not a string", plist("<key>CFBundleIdentifier</key><true/>")],
    ["an empty string", plist("<key>CFBundleIdentifier</key><string>  </string>")],
    ["an unknown entity", plist("<key>CFBundleIdentifier</key><string>app&#46;cutroom</string>")],
  ])("is null for %s", (_kind, text) => {
    expect(plistString(text, "CFBundleIdentifier")).toBeNull();
  });

  it("calls a bundle ours only when its Info.plist names this app's id", () => {
    const files: Record<string, string> = {
      "/Applications/Blackout.app/Contents/Info.plist": plist("<key>CFBundleIdentifier</key><string>app.cutroom.editor</string>"),
      "/Applications/Other.app/Contents/Info.plist": plist("<key>CFBundleIdentifier</key><string>org.example.other</string>"),
    };
    const readText = (path: string): string | null => files[path] ?? null;
    expect(isOurBundle("/Applications/Blackout.app", readText)).toBe(true);
    expect(isOurBundle("/Applications/Other.app", readText)).toBe(false);
    expect(isOurBundle("/Applications/Missing.app", readText)).toBe(false);
  });
});
