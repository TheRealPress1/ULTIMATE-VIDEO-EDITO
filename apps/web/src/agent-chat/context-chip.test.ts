/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { TURN_CONTEXT_MAX } from "@diffusionstudio/agent-chat";
import { chipKeyOf, contextToSend, keepHidden, visibleChip } from "./context-chip";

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

  it("hides by what the chip is about, not by its label", () => {
    // Two cameras' C0001.MP4: the same label, two cards.
    const cardA = { text: "Selected: f_a /Volumes/CardA/C0001.MP4", chip: "About: C0001.MP4", key: '[["f_a"],null]', base: "The user is on the project's Canvas." };
    const cardB = { ...cardA, text: "Selected: f_b /Volumes/CardB/C0001.MP4", key: '[["f_b"],null]' };
    const hidden = chipKeyOf(cardA);
    expect(keepHidden(cardB, hidden)).toBeNull();
    expect(visibleChip(cardB, keepHidden(cardB, hidden))).toBe(cardB.chip);
    expect(contextToSend(cardB, keepHidden(cardB, hidden))).toBe(cardB.text);
    // A playing card's label ticks; its key does not, so a removed chip stays removed.
    const at = (time: string) => ({ ...cardA, chip: `About: C0001.MP4 @ ${time}`, key: '[["f_a"],"f_a"]' });
    const removed = chipKeyOf(at("0:12"));
    expect(keepHidden(at("0:13"), removed)).toBe(removed);
    expect(visibleChip(at("0:13"), removed)).toBeNull();
    expect(contextToSend(at("0:13"), removed)).toBe(cardA.base);
    // Without a key the label is the key; without a chip there is nothing to hide.
    expect(chipKeyOf(selected)).toBe(selected.chip);
    expect(chipKeyOf({ text: "x", key: "k" })).toBeNull();
  });

  it("caps what it sends at what the host accepts", () => {
    const long = contextToSend({ text: "x".repeat(TURN_CONTEXT_MAX + 50) }, null)!;
    expect(long).toHaveLength(TURN_CONTEXT_MAX);
    expect(long.endsWith("…")).toBe(true);
  });
});
