/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The engine listens for keys and pastes on the window, wherever the focus
// is, and takes them from the browser as it does. Something drawn over the
// editor while it keeps running (the project's Canvas) has keys of its own:
// Delete there must not delete clips, nor ⌘Z undo the timeline. While a
// suspension is held the engine leaves key presses and pastes alone. Key-ups
// still reach it, so a key that went down before stays able to come up.

/** The engine's record of the keyboard (the Keys trait): what is down, and what went down this frame. */
export type HeldKeys = { held: Set<string>; pressed: Set<string> };

let holds = 0;

/** Whether the engine is to ignore key presses and pastes. */
export const engineInputSuspended = (): boolean => holds > 0;

/**
 * Suspends the engine's keys and pastes until the returned function is
 * called. Suspensions count: the engine listens again once every one has
 * been released, and releasing one twice counts once. `keys`, the engine's
 * record, is emptied as the suspension starts: no press is seen from here
 * on, so one left in it would stay down, a shortcut half spelled.
 */
export function suspendEngineInput(keys?: HeldKeys | null): () => void {
	holds++;
	keys?.held.clear();
	keys?.pressed.clear();

	let released = false;
	return () => {
		if (released) return;
		released = true;
		holds--;
	};
}
