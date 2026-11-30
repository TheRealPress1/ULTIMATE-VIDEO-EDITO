/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A `<For>` renders one element per item from one element in the file. The
// first edit the canvas makes to one item asks the writer to spell the loop
// out, with what each item rendered, and the edit lands on that item's copy.
// The writer must either do exactly that or leave the file as it was — and a
// loop it leaves as it was must not fail the rest of the write, which the app
// makes strict, or the save fails at every retry.

import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { transformAsync } from "@babel/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyEdits } from "./edit";
import { formatLoop } from "./loop-stamp";
import { sourcePlugin } from "./source";

import type { SourceEdit, SourceIteration, WriteResult } from "./edit";

const FILE = "index.tsx";

const SHOTS = `const SHOTS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`;

/** A project with `body` in a sequence, beside a title; the loop and the list are what a test varies. */
const project = (body: string, header = SHOTS): string => `import { For } from "solid-js";

${header}
export default () => (
  <stage id="stage">
    <scene id="scene" width={1920} height={1080} active>
      <sequence id="row">
        ${body}
      </sequence>
      <text id="title" start={0} end={4}>Hello</text>
    </scene>
  </stage>
);
`;

const FOR = `<For each={SHOTS}>{(shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />}</For>`;

/** The stamp the compile gives the elements of `loop` (its position is a name, which the writer does not check). */
const stamp = (loop: string): string => formatLoop(FILE, 3, loop);

/** What the canvas reads off the three shots of `SHOTS`, the first keeping the body's names. */
const rendered = (ids: string[] = ["clip"], props = (index: number): Record<string, number | string> => [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
][index]!): SourceIteration[] => {
  let pending = 0;
  return [0, 1, 2].map((index) => Object.fromEntries(ids.map((id) => [
    `${FILE}:${id}`,
    { props: props(index), ...(index > 0 ? { pending: `pending#${++pending}` } : {}) },
  ])));
};

const unroll = (loop: string, iterations: SourceIteration[] = rendered(), source = `${FILE}:clip`): SourceEdit =>
  ({ kind: "unroll", source, loop: stamp(loop), iterations });

