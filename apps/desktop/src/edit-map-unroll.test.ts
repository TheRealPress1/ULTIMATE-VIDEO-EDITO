/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A `.map` renders one element per item from one element in the file, so the
// canvas refuses hand edits to its items until the person asks for the list to
// be spelled out. Asked, the writer copies the callback's JSX once per item,
// with what each item rendered, the way it spells out a `<For>`. The compile
// stamps every `.map` with whether that can be done, so the canvas knows before
// it asks: the two read the same code with two parsers, and must agree.

import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { transformAsync } from "@babel/core";
import { MAP_ATTR, mapDecline } from "@diffusionstudio/jsx";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyEdits } from "./edit";
import { WriteLineage, digestOf, fileDigest, formatLoop } from "./loop-stamp";
import { sourcePlugin } from "./source";

import type { MapDecline } from "@diffusionstudio/jsx";
import type { SourceIteration, SourceUnroll, WriteResult } from "./edit";

const FILE = "index.tsx";

const SHOTS = `const SHOTS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`;

/** A project with `body` in a sequence, beside a title; the list and what it renders are what a test varies. */
const project = (body: string, header = SHOTS): string => `${header}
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

const MAP = `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />)}`;

const SHOT_PROPS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];

type Props = Record<string, number | string>;

/** What the canvas reads off three items, the first keeping the body's names. */
const rendered = (props: (index: number, id: string) => Props = (index) => SHOT_PROPS[index]!, ids = ["clip"], texts?: (index: number, id: string) => string | undefined): SourceIteration[] => {
  let pending = 0;
  return [0, 1, 2].map((index) => Object.fromEntries(ids.map((id) => {
    const text = texts?.(index, id);
    return [
      `${FILE}:${id}`,
      { props: props(index, id), ...(text === undefined ? {} : { text }), ...(index > 0 ? { pending: `pending#${++pending}` } : {}) },
    ];
  })));
};

/** `iterations` as a canvas sends them that names the props it could not send (see `SourceIteration`). */
const saying = (iterations: SourceIteration[], unsent: string[] = []): SourceIteration[] =>
  iterations.map((iteration) => Object.fromEntries(Object.entries(iteration).map(([source, record]) => [source, { ...record, unsent }])));

/** The `__map` stamps the compile gives the elements of `text`, by id. */
const compiledStamps = async (text: string): Promise<Record<string, string>> => {
  const compiled = await transformAsync(text, {
    filename: FILE,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [[sourcePlugin, { file: FILE }]],
  });
  const stamps: Record<string, string> = {};
  for (const [, id, stamp] of compiled!.code!.matchAll(new RegExp(`__source="${FILE}:([^"]+)" ${MAP_ATTR}="([^"]+)"`, "g"))) stamps[id!] = stamp!;
  return stamps;
};

/** The unroll a canvas compiled from `compiled` asks for. The stamp has a digest even where the compile would have declined, as a canvas that asked anyway would send. */
const unroll = (compiled: string, iterations: SourceIteration[] = rendered(), source = `${FILE}:clip`): SourceUnroll =>
  ({ kind: "unroll", source, loop: formatLoop(FILE, 3, fileDigest(compiled)), iterations });

