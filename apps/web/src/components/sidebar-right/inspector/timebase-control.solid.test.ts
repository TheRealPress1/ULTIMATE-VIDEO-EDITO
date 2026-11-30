import { afterEach, describe, expect, it } from "vitest";
import { createEffect, createRoot, createSignal, on } from "solid-js";
import { sameFrameRate } from "@diffusionstudio/runtime/frame-rate";
import { createTimebaseControl } from "./timebase-control";

import type { Rational } from "@diffusionstudio/runtime/frame-rate";
import type { TimebaseStep } from "@/engine/timebase";

// These run on the reactive build of Solid (vitest.solid.config.ts): the
// select's report that reopened the dialog came from an effect.

const rate = (num: number, den = 1): Rational => ({ num, den });
const NTSC_24 = rate(24000, 1001);

const roots: (() => void)[] = [];
afterEach(() => {
  for (const dispose of roots.splice(0)) dispose();
});

/**
 * A project at `start` with clips cut, as the editor holds one: the config
 * takes a new rate once the file is readable (a microtask later), and the
 * stage only when `stageCatchesUp` says it has been put up again at it.
 */
function project(start: Rational, clips = 3) {
  const [configured, configure] = createSignal(start, { equals: sameFrameRate });
  let staged = start;
  const written: Rational[] = [];
  return {
    rate: configured,
    step: (next: Rational): TimebaseStep =>
      sameFrameRate(next, staged) ? { kind: "none" } : clips ? { kind: "confirm", clips, framed: [] } : { kind: "apply" },
    setRate: (next: Rational) => {
      written.push(next);
      queueMicrotask(() => configure(next));
    },
    /** The rate set from elsewhere: the first video's, an undo of it, the file. */
    configure,
    stageCatchesUp: () => { staged = configured(); },
    written,
  };
}

/**
 * The control as the inspector puts it up, under a select that does what
 * Kobalte's does: it reports its value again each time its options are
 * rebuilt, which they are each time the rate it shows changes.
 */
function mount(p: ReturnType<typeof project>) {
  return createRoot((dispose) => {
    roots.push(dispose);
    const control = createTimebaseControl(p);
    createEffect(on(p.rate, () => control.choose(control.value()), { defer: true }));
    return control;
  });
}

describe("the Timebase control", () => {
  it("closes the dialog for good once a change is confirmed, while the stage is put up again at the new rate", async () => {
    const p = project(NTSC_24);
    const control = mount(p);

    control.choose("25");
    expect(control.dialog.open()).toBe(true);
    expect(control.dialog.content()?.rate).toEqual(rate(25));
    expect(p.written).toEqual([]);

    control.confirm();
    expect(control.dialog.open()).toBe(false);
    // The config now says 25 and the select reports it; the stage is still at 23.976.
    await Promise.resolve();
    expect(control.value()).toBe("25");
    expect(control.dialog.open()).toBe(false);

    p.stageCatchesUp();
    expect(control.dialog.open()).toBe(false);
    expect(p.written).toEqual([rate(25)]);
  });

  it("writes the rate once when Change timebase is clicked again as the dialog fades out", () => {
    const p = project(NTSC_24);
    const control = mount(p);
    control.choose("25");
    control.confirm();
    control.confirm();
    expect(p.written).toEqual([rate(25)]);
  });

  it("leaves the project and the control at their rate when the change is cancelled", async () => {
    const p = project(NTSC_24);
    const control = mount(p);
    control.choose("25");
    expect(control.value()).toBe("24000/1001");

    control.dialog.close();
    await Promise.resolve();
    expect(control.dialog.open()).toBe(false);
    expect(control.value()).toBe("24000/1001");
    expect(p.written).toEqual([]);
  });

  it("never asks when the rate changes from elsewhere", async () => {
    const p = project(NTSC_24);
    const control = mount(p);
    // A video dropped on a new project sets its rate, or an undo takes it back, ahead of the stage.
    p.configure(rate(25));
    await Promise.resolve();
    expect(control.dialog.open()).toBe(false);
    p.configure(rate(30));
    expect(control.dialog.open()).toBe(false);
    expect(p.written).toEqual([]);
  });

  it("changes a project with nothing cut at once, and does nothing for the rate it is at", () => {
    const p = project(NTSC_24, 0);
    const control = mount(p);
    control.choose("24000/1001");
    expect(p.written).toEqual([]);
    control.choose("30");
    expect(control.dialog.open()).toBe(false);
    expect(p.written).toEqual([rate(30)]);
  });
});
