/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The `open` tool from a project's Canvas over its editor: the same project
// shows its editor; another one leaves this project where it was left, on
// its Canvas, for the next time it is opened.

import { describe, expect, it, vi } from "vitest";

// The router does not load under node; the editor's route as use-project-route.ts builds it.
vi.mock("@/hooks/use-project-route", () => ({ projectRoute: (id: string) => `/projects/${encodeURIComponent(id)}` }));

import { openInEditor } from "./open-in-editor";

const opening = (here: string) => {
  const project = { id: "b-id", name: "b" };
  const deps = { open: vi.fn().mockResolvedValue(project), here: () => here, navigate: vi.fn(), closeCanvasOverlay: vi.fn() };
  return { project, deps };
};

describe("the open tool's way to the editor", () => {
  it("takes down the Canvas over the editor of the project it opens, whose route does not change", async () => {
    const { project, deps } = opening("/projects/b-id");
    await expect(openInEditor("/folders/b", deps)).resolves.toBe(project);
    expect(deps.open).toHaveBeenCalledWith("/folders/b");
    expect(deps.closeCanvasOverlay).toHaveBeenCalledOnce();
    expect(deps.navigate).toHaveBeenCalledWith("/projects/b-id");
  });

  it("leaves the Canvas of another project alone: the editor going takes it down, without recording that project as left in Edit", async () => {
    const { deps } = opening("/projects/a-id");
    await openInEditor("/folders/b", deps);
    expect(deps.closeCanvasOverlay).not.toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith("/projects/b-id");
  });

  it("goes by the folder's name for a project with no id yet", async () => {
    const { deps } = opening("/");
    deps.open.mockResolvedValue({ id: "", name: "my film" });
    await openInEditor("/folders/my film", deps);
    expect(deps.navigate).toHaveBeenCalledWith("/projects/my%20film");
    expect(deps.closeCanvasOverlay).not.toHaveBeenCalled();
  });
});
