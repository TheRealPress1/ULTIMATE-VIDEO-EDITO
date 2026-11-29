/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where the mark is drawn. A projects sidebar on screen carries it at its
// head, beside the filter, so the top bar can give its start to the page;
// with none (the editor's Edit and Board, a hidden sidebar) the top bar
// draws it by the traffic lights. In a project the mark is the project
// menu's button and that menu binds its own shortcuts, so exactly one of
// the two places may draw it: this count tells the top bar whether to.

import { createSignal } from "solid-js";

const [hosts, setHosts] = createSignal(0);

/** Whether a projects sidebar on screen is drawing the mark, so the top bar should not. */
export const markHosted = (): boolean => hosts() > 0;

/** A sidebar starts drawing the mark; the function returned (safe to call twice) hands it back. */
export function hostMark(): () => void {
  setHosts((count) => count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setHosts((count) => Math.max(0, count - 1));
  };
}
