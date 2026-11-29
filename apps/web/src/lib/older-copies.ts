/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The notice for an older Blackout.app or Cutroom.app still in Applications:
// dragging the renamed app in replaced nothing, so the Dock or Finder may still
// open the old one. Main lists the copies and trashes one only if a fresh
// listing still names it (older-copies.ts in the desktop app); the page asks
// once per launch, from Home or a project's Canvas.

import type { MAIN_CHANNELS, MainRequestMap } from '@desktop/main-channels';

export type OlderCopy = MainRequestMap[typeof MAIN_CHANNELS.APP_OLDER_COPIES]['response'][number];

export type OlderCopyNoticeDeps = {
  list: () => Promise<OlderCopy[]>;
  trash: (path: string) => Promise<void>;
  /** Shows the notice; `onTrash` runs when its Move to Trash button is pressed. */
  notify: (message: string, onTrash: () => void) => void;
  done: (message: string) => void;
  failed: (message: string, detail: string) => void;
};

export const olderCopyMessage = (copy: OlderCopy): string =>
  `An older copy, ${copy.name}, is still in Applications: the Dock or Finder may still open it.`;

/** Asks main for older copies the first time it is called, and shows one notice for each. */
export function createOlderCopyNotice(deps: OlderCopyNoticeDeps): () => Promise<void> {
  let asked = false;
  return async () => {
    if (asked) return;
    asked = true;
    // A notice is a courtesy: when the listing fails, there is none.
    const copies = await deps.list().catch((): OlderCopy[] => []);
    for (const copy of copies) {
      deps.notify(olderCopyMessage(copy), () => {
        deps.trash(copy.path).then(
          () => deps.done(`${copy.name} was moved to the Trash.`),
          (error: unknown) => deps.failed(`Could not move ${copy.name} to the Trash`, error instanceof Error ? error.message : String(error)),
        );
      });
    }
  };
}
