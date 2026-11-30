/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Before every compile the stamp names each element that has no name, and the
// compile then traces every entity back to that name. An `id` written as an
// expression (`id={`clip-${i}`}`, the natural way to ask for one id per item)
// names nothing: the compile drops it unread. The stamp and the compile must
// agree on that, or the element is named afresh at every compile and nothing
// written to it ever reaches it.

import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { transformAsync } from "@babel/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyEdits, stampProject } from "./edit";
import { fileDigest, formatLoop } from "./loop-stamp";
import { sourcePlugin } from "./source";

const FILE = "index.tsx";

let dir: string;
const write = (text: string): Promise<void> => writeFile(join(dir, FILE), text);
const read = (): Promise<string> => readFile(join(dir, FILE), "utf8");
const literalIds = (text: string): string[] => [...text.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!);

/** The stamps the compile gives the file's elements, in document order. */
const compiledSources = async (text: string): Promise<string[]> => {
  const compiled = await transformAsync(text, {
    filename: FILE,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
    plugins: [[sourcePlugin, { file: FILE }]],
  });
  return [...compiled!.code!.matchAll(/__source="([^"]+)"/g)].map((match) => match[1]!);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "edit-stamp-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("an element whose id is an expression", () => {
  const MAPPED = `const SHOTS = ["a.mp4", "b.mp4"];
export default () => <scene id="scene">{SHOTS.map((src, i) => <video id={\`clip-\${i}\`} src={src} />)}</scene>;
`;

  it("is named once, not at every compile", async () => {
    await write(MAPPED);

    await stampProject({ dir });
    const once = await read();
    await stampProject({ dir });
    await stampProject({ dir });

    expect(await read()).toBe(once);
    // The scene's id, and one for the video beside the expression, which stays as the author wrote it.
    expect(literalIds(once)).toHaveLength(2);
    expect(once).toContain("id={`clip-${i}`}");
  });

  it("is addressed by the name the compile gives it", async () => {
    await write(`const NAME = "intro";
export default () => <scene id="scene"><video id={NAME} src="a.mp4" start={0} end={4} /></scene>;
`);
    await stampProject({ dir });
    const [, video] = await compiledSources(await read());
    expect(video).toMatch(/^index\.tsx:[a-z0-9]{6}$/);

    const result = await applyEdits({ dir, strict: true }, [{ kind: "set", source: video!, props: { end: 6 } }]);

    expect(result).toEqual({ skipped: [] });
    expect(await read()).toContain(`<video id={NAME} src="a.mp4" start={0} end={6} id="${video!.slice(`${FILE}:`.length)}" />`);
  });

  it("left with several names by earlier builds, is addressed by the last, the one the compile reads", async () => {
    const text = `export default () => <scene id="scene"><video id={\`clip-\${1}\`} id="oldone" id="newone" src="a.mp4" end={4} /></scene>;
`;
    await write(text);

    await stampProject({ dir });
    expect(await read()).toBe(text);
    expect(await compiledSources(text)).toEqual([`${FILE}:scene`, `${FILE}:newone`]);

    const result = await applyEdits({ dir, strict: true }, [{ kind: "set", source: `${FILE}:newone`, props: { end: 6 } }]);

    expect(result).toEqual({ skipped: [] });
    expect(await read()).toContain(`id="newone" src="a.mp4" end={6} />`);
  });

  it("is not carried into the copies a <For> is spelled out as, which keep only their own names", async () => {
    const loop = `<For each={SHOTS}>{(src, i) => <video id={\`clip-\${i()}\`} id="clip" src={src} />}</For>`;
    const text = `import { For } from "solid-js";
const SHOTS = ["a.mp4", "b.mp4"];
export default () => <scene id="scene">${loop}</scene>;
`;
    await write(text);

    const result = await applyEdits({ dir, strict: true }, [{
      kind: "unroll",
      source: `${FILE}:clip`,
      loop: formatLoop(FILE, 1, fileDigest(text)),
      iterations: [
        { [`${FILE}:clip`]: { props: { src: "a.mp4" } } },
        { [`${FILE}:clip`]: { props: { src: "b.mp4" }, pending: "pending#1" } },
      ],
    }]);

    expect(result.unrolled).toEqual([`${FILE}:clip`]);
    const second = result.ids!["pending#1"]!.slice(`${FILE}:`.length);
    expect(await read()).toContain(`<scene id="scene"><video id="clip" src="a.mp4" />\n<video id="${second}" src="b.mp4" /></scene>`);
  });
});
