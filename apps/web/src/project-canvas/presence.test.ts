/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { watchPresence } from "./presence";

describe("watchPresence", () => {
  it("knows nobody is there until a press or a key", () => {
    const target = new EventTarget();
    const presence = watchPresence(target);
    expect(presence.here()).toBe(false);
    target.dispatchEvent(new Event("pointermove"));
    expect(presence.here()).toBe(false);
    target.dispatchEvent(new Event("pointerdown"));
    expect(presence.here()).toBe(true);
  });

  it("counts a key too, and stops listening once it knows", () => {
    const target = new EventTarget();
    let removed = 0;
    const remove = target.removeEventListener.bind(target);
    target.removeEventListener = (...args: Parameters<EventTarget["removeEventListener"]>) => {
      removed++;
      remove(...args);
    };
    const presence = watchPresence(target);
    target.dispatchEvent(new Event("keydown"));
    expect(presence.here()).toBe(true);
    expect(removed).toBe(2);
  });
});
