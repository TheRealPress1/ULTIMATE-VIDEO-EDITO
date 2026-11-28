/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `open` tool's way into a project (see ./api): the folder opened as a
// project, then its editor shown.

import { projectRoute } from "@/hooks/use-project-route";

/** What opening goes through, as parameters, for tests to run without the desktop app or a router. */
export type OpenInEditorDeps<P> = {
  open(dir: string): Promise<P>;
  /** The route the app is on: `location.pathname`. */
  here(): string;
  navigate(to: string): void;
  closeCanvasOverlay(): void;
};

/** Opens the project in `dir` and takes the app to its editor; returns the project. */
export async function openInEditor<P extends { id: string; name: string }>(dir: string, deps: OpenInEditorDeps<P>): Promise<P> {
  const project = await deps.open(dir);
  const route = projectRoute(project.id || project.name);
  // Already in its editor, maybe under the project's Canvas: the route need
  // not change, so nothing else would take the Canvas down. Another
  // project's editor replaces this one and the Canvas goes with it, and the
  // project left on its Canvas reopens there.
  if (deps.here() === route) deps.closeCanvasOverlay();
  deps.navigate(route);
  return project;
}