let dir: string;
const write = (text: string): Promise<void> => writeFile(join(dir, FILE), text);
const read = (): Promise<string> => readFile(join(dir, FILE), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "edit-map-unroll-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("spelling a .map out", () => {
  it("writes one element per item with what it rendered in place of the {…}, the copies named after the first", async () => {
    await write(project(MAP));

    const result = await applyEdits({ dir, strict: true }, [
      unroll(project(MAP)),
      { kind: "set", source: "pending#1", props: { end: 6 } },
    ]);

    expect(result).toEqual({
      skipped: [],
      ids: { "pending#1": `${FILE}:clip-2`, "pending#2": `${FILE}:clip-3` },
      unrolled: [`${FILE}:clip`],
    });
    // Everything outside the list keeps its bytes, and the numbers are the ones the canvas rendered.
    expect(await read()).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
      `<video id="clip-2" src="b.mp4" start={3} end={6} sourceIn={20.004} />`,
      `<video id="clip-3" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
    ].join("\n        ")));
  });

  it("copies an element with children, written over lines in parentheses, and spells out template literals and index arithmetic", async () => {
    const list = `{SHOTS.map((shot, i) => (
          <group id="card" name={\`Shot \${i + 1}\`} start={i * 3} end={i * 3 + 3}>
            <video id="picture" src={shot.src} />
          </group>
        ))}`;
    await write(project(list));
    const props = (index: number, id: string): Props => id === "card"
      ? { name: `Shot ${index + 1}`, start: index * 3, end: index * 3 + 3 }
      : { src: SHOT_PROPS[index]!.src };

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list), rendered(props, ["card", "picture"]), `${FILE}:card`)]);

    expect(result.unrolled).toEqual([`${FILE}:card`]);
    expect(result.ids).toEqual({
      "pending#1": `${FILE}:card-2`, "pending#2": `${FILE}:picture-2`,
      "pending#3": `${FILE}:card-3`, "pending#4": `${FILE}:picture-3`,
    });
    expect(await read()).toBe(project(`<group id="card" name="Shot 1" start={0} end={3}>
          <video id="picture" src="a.mp4" />
        </group>
        <group id="card-2" name="Shot 2" start={3} end={6}>
          <video id="picture-2" src="b.mp4" />
        </group>
        <group id="card-3" name="Shot 3" start={6} end={9}>
          <video id="picture-3" src="c.mp4" />
        </group>`));
  });

  it("copies the element a block body returns, over a list written in the call", async () => {
    const list = `{[{ src: "a.mp4" }, { src: "b.mp4" }, { src: "c.mp4" }].map((shot) => {
          return <video id="clip" src={shot.src} />;
        })}`;
    await write(project(list));

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list), rendered((index) => ({ src: SHOT_PROPS[index]!.src })))]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(await read()).toBe(project([
      `<video id="clip" src="a.mp4" />`,
      `<video id="clip-2" src="b.mp4" />`,
      `<video id="clip-3" src="c.mp4" />`,
    ].join("\n        ")));
  });

  it("keeps what does not lean on the item and came out the same for every item as it was written", async () => {
    const header = `${SHOTS}const MARGIN = 40;
const TITLE = "Cut";
`;
    const list = `{SHOTS.map((shot) => (
          <group id="card" x={MARGIN} start={shot.start} opacity={next()}>
            <text id="label" fontSize={48}>{TITLE}</text>
            <text id="order">{next()}</text>
          </group>
        ))}`;
    await write(project(list, header));
    // `next()` leans on nothing, but did not come out the same: what it gave each item is written down.
    const props = (index: number, id: string): Props => id === "card" ? { x: 40, start: SHOT_PROPS[index]!.start, opacity: [1, 0.5, 0.25][index]! } : id === "label" ? { fontSize: 48 } : {};
    const texts = (index: number, id: string) => id === "label" ? "Cut" : id === "order" ? `${index + 1}` : undefined;

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list, header), rendered(props, ["card", "label", "order"], texts), `${FILE}:card`)]);

    expect(result.unrolled).toEqual([`${FILE}:card`]);
    expect(await read()).toBe(project(`<group id="card" x={MARGIN} start={0} opacity={1}>
          <text id="label" fontSize={48}>{TITLE}</text>
          <text id="order">1</text>
        </group>
        <group id="card-2" x={MARGIN} start={3} opacity={0.5}>
          <text id="label-2" fontSize={48}>{TITLE}</text>
          <text id="order-2">2</text>
        </group>
        <group id="card-3" x={MARGIN} start={7} opacity={0.25}>
          <text id="label-3" fontSize={48}>{TITLE}</text>
          <text id="order-3">3</text>
        </group>`, header));
  });

  it("writes down what leans on the item, however alike it came out: no copy has the item any more", async () => {
    const list = `{SHOTS.map((shot) => <group id="card" name={shot.kind}><text id="label">{shot.kind}</text></group>)}`;
    await write(project(list));
    const props = (_: number, id: string): Props => (id === "card" ? { name: "B-roll" } : {});

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list), rendered(props, ["card", "label"], (_, id) => (id === "label" ? "B-roll" : undefined)), `${FILE}:card`)]);

    expect(result.unrolled).toEqual([`${FILE}:card`]);
    expect(await read()).toBe(project([
      `<group id="card" name="B-roll"><text id="label">B-roll</text></group>`,
      `<group id="card-2" name="B-roll"><text id="label-2">B-roll</text></group>`,
      `<group id="card-3" name="B-roll"><text id="label-3">B-roll</text></group>`,
    ].join("\n        ")));
  });

  it("writes down what a spread could have said again, however alike it came out", async () => {
    const header = `const MARGIN = 40;\nconst SHOTS = [{ src: "a.mp4", x: 20 }, { src: "b.mp4", x: 20 }, { src: "c.mp4", x: 20 }];\n`;
    const list = `{SHOTS.map((shot) => <video id="clip" x={MARGIN} {...shot} />)}`;
    await write(project(list, header));

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list, header), rendered((index) => ({ x: 20, src: SHOT_PROPS[index]!.src })))]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(await read()).toBe(project([
      `<video id="clip" x={20} src="a.mp4" />`,
      `<video id="clip-2" x={20} src="b.mp4" />`,
      `<video id="clip-3" x={20} src="c.mp4" />`,
    ].join("\n        "), header));
  });

  it("writes an item without an attribute it came out undefined for: a field some items leave out", async () => {
    const header = `const SHOTS = [
  { src: "a.mp4", sourceIn: 0 },
  { src: "b.mp4" },
  { src: "c.mp4", sourceIn: 1.5 },
];
const VOLUME = undefined;
`;
    // `muted` leans on the item and no item has it; `volume` leans on nothing, and stays.
    const list = `{SHOTS.map((shot) => <video id="clip" src={shot.src} sourceIn={shot.sourceIn} muted={shot.muted} volume={VOLUME} />)}`;
    await write(project(list, header));
    const iterations = saying(rendered((index): Props => index === 1 ? { src: "b.mp4" } : { src: SHOT_PROPS[index]!.src, sourceIn: SHOT_PROPS[index]!.sourceIn }));

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list, header), iterations)]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(await read()).toBe(project([
      `<video id="clip" src="a.mp4" sourceIn={0} volume={VOLUME} />`,
      `<video id="clip-2" src="b.mp4" volume={VOLUME} />`,
      `<video id="clip-3" src="c.mp4" sourceIn={1.5} volume={VOLUME} />`,
    ].join("\n        "), header));
  });

  it("names a copy past a name the file already has, and drops an id the item computed", async () => {
    const list = `{SHOTS.map((shot, i) => <video id={\`clip-\${i}\`} src={shot.src} id="clip" />)}`;
    const text = project(list).replace(`<text id="title"`, `<audio id="clip-2" src="music.mp3" />\n      <text id="title"`);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [unroll(text, rendered((index) => ({ src: SHOT_PROPS[index]!.src })))]);

    expect(result.ids).toEqual({ "pending#1": `${FILE}:clip-3`, "pending#2": `${FILE}:clip-4` });
    expect(await read()).toContain([
      `<video src="a.mp4" id="clip" />`,
      `<video src="b.mp4" id="clip-3" />`,
      `<video src="c.mp4" id="clip-4" />`,
    ].join("\n        "));
  });

  it("is still the file the canvas compiled after the canvas's own writes", async () => {
    const compiled = project(MAP);
    await write(compiled);
    const lineage = new WriteLineage();
    await applyEdits({ dir, strict: true, lineage }, [{ kind: "set", source: `${FILE}:title`, props: { end: 5 } }]);

    const result = await applyEdits({ dir, strict: true, lineage }, [unroll(compiled)]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
  });

  // Babel keeps no parentheses as nodes, ts-morph does: the two have to read them alike.
  it.each([
    ["written plainly", MAP],
    ["in parentheses", `{(${MAP.slice(1, -1)})}`],
    ["called through parentheses", MAP.replace("SHOTS.map(", "(SHOTS.map)(")],
  ])("agrees with the compile on what the list is, %s", async (_, list) => {
    const text = project(list);
    await write(text);
    const stamp = (await compiledStamps(text)).clip!;
    expect(mapDecline(stamp)).toBeUndefined();
    expect(digestOf(stamp)).toBe(fileDigest(text));

    const result = await applyEdits({ dir, strict: true }, [{ kind: "unroll", source: `${FILE}:clip`, loop: stamp, iterations: rendered() }]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(await read()).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
      `<video id="clip-2" src="b.mp4" start={3} end={7} sourceIn={20.004} />`,
      `<video id="clip-3" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
    ].join("\n        ")));
  });
});

describe("a .map the file cannot spell out", () => {
  // Each: the list, the element the canvas asks for it from, and what the compile stamped it with.
  it.each<[string, string, string, MapDecline]>([
    ["a component in each item", `{SHOTS.map((shot) => <group id="clip"><Badge label={shot.src} /></group>)}`, "clip", "component"],
    ["HTML in each item", `{SHOTS.map((shot) => <html id="clip" width={100} height={100}><div>{shot.src}</div></html>)}`, "clip", "component"],
    ["a list in each item", `{[SHOTS].map((row) => <group id="lane">{row.map((shot) => <video id="clip" src={shot.src} />)}</group>)}`, "lane", "nested"],
    ["a list in a list", `{[SHOTS].map((row) => <group id="lane">{row.map((shot) => <video id="clip" src={shot.src} />)}</group>)}`, "clip", "nested"],
    ["a <For> in each item", `{[SHOTS].map((row) => <group id="lane"><For each={row}>{(shot) => <video id="clip" src={shot.src} />}</For></group>)}`, "lane", "nested"],
    ["an element only some items have", `{SHOTS.map((shot, i) => <group id="clip">{i === 0 && <rect id="badge" width={10} />}</group>)}`, "clip", "conditional"],
    ["an item that may not be there", `{SHOTS.map((shot) => shot.end > 3 && <video id="clip" src={shot.src} />)}`, "clip", "conditional"],
    ["a <Show> in each item", `{SHOTS.map((shot) => <group id="clip"><Show when={shot.end > 3}><rect id="badge" /></Show></group>)}`, "clip", "conditional"],
    ["text outside a <text>", `{SHOTS.map((shot) => <group id="clip">{shot.src}</group>)}`, "clip", "conditional"],
    ["several elements per item", `{SHOTS.map((shot) => <><video id="clip" src={shot.src} /><text id="label">{shot.src}</text></>)}`, "clip", "fragment"],
    ["a callback with statements of its own", `{SHOTS.map((shot) => { const end = shot.end; return <video id="clip" src={shot.src} end={end} />; })}`, "clip", "callback"],
    ["a list kept behind a condition", `{SHOTS.length > 0 && SHOTS.map((shot) => <video id="clip" src={shot.src} />)}`, "clip", "placement"],
  ])("is declined for %s, as the compile said, and the file left as it was", async (_, list, id, decline) => {
    const text = project(list!, `import { For, Show } from "solid-js";\n${SHOTS}`);
    await write(text);
    expect(mapDecline((await compiledStamps(text))[id!]!)).toBe(decline);

    const result = await applyEdits({ dir, strict: true }, [unroll(text, rendered((index) => ({ src: SHOT_PROPS[index]!.src }), [id!]), `${FILE}:${id}`)]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:${id}`]: "unsupported" } });
    expect(await read()).toBe(text);
  });

  it("is declined for a list built into a variable first, as the compile said", async () => {
    const text = `${SHOTS}const clips = SHOTS.map((shot) => <video id="clip" src={shot.src} />);
export default () => <scene id="scene"><sequence id="row">{clips}</sequence></scene>;
`;
    await write(text);
    expect(mapDecline((await compiledStamps(text)).clip!)).toBe("placement");

    const result = await applyEdits({ dir, strict: true }, [unroll(text, rendered((index) => ({ src: SHOT_PROPS[index]!.src })))]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "unsupported" } });
    expect(await read()).toBe(text);
  });

  // Code is the item's in each copy, and the canvas cannot send it; an older canvas did not say which props it left out.
  it.each<[string, string[] | undefined]>([
    ["that the canvas could not send", ["draw"]],
    ["that a canvas which did not say what it left out has no value for", undefined],
  ])("is declined for an attribute that leans on the item and %s", async (_, unsent) => {
    const list = `{SHOTS.map((shot) => <video id="clip" src={shot.src} draw={() => shot.end} />)}`;
    await write(project(list));
    expect(mapDecline((await compiledStamps(project(list))).clip!)).toBeUndefined();
    const sent = rendered((index) => ({ src: SHOT_PROPS[index]!.src }));
    const iterations = unsent ? saying(sent, unsent) : sent;

    const result = await applyEdits({ dir, strict: true }, [unroll(project(list), iterations)]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "unsupported" } });
    expect(await read()).toBe(project(list));
  });

  it("declines a <For> in a .map rather than writing one item's into every item", async () => {
    const list = `{[SHOTS].map((row) => <group id="lane"><For each={row}>{(shot) => <video id="clip" src={shot.src} />}</For></group>)}`;
    const text = project(list, `import { For } from "solid-js";\n${SHOTS}`);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [unroll(text, rendered((index) => ({ src: SHOT_PROPS[index]!.src })))]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "unsupported" } });
    expect(await read()).toBe(text);
  });

  it("declines a <For> in a <For>, even in a .map the canvas saw render once", async () => {
    const list = `{[[SHOTS]].map((rows) => <group id="lane"><For each={rows}>{(row) => <group id="row"><For each={row}>{(shot) => <video id="clip" src={shot.src} />}</For></group>}</For></group>)}`;
    const text = project(list, `import { For } from "solid-js";\n${SHOTS}`);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [{ ...unroll(text, rendered((index) => ({ src: SHOT_PROPS[index]!.src }))), once: true }]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "unsupported" } });
    expect(await read()).toBe(text);
  });
});

