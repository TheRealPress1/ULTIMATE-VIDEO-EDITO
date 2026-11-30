/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Timebase control does with what its select reports, apart from the
// component so it is tested without rendering: which reports are picks, the
// question a pick asks first, and what the answers do.

import { frameRateSetting, parseFrameRate, sameFrameRate } from "@diffusionstudio/runtime/frame-rate";
import { createHeldDialog } from "@/lib/held-dialog";

import type { Rational } from "@diffusionstudio/runtime/frame-rate";
import type { TimebaseStep } from "@/engine/timebase";
import type { HeldDialog } from "@/lib/held-dialog";

/** A rate as the select holds it: the setting's spelling, a string the options compare by. */
export const timebaseValue = (rate: Rational): string => String(frameRateSetting(rate));

/** What a pick asks before it is made: whether to snap the cut to the new rate, or why it cannot be. */
export type TimebaseQuestion = { rate: Rational; step: Exclude<TimebaseStep, { kind: "none" | "apply" }> };

/** The project as the control sees it: the config's rate, and the stage's say on a new one. */
export interface TimebaseProject {
  /**
   * The rate the project is set to, which the control shows. It leads the
   * stage: the config holds a new rate at once, and the stage is put up at
   * it once the file has been written and compiled again.
   */
  rate(): Rational;
  /** What putting the project at `rate` would do to the stage (`timebaseStep`). */
  step(rate: Rational): TimebaseStep;
  setRate(rate: Rational): void;
}

export interface TimebaseControl {
  dialog: HeldDialog<TimebaseQuestion>;
  /** What the select holds: the project's rate, never a pick still waiting on its question. */
  value(): string;
  /** What the select reports. */
  choose(value: string | null): void;
  /** The question's Change timebase. */
  confirm(): void;
}

export function createTimebaseControl(project: TimebaseProject): TimebaseControl {
  const dialog = createHeldDialog<TimebaseQuestion>();

  const apply = (rate: Rational) => {
    dialog.close();
    project.setRate(rate);
  };

  return {
    dialog,
    value: () => timebaseValue(project.rate()),
    choose: (value) => {
      const rate = value ? parseFrameRate(value) : undefined;
      // The select reports the rate it shows again, unasked, each time its
      // options are rebuilt (Kobalte's does for every new list), and they are
      // each time the project's rate changes: as a confirmed change sets it,
      // an undo takes a video's rate back, or the file names another. The
      // stage is still at the old rate then and would call it a change and
      // ask again, so only a rate other than the one shown is a pick.
      if (!rate || sameFrameRate(rate, project.rate())) return;
      const step = project.step(rate);
      if (step.kind === "none") return;
      if (step.kind === "apply") apply(rate);
      else dialog.show({ rate, step });
    },
    confirm: () => {
      // A second click as the dialog fades out would write the rate again.
      const question = dialog.content();
      if (dialog.open() && question?.step.kind === "confirm") apply(question.rate);
    },
  };
}
