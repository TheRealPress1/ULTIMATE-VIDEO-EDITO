/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Whether anyone has used this window since it loaded. A canvas restored at
// launch must read no files until someone is there (file-access.ts), but a
// canvas the user just opened (the Canvas tab, a project in the sidebar) was
// opened BY an input, one that landed outside the board: it counts.

export type Presence = { here(): boolean };

/** Starts listening on `target` for the first press or key, then stops listening. */
export function watchPresence(target: Pick<EventTarget, "addEventListener" | "removeEventListener">): Presence {
  let here = false;
  const mark = () => {
    here = true;
    target.removeEventListener("pointerdown", mark, true);
    target.removeEventListener("keydown", mark, true);
  };
  target.addEventListener("pointerdown", mark, true);
  target.addEventListener("keydown", mark, true);
  return { here: () => here };
}

// From when the app's code loads, before any canvas mounts.
const presence: Presence = typeof window === "undefined" ? { here: () => false } : watchPresence(window);

/** Whether this window has had a press or a key since it loaded. */
export const someoneIsHere = (): boolean => presence.here();
