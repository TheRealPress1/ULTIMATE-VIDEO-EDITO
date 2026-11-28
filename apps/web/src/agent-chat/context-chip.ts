/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The chip above the composer that says what the next message is about
// ("About: interview_02.mov · Nike ad"), and what goes to the model with
// it. What is sent matches what is shown: while the chip shows, the page's
// whole context goes; once the user removes it, or once a message has been
// sent with it, only the part that is not about the selection does, until
// the selection changes. The chip is hidden by its key (what it is about),
// not by its label: two cards can share a name, and a playing card's
// label ticks with its time.

import { TURN_CONTEXT_MAX } from "@diffusionstudio/agent-chat";

/** What a page tells the chat about where the user is (ChatPanel's `turnContext`). */
export type TurnContext = {
  /** Everything: where the user is and what they have selected. */
  text: string;
  /** A short label for the selection, shown above the composer. */
  chip?: string;
  /** What the chip is about (the selected ids, the card playing), steady while that is; the label by default. */
  key?: string;
  /** `text` without the selection (where the user is, alone): sent once the chip is gone. Nothing is sent then without it. */
  base?: string;
};

const chipOf = (context: TurnContext | undefined): string | null => context?.chip?.trim() || null;

/** The key to hide the page's chip by, or null when it gives no chip. */
export function chipKeyOf(context: TurnContext | undefined): string | null {
  const chip = chipOf(context);
  return chip === null ? null : context?.key?.trim() || chip;
}

/** The chip to show: the page's, unless it is the one the user removed or just sent (`hidden` is its key). */
export function visibleChip(context: TurnContext | undefined, hidden: string | null): string | null {
  const chip = chipOf(context);
  return chip !== null && chipKeyOf(context) !== hidden ? chip : null;
}

/** The context to send with a message, capped at TURN_CONTEXT_MAX (the host refuses more); undefined for none. */
export function contextToSend(context: TurnContext | undefined, hidden: string | null): string | undefined {
  if (!context) return undefined;
  const key = chipKeyOf(context);
  const text = (key !== null && key === hidden ? context.base : context.text)?.trim();
  if (!text) return undefined;
  return text.length > TURN_CONTEXT_MAX ? `${text.slice(0, TURN_CONTEXT_MAX - 1)}…` : text;
}

/**
 * The chip key to keep hidden after a change: the one hidden stays hidden
 * only while the page still gives it, so selecting something else and
 * coming back shows it again.
 */
export function keepHidden(context: TurnContext | undefined, hidden: string | null): string | null {
  return hidden !== null && chipKeyOf(context) === hidden ? hidden : null;
}