describe("a <For> in a .map the canvas saw render once", () => {
  it("is spelled out where it is, in the list's callback, which goes on reading its own item", async () => {
    const list = `{[{ x: 40, shots: SHOTS }].map((lane) => <group id="lane" x={lane.x}><For each={lane.shots}>{(shot) => <video id="clip" x={lane.x} src={shot.src} />}</For></group>)}`;
    const text = project(list, `import { For } from "solid-js";\n${SHOTS}`);
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [{ ...unroll(text, rendered((index) => ({ x: 40, src: SHOT_PROPS[index]!.src }))), once: true }]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    expect(await read()).toBe(project([
      `{[{ x: 40, shots: SHOTS }].map((lane) => <group id="lane" x={lane.x}><video id="clip" x={lane.x} src="a.mp4" />`,
      `<video id="clip-2" x={lane.x} src="b.mp4" />`,
      `<video id="clip-3" x={lane.x} src="c.mp4" /></group>)}`,
    ].join("\n        "), `import { For } from "solid-js";\n${SHOTS}`));
  });
});

describe("a .map whose file changed", () => {
  it("is declined as stale when someone added an item since the canvas rendered it", async () => {
    const changed = project(MAP, SHOTS.replace("];", `  { src: "d.mp4", start: 12.367, end: 15, sourceIn: 0 },\n];`));
    await write(changed);

    const result = await applyEdits({ dir, strict: true }, [unroll(project(MAP))]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "stale" } });
    expect(await read()).toBe(changed);
  });

  it("is declined as stale when someone else wrote to it after the canvas's own write", async () => {
    const compiled = project(MAP);
    await write(compiled);
    const lineage = new WriteLineage();
    await applyEdits({ dir, strict: true, lineage }, [{ kind: "set", source: `${FILE}:title`, props: { end: 5 } }]);
    const changed = (await read()).replace(`"b.mp4"`, `"e.mp4"`);
    await write(changed);

    const result = await applyEdits({ dir, strict: true, lineage }, [unroll(compiled)]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "stale" } });
    expect(await read()).toBe(changed);
  });

  it("is declined as stale for a stamp that names no file", async () => {
    await write(project(MAP));

    const result = await applyEdits({ dir, strict: true }, [{ kind: "unroll", source: `${FILE}:clip`, loop: `${FILE}:3!callback`, iterations: rendered() }]);

    expect(result).toEqual({ skipped: [], declined: { [`${FILE}:clip`]: "stale" } });
    expect(await read()).toBe(project(MAP));
  });
});

describe("an edit to the element of a .map that renders it once", () => {
  it("is written to that element, as it always was", async () => {
    const text = project(MAP, `const SHOTS = [{ src: "a.mp4", start: 0, end: 3, sourceIn: 0 }];\n`);
    await write(text);

    const result: WriteResult = await applyEdits({ dir, strict: true }, [{ kind: "set", source: `${FILE}:clip`, props: { end: 2 } }]);

    expect(result).toEqual({ skipped: [] });
    expect(await read()).toBe(text.replace("end={shot.end}", "end={2}"));
  });
});
