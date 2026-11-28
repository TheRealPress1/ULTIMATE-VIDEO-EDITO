/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { TURN_CONTEXT_MAX } from "@diffusionstudio/agent-chat";
import { contextToSend, keepHidden, visibleChip } from "./context-chip";

const selected = {
  text: "The user is on the project's Canvas. Selected: interview_02.mov (/p/footage/interview_02.mov).",
  chip: "About: interview_02.mov · Nike ad",
  base: "The user is on the project's Canvas.",
};

describe("the composer's context chip", () => {
  it("shows the selection's chip and sends the whole context while it shows", () => {
    expect(visibleChip(selected, null)).toBe(selected.chip);
    expect(contextToSend(selected, null)).toBe(selected.text);
  });

  it("sends only where the user is once the chip is removed, or nothing without that", () => {
    expect(visibleChip(selected, selected.chip)).toBeNull();
    expect(contextToSend(selected, selected.chip)).toBe(selected.base);
    expect(contextToSend({ text: selected.text, chip: selected.chip }, selected.chip)).toBeUndefined();
  });

  it("always sends a context that has no chip, like the editor's", () => {
    const editor = { text: "The user is in the editor (Edit or Board workspace)." };
    expect(visibleChip(editor, null)).toBeNull();
    expect(contextToSend(editor, null)).toBe(editor.text);
    expect(contextToSend(editor, "About: something else")).toBe(editor.text);
    expect(contextToSend(undefined, null)).toBeUndefined();
    expect(contextToSend({ text: "  " }, null)).toBeUndefined();
  });

  it("shows a hidden chip again once the selection moved on and came back", () => {
    expect(keepHidden(selected, selected.chip)).toBe(selected.chip);
    const other = { ...selected, chip: "About: b-roll.mov" };
    expect(keepHidden(other, selected.chip)).toBeNull();
    expect(visibleChip(selected, keepHidden(other, selected.chip))).toBe(selected.chip);
  });

  it("caps what it sends at what the host accepts", () => {
    const long = contextToSend({ text: "x".repeat(TURN_CONTEXT_MAX + 50) }, null)!;
    expect(long).toHaveLength(TURN_CONTEXT_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});
