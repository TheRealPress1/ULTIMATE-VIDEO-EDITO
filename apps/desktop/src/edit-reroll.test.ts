/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spelling a `.map` out is one step the person can undo: the writer keeps
// what the list was, and puts it back in place of the copies, byte for byte,
// as long as the copies still say what it wrote and nobody but the canvas has
// written to the file since. Anything else leaves the file as it is.

import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyEdits } from "./edit";
import { WriteLineage, fileDigest, formatLoop } from "./loop-stamp";
import { SpellLedger } from "./spell-ledger";
import { planWrite } from "./write-plan";

import type { SourceContext, SourceEdit, SourceIteration, SourceReroll, SourceUnroll } from "./edit";

const FILE = "index.tsx";

const SHOTS = `const SHOTS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
const MARGIN = 40;
`;

const project = (body: string, title = "Hello"): string => `${SHOTS}
export default () => (
  <stage id="stage">
    <scene id="scene" width={1920} height={1080} active>
      <sequence id="row">
        ${body}
      </sequence>
      <text id="title" start={0} end={4}>${title}</text>
    </scene>
  </stage>
);
`;

const MAP = `{SHOTS.map((shot) => (
          <video id="clip" x={MARGIN} src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />
        ))}`;
const LISTED = project(MAP);

const PROPS = [
  { x: 40, src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { x: 40, src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { x: 40, src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];

/** What a canvas compiled from `compiled` asks for to spell the list out, the copies known as `pending#<n>` until named. */
const unroll = (compiled = LISTED, pending = 0): SourceUnroll => ({
  kind: "unroll",
  source: `${FILE}:clip`,
  loop: formatLoop(FILE, 3, fileDigest(compiled)),
  iterations: PROPS.map((props, index): SourceIteration => ({
    [`${FILE}:clip`]: { props, unsent: [], ...(index > 0 ? { pending: `pending#${pending + index}` } : {}) },
  })),
});

const reroll = (copies = ["clip", "clip-2", "clip-3"]): SourceReroll => ({
  kind: "reroll",
  source: `${FILE}:clip`,
  copies: copies.map((id) => `${FILE}:${id}`),
  views: ["selected", "active", "expanded"],
});

const SPELLED = project([
  `<video id="clip" x={MARGIN} src="a.mp4" start={0} end={3} sourceIn={0} />`,
  `<video id="clip-2" x={MARGIN} src="b.mp4" start={3} end={7} sourceIn={20.004} />`,
  `<video id="clip-3" x={MARGIN} src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
].join("\n        "));

let dir: string;
let context: SourceContext;
let ledger: SpellLedger;
const read = (): Promise<string> => readFile(join(dir, FILE), "utf8");
const write = (edits: SourceEdit[]) => applyEdits(context, edits);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "edit-reroll-"));
  await writeFile(join(dir, FILE), LISTED);
  ledger = new SpellLedger();
  context = { dir, strict: true, lineage: new WriteLineage(), spellings: ledger };
  expect(await write([unroll()])).toMatchObject({ skipped: [], unrolled: [`${FILE}:clip`] });
  expect(await read()).toBe(SPELLED);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("a .map spelled out and then undone", () => {
  it("is the list again, byte for byte", async () => {
    expect(ledger.get(join(dir, FILE), `${FILE}:clip`)).toMatchObject({ text: MAP, written: expect.stringContaining('id="clip-3"') });

    expect(await write([reroll()])).toEqual({ skipped: [], rerolled: [`${FILE}:clip`] });

    expect(await read()).toBe(LISTED);
    // Put back once: a reroll asked for again (a journal replayed) has nothing to put back.
    expect(ledger.get(join(dir, FILE), `${FILE}:clip`)).toBeUndefined();
    expect(await write([reroll()])).toEqual({ skipped: [] });
    expect(await read()).toBe(LISTED);
  });

  it("can be spelled out again from what the canvas first compiled, and put back again (a redo, and its undo)", async () => {
    await write([reroll()]);

    // The stamp the canvas holds still names the file it compiled: only the canvas wrote to it since.
    expect(await write([unroll(LISTED, 10)])).toMatchObject({ unrolled: [`${FILE}:clip`], ids: { "pending#11": `${FILE}:clip-2`, "pending#12": `${FILE}:clip-3` } });
    expect(await read()).toBe(SPELLED);
    expect(await write([reroll()])).toEqual({ skipped: [], rerolled: [`${FILE}:clip`] });
    expect(await read()).toBe(LISTED);
  });

  it("is put back over what the canvas wrote since and took back, and over where the person is looking", async () => {
    // A trim, undone; the title retyped, undone; a copy selected.
    await write([{ kind: "set", source: `${FILE}:clip-2`, props: { end: 6 } }]);
    await write([{ kind: "set", source: `${FILE}:clip-2`, props: { end: 7 } }, { kind: "set", source: `${FILE}:title`, props: {}, text: "Bye" }]);
    await write([{ kind: "set", source: `${FILE}:title`, props: {}, text: "Hello" }, { kind: "set", source: `${FILE}:clip-3`, props: { selected: true } }]);
    expect(await read()).toContain(`<video id="clip-3" x={MARGIN} src="c.mp4" start={7} end={12.367} sourceIn={1.5} selected />`);

    expect(await write([reroll()])).toEqual({ skipped: [], rerolled: [`${FILE}:clip`] });
    expect(await read()).toBe(LISTED);
  });

  it("is put back when an undo put a copy back under a new name, as long as it says what the unroll wrote", async () => {
    // A delete, undone: the copy comes back as a new element, its props written as literals.
    const undoDelete = async (props: Record<string, number | string> = PROPS[1]!): Promise<string> => {
      await write([{ kind: "remove", source: `${FILE}:clip-2` }]);
      const back = await write([{ kind: "insert", source: "pending#20", parent: `${FILE}:row`, before: `${FILE}:clip-3`, tag: "video", props }]);
      return back.ids!["pending#20"]!.slice(FILE.length + 1);
    };

    // What `x={MARGIN}` said is said as a literal now, which goes on saying 40 when MARGIN does not.
    const named = await undoDelete();
    const before = await read();
    expect(await write([reroll(["clip", named, "clip-3"])])).toEqual({ skipped: [] });
    expect(await read()).toBe(before);

    // A list whose copies say nothing but literals.
    const plain = `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />)}`;
    await writeFile(join(dir, FILE), project(plain));
    const items = unroll(project(plain), 100);
    for (const iteration of items.iterations) delete iteration[`${FILE}:clip`]!.props.x;
    expect(await write([items])).toMatchObject({ unrolled: [`${FILE}:clip`] });
    const { x: _, ...literal } = PROPS[1]!;
    const renamed = await undoDelete(literal);
    expect(renamed).not.toBe("clip-2");

    expect(await write([reroll(["clip", renamed, "clip-3"])])).toMatchObject({ rerolled: [`${FILE}:clip`] });
    expect(await read()).toBe(project(plain));
  });
});

describe("a .map that cannot be put back", () => {
  it("is left as it is when a copy says something the unroll did not write", async () => {
    await write([{ kind: "set", source: `${FILE}:clip-2`, props: { end: 6 } }]);
    const before = await read();

    expect(await write([reroll()])).toEqual({ skipped: [] });

    expect(await read()).toBe(before);
    // Still there to put back once the copy says what it did.
    expect(await write([{ kind: "set", source: `${FILE}:clip-2`, props: { end: 7 } }, reroll()])).toMatchObject({ rerolled: [`${FILE}:clip`] });
  });

  it("is left as it is when someone else wrote to the file since, anywhere in it", async () => {
    // An agent emptied the list out, now that nothing reads it.
    const changed = SPELLED.replace(`{ src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },\n`, "");
    await writeFile(join(dir, FILE), changed);

    expect(await write([reroll()])).toEqual({ skipped: [] });

    expect(await read()).toBe(changed);
  });

  it("is left as it is when something stands between the copies, or one is gone", async () => {
    const cut = await write([{
      kind: "insert", source: "pending#30", parent: `${FILE}:row`, before: `${FILE}:clip-3`, tag: "video",
      props: { src: "b.mp4", start: 6, end: 7 },
    }]);
    const between = await read();
    expect(await write([reroll()])).toEqual({ skipped: [] });
    expect(await read()).toBe(between);

    await write([{ kind: "remove", source: cut.ids!["pending#30"]! }, { kind: "remove", source: `${FILE}:clip-3` }]);
    const gone = await read();
    expect(await write([reroll()])).toEqual({ skipped: [] });
    expect(await read()).toBe(gone);
  });

  it("is left as it is when the writer does not know what was spelled out (another run of the app)", async () => {
    context = { ...context, spellings: new SpellLedger() };

    expect(await write([reroll()])).toEqual({ skipped: [] });

    expect(await read()).toBe(SPELLED);
  });
});

describe("a dry run", () => {
  it("keeps nothing of what it would spell out", async () => {
    await write([reroll()]);
    const spellings = new SpellLedger();
    const note = vi.spyOn(spellings, "note");

    const plan = await planWrite({ ...context, spellings }, [unroll(LISTED, 40)], async () => ({ ok: true, code: "" }));

    expect(plan.result.unrolled).toEqual([`${FILE}:clip`]);
    expect(note).not.toHaveBeenCalled();
    expect(await read()).toBe(LISTED);
  });
});
