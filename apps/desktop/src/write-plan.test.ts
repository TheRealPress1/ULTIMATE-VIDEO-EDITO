/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The canvas's dry run: what a write would make of the files, compiled as it
// would leave them, with nothing on disk changed and nothing noted that a
// later write could take for the canvas's own.

import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyEdits } from "./edit";
import { WriteLineage, fileDigest, formatLoop } from "./loop-stamp";
import { planWrite } from "./write-plan";

import type { SourceEdit } from "./edit";

const FILE = "index.tsx";
const TEXT = `const SHOTS = [{ src: "a.mp4" }, { src: "b.mp4" }];
export default () => <scene id="scene"><sequence id="row">{SHOTS.map((shot) => <video id="clip" src={shot.src} />)}</sequence></scene>;
`;
const UNROLL: SourceEdit = {
  kind: "unroll",
  source: `${FILE}:clip`,
  loop: formatLoop(FILE, 2, fileDigest(TEXT)),
  iterations: [
    { [`${FILE}:clip`]: { props: { src: "a.mp4" } } },
    { [`${FILE}:clip`]: { props: { src: "b.mp4" }, pending: "pending#1" } },
  ],
};

let dir: string;
const read = (): Promise<string> => readFile(join(dir, FILE), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "write-plan-"));
  await writeFile(join(dir, FILE), TEXT);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("a planned write", () => {
  it("compiles the files as the write would leave them, and the project as it is, and writes nothing", async () => {
    const compile = vi.fn(async (texts: ReadonlyMap<string, string>) => ({ ok: true as const, code: `compiled ${texts.get(FILE)?.length ?? "from disk"}` }));
    const onWrite = vi.fn();

    const plan = await planWrite({ dir, onWrite }, [UNROLL], compile);

    expect(plan.result).toEqual({ skipped: [], ids: { "pending#1": `${FILE}:clip-2` }, unrolled: [`${FILE}:clip`] });
    expect(compile).toHaveBeenCalledTimes(2);
    const texts = compile.mock.calls[0]![0];
    expect([...texts.keys()]).toEqual([FILE]);
    expect(texts.get(FILE)).toContain(`<video id="clip-2" src="b.mp4" />`);
    expect(plan.code).toBe(`compiled ${texts.get(FILE)!.length}`);
    // What every file says now, another one the list may come from included.
    expect([...compile.mock.calls[1]![0].keys()]).toEqual([]);
    expect(plan.current).toBe("compiled from disk");
    expect(await read()).toBe(TEXT);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("is held against the canvas's writes without becoming one of them", async () => {
    const lineage = new WriteLineage();
    await applyEdits({ dir, strict: true, lineage }, [{ kind: "set", source: `${FILE}:row`, props: { name: "A" } }]);
    let planned = "";

    const plan = await planWrite({ dir, lineage }, [UNROLL], async (texts) => {
      planned = texts.get(FILE) ?? planned;
      return { ok: true, code: "" };
    });

    expect(plan.result.unrolled).toEqual([`${FILE}:clip`]);
    // Noted as the canvas's write, the text it planned would pass for one the
    // canvas left, whoever then wrote it into the file.
    expect(lineage.descends(join(dir, FILE), planned, fileDigest(TEXT))).toBe(false);
  });

  it("compiles nothing when the write would decline or fail", async () => {
    const compile = vi.fn(async () => ({ ok: true as const, code: "" }));
    await writeFile(join(dir, FILE), TEXT.replace(`"b.mp4"`, `"e.mp4"`));

    const declined = await planWrite({ dir }, [UNROLL], compile);
    const failed = await planWrite({ dir }, [{ kind: "set", source: `${FILE}:ghost`, props: { x: 1 } }], compile);

    expect(declined).toEqual({ result: { skipped: [], declined: { [`${FILE}:clip`]: "stale" } } });
    expect(failed.result.error).toBeDefined();
    expect(failed.code).toBeUndefined();
    expect(compile).not.toHaveBeenCalled();
  });

  it.each([
    ["the file it would leave", (texts: ReadonlyMap<string, string>) => texts.size > 0],
    ["the project as it is", (texts: ReadonlyMap<string, string>) => texts.size === 0],
  ])("says why %s does not compile", async (_, failing) => {
    const plan = await planWrite({ dir }, [UNROLL], async (texts) => (failing(texts) ? { ok: false, error: "Unexpected token" } : { ok: true, code: "" }));

    expect(plan.result.unrolled).toEqual([`${FILE}:clip`]);
    expect(plan.code).toBeUndefined();
    expect(plan.current).toBeUndefined();
    expect(plan.error).toBe("Unexpected token");
  });
});
