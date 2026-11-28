/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which commands the palette (⌘K) offers. While the project's Canvas covers
// the editor (project-canvas/canvas-overlay-state.ts) the editor keeps
// running under it, its commands registered with it, but what they act on
// (the selection, the timeline, the playhead, the library) is out of sight,
// and ⌘Z there undoes the Canvas, not them.

import type { RegisteredCommand, Section } from "@/context/commands";

/**
 * The sections whose commands act on the app, its panels and the project
 * folder rather than on the editor: the only ones offered while the Canvas
 * covers it. One of theirs that does act on the editor (the timeline's
 * toggle) is not `available` then.
 */
export const BESIDE_EDITOR: ReadonlySet<Section> = new Set(["File", "View"]);

/** Whether the palette lists `command`; `covered` while the Canvas covers the editor. */
export function isOffered(command: Pick<RegisteredCommand, "group" | "palette" | "available">, covered: boolean): boolean {
  if (command.palette === false || !(command.available?.() ?? true)) return false;
  return !covered || BESIDE_EDITOR.has(command.group);
}