let dir: string;
const write = (text: string): Promise<void> => writeFile(join(dir, FILE), text);
const read = (): Promise<string> => readFile(join(dir, FILE), "utf8");
const idOf = (result: WriteResult, pending: string): string => result.ids![pending]!.slice(`${FILE}:`.length);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "edit-unroll-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("spelling a <For> out", () => {
  it("writes one element per item with what it rendered, the first keeping its id, and lands the edit on its item's copy", async () => {
    await write(project(FOR));

    const result = await applyEdits({ dir, strict: true }, [
      unroll(FOR),
      { kind: "set", source: "pending#1", props: { end: 6 } },
    ]);

    expect(result.skipped).toEqual([]);
    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(result.declined).toBeUndefined();
    const second = idOf(result, "pending#1");
    const third = idOf(result, "pending#2");
    expect(new Set(["clip", second, third]).size).toBe(3);
    for (const id of [second, third]) expect(Number.isInteger(Number(id))).toBe(false);

    // Everything outside the loop keeps its bytes; the numbers are the ones the canvas rendered, not rounded.
    expect(await read()).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
      `<video id="${second}" src="b.mp4" start={3} end={6} sourceIn={20.004} />`,
      `<video id="${third}" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
    ].join("\n        ")));
  });

  it("copies a body of several elements, and what a text says", async () => {
    const loop = `<For each={SHOTS}>{(shot) => (
          <>
            <video id="card" src={shot.src} start={shot.start} end={shot.end} />
            <text id="label" start={shot.start} end={shot.end}>{shot.src}</text>
          </>
        )}</For>`;
    await write(project(loop));
    const iterations = rendered(["card", "label"], (index) => [{ start: 0, end: 3 }, { start: 3, end: 7 }, { start: 7, end: 12 }][index]!);
    for (const [index, iteration] of iterations.entries()) {
      iteration[`${FILE}:card`]!.props.src = `${"abc"[index]}.mp4`;
      iteration[`${FILE}:label`]!.text = `Shot ${index + 1}`;
    }

    const result = await applyEdits({ dir, strict: true }, [unroll(loop, iterations, `${FILE}:card`)]);

    expect(result.skipped).toEqual([]);
    expect(result.unrolled).toEqual([`${FILE}:card`]);
    const [card2, label2, card3, label3] = ["pending#1", "pending#2", "pending#3", "pending#4"].map((pending) => idOf(result, pending));
    expect(await read()).toBe(project([
      `<video id="card" src="a.mp4" start={0} end={3} />`,
      `<text id="label" start={0} end={3}>Shot 1</text>`,
      `<video id="${card2}" src="b.mp4" start={3} end={7} />`,
      `<text id="${label2}" start={3} end={7}>Shot 2</text>`,
      `<video id="${card3}" src="c.mp4" start={7} end={12} />`,
      `<text id="${label3}" start={7} end={12}>Shot 3</text>`,
    ].join("\n        ")));
  });

  it("counts a list written as a const the type checker is told about", async () => {
    const typed = (list: string): string => list.replace("];", "] as const satisfies readonly object[];");
    await write(project(FOR, typed(SHOTS)));
    expect((await applyEdits({ dir, strict: true }, [unroll(FOR)])).unrolled).toEqual([`${FILE}:clip`]);

    await write(project(FOR, typed(SHOTS.replace("];", `  { src: "d.mp4", start: 12, end: 15, sourceIn: 0 },\n];`))));
    expect(await applyEdits({ dir, strict: true }, [unroll(FOR)])).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "stale" } });
  });

  it("is still the loop the canvas rendered after a move re-indented it", async () => {
    const loop = `<For each={SHOTS}>
          {(shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />}
        </For>`;
    await write(project(loop).replace(`      <text id="title"`, `      <group id="holder">\n      </group>\n      <text id="title"`));

    // The row goes into a group, a level deeper, in a write of its own; the canvas still has the stamp it compiled.
    expect(await applyEdits({ dir, strict: true }, [{ kind: "move", source: `${FILE}:row`, parent: `${FILE}:holder` }])).toEqual({ skipped: [] });
    expect(await read()).toContain(`          {(shot) =>`);

    const result = await applyEdits({ dir, strict: true }, [unroll(loop)]);

    expect(result.skipped).toEqual([]);
    expect(result.unrolled).toEqual([`${FILE}:clip`]);
  });

  it("agrees with the compile on what the loop is", async () => {
    const source = project(FOR);
    await write(source);
    const compiled = await transformAsync(source, {
      filename: FILE,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["jsx", "typescript"] },
      plugins: [[sourcePlugin, { file: FILE }]],
    });
    const loop = /__loop="([^"]+)"/.exec(compiled!.code!)![1]!;

    const result = await applyEdits({ dir, strict: true }, [{ kind: "unroll", source: `${FILE}:clip`, loop, iterations: rendered() }]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
  });
});

describe("a loop the writer will not spell out", () => {
  const untouched = async (text: string, edits: SourceEdit[], reason: "stale" | "unsupported", source = `${FILE}:clip`): Promise<void> => {
    await write(text);
    const result = await applyEdits({ dir, strict: true }, edits);
    expect(result).toEqual({ skipped: [], declined: { [source]: reason } });
    expect(await read()).toBe(text);
  };

  it.each([
    [
      "a callback with statements of its own",
      `<For each={SHOTS}>{(shot) => { const end = shot.end; return <video id="clip" src={shot.src} start={shot.start} end={end} />; }}</For>`,
      ["clip"],
    ],
    [
      "a component in the body",
      `<For each={SHOTS}>{(shot) => <group id="clip"><Badge label={shot.src} /></group>}</For>`,
      ["clip"],
    ],
    [
      "an attribute that leans on the item and that the canvas has no value for",
      `<For each={SHOTS}>{(shot) => <video id="clip" src={shot.src} draw={() => shot.end} />}</For>`,
      ["clip"],
    ],
    [
      "an expression in an element that is not a text",
      `<For each={SHOTS}>{(shot) => <group id="clip">{shot.src}</group>}</For>`,
      ["clip"],
    ],
    [
      "an element of the body with no name",
      `<For each={SHOTS}>{(shot) => <group id="clip"><rect width={10} /></group>}</For>`,
      ["clip"],
    ],
    [
      "a loop within a loop",
      `<For each={[SHOTS]}>{(row) => <group id="lane"><For each={row}>{(shot) => <video id="clip" src={shot.src} />}</For></group>}</For>`,
      ["clip"],
    ],
  ])("is declined for %s, the file left as it was and the write not failed", async (_, loop, ids) => {
    const inner = /<For each=\{row\}>.*?<\/For>/.exec(loop!)?.[0] ?? loop!;
    await untouched(project(loop!), [unroll(inner, rendered(ids))], "unsupported");
  });

  it("is declined as stale when the loop says something else than when the canvas rendered it", async () => {
    await untouched(project(FOR.replace("end={shot.end}", "end={shot.start + 4}")), [unroll(FOR)], "stale");
  });

  it("is declined as stale when the list it counts has another number of items", async () => {
    await untouched(project(FOR, SHOTS.replace("];", `  { src: "d.mp4", start: 12, end: 15 },\n];`)), [unroll(FOR)], "stale");
  });

  it("is declined as stale when a list written in the loop has another number of items", async () => {
    const loop = `<For each={["a.mp4", "b.mp4"]}>{(src) => <video id="clip" src={src} />}</For>`;
    await untouched(project(loop), [unroll(loop)], "stale");
  });

  it("is declined as stale when its stamp says nothing about what it was", async () => {
    await untouched(project(FOR), [{ kind: "unroll", source: `${FILE}:clip`, loop: `${FILE}:3`, iterations: rendered() }], "stale");
  });

  it("is declined as stale when the element is not in the file any more", async () => {
    await untouched(project(FOR.replaceAll('"clip"', '"shot"')), [unroll(FOR)], "stale");
  });

  it("leaves out what was addressed to what it rendered, and writes everything else", async () => {
    const loop = `<For each={SHOTS}>{(shot) => { const end = shot.end; return <video id="clip" src={shot.src} start={shot.start} end={end} />; }}</For>`;
    const text = project(loop);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [
      unroll(loop),
      // Inserted under one iteration's copy, and then given a prop by its own pending name.
      { kind: "insert", source: "pending#7", parent: "pending#1", tag: "animation", props: { type: "fade" } },
      { kind: "set", source: "pending#7", props: { duration: 1 } },
      { kind: "set", source: "pending#1", props: { end: 6 } },
      { kind: "set", source: `${FILE}:clip`, props: { end: 2 } },
      { kind: "remove", source: "pending#2" },
      { kind: "set", source: `${FILE}:title`, props: { end: 5 }, text: "Bye" },
    ]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "unsupported" } });
    expect(await read()).toBe(text.replace(`<text id="title" start={0} end={4}>Hello</text>`, `<text id="title" start={0} end={5}>Bye</text>`));
  });

  it("still fails a strict write for an edit that has nothing to do with it", async () => {
    const loop = `<For each={SHOTS}>{(shot) => { const end = shot.end; return <video id="clip" src={shot.src} start={shot.start} end={end} />; }}</For>`;
    const text = project(loop);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [unroll(loop), { kind: "set", source: `${FILE}:ghost`, props: { end: 2 } }]);

    expect(result.skipped).toEqual([`${FILE}:ghost`]);
    expect(result.error).toBeDefined();
    expect(await read()).toBe(text);
  });
});
