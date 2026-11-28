/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { setCanvasSession } from "./canvas-session-slot";
import { ON_CANVAS, requireEditorSession } from "./session";

describe("requireEditorSession", () => {
  it("tells an agent to open a project at the dashboard", () => {
    expect(() => requireEditorSession()).toThrow(expect.objectContaining({ code: "no-project", message: expect.stringMatching(/open one first/) }));
  });

  it("tells it to ask the user first on a project's Canvas, where open would take them away", () => {
    const clear = setCanvasSession({ dir: () => "/projects/nike", projectId: "nike" });
    try {
      expect(() => requireEditorSession()).toThrow(expect.objectContaining({ code: "no-project", message: ON_CANVAS }));
      expect(ON_CANVAS).toMatch(/Ask the user before calling `open`/);
      expect(ON_CANVAS).not.toMatch(/open one first/);
    } finally {
      clear();
    }
    expect(() => requireEditorSession()).toThrow(/open one first/);
  });
});
