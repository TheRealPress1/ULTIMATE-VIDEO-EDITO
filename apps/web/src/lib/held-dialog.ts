/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A dialog's open state apart from what it shows. The dialog stays on screen
// while it fades out (Kobalte keeps its content mounted for the exit
// animation), so content that emptied as it closed would show the dialog
// turning into another, or a blank version of itself, on its way out.

import { createSignal } from 'solid-js';

import type { Accessor } from 'solid-js';

export interface HeldDialog<T> {
	/** Whether the dialog is open. */
	open: Accessor<boolean>;
	/** What it shows: the last value it was opened with, kept while it closes. */
	content: Accessor<T | null>;
	show(value: T): void;
	close(): void;
}

export function createHeldDialog<T>(): HeldDialog<T> {
	const [open, setOpen] = createSignal(false);
	const [content, setContent] = createSignal<T | null>(null);
	return {
		open,
		content,
		show: (value) => {
			setContent(() => value);
			setOpen(true);
		},
		close: () => setOpen(false),
	};
}
