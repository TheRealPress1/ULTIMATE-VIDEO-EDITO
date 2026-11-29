/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Telling an app bundle on disk apart as one of ours. The file was called
// Cutroom.app, then Blackout.app, now Eclipse.app, but every build has kept
// the bundle id, so the id in its Info.plist is what says a copy is ours.

import { readFileSync } from "node:fs";

/** The bundle id of every build, under each of its names. */
export const BUNDLE_ID = "app.cutroom.editor";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

/**
 * A string value from an XML Info.plist (Electron writes XML), or null for
 * anything else: a binary plist, a key that is missing, appears twice or
 * holds no plain string.
 */
export function plistString(text: string, key: string): string | null {
  if (!/<plist[\s>]/.test(text)) return null;
  const tag = `<key>${key}</key>`;
  const at = text.indexOf(tag);
  if (at < 0 || text.indexOf(tag, at + tag.length) >= 0) return null;
  const value = /^\s*<string>([^<]*)<\/string>/.exec(text.slice(at + tag.length))?.[1];
  // Any other `&` (a character reference) is more than this reader needs to trust.
  if (value === undefined || /&(?!(?:amp|lt|gt|quot|apos);)/.test(value)) return null;
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!).trim() || null;
}

/** Whether the bundle at `bundle` carries this app's id. Anything unreadable is not ours. */
export function isOurBundle(bundle: string, readText: (path: string) => string | null): boolean {
  const plist = readText(`${bundle}/Contents/Info.plist`);
  return plist !== null && plistString(plist, "CFBundleIdentifier") === BUNDLE_ID;
}

/** A file's text, or null when it cannot be read. */
export function readTextFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
