/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { Time, countToolFramesAt } from "@diffusionstudio/dapi";
import { projectFrameRateReader } from "./project-frame-rate";

import type { PackageFiles } from "./project-frame-rate";

const root = mkdtempSync(join(tmpdir(), "eclipse-frame-rate-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => countToolFramesAt(() => undefined));

const disk: PackageFiles = {
  stat: (path) => statSync(path, { throwIfNoEntry: false }) ?? null,
  read: (path) => readFileSync(path, "utf8"),
};

/** A project folder whose package.json holds `pkg`, or none when `pkg` is undefined. */
function project(name: string, pkg?: unknown): string {
  const dir = mkdtempSync(join(root, `${name}-`));
  if (pkg !== undefined) writeFileSync(join(dir, "package.json"), typeof pkg === "string" ? pkg : JSON.stringify(pkg));
  return dir;
}

describe("the open project's frame rate in main", () => {
  it("reads diffusion.frameRate the way the editor does", () => {
    const rate = projectFrameRateReader(disk);
    expect(rate(project("ntsc", { name: "a", diffusion: { frameRate: "24000/1001" } }))).toBe(24000 / 1001);
    expect(rate(project("whole", { diffusion: { frameRate: 25 } }))).toBe(25);
    expect(rate(project("decimal", { diffusion: { frameRate: "29.97" } }))).toBe(30000 / 1001);
  });

  it("has no rate to give for a project that sets none, or sets what is not one", () => {
    const rate = projectFrameRateReader(disk);
    for (const [name, pkg] of [
      ["none", { name: "a", diffusion: { export: {} } }],
      ["bare", { name: "a" }],
      ["inverted", { diffusion: { frameRate: "1001/30000" } }],
      ["typo", { diffusion: { frameRate: "fast" } }],
      ["broken", "{ not json"],
      ["missing", undefined],
    ] as const) {
      expect(rate(project(name, pkg)), name).toBeUndefined();
    }
  });

  it("reads the file again only when it changed", () => {
    let reads = 0;
    let stat = { mtimeMs: 1, size: 10 };
    let text = JSON.stringify({ diffusion: { frameRate: 24 } });
    const rate = projectFrameRateReader({ stat: () => stat, read: () => (reads++, text) });

    expect(rate("/project")).toBe(24);
    expect(rate("/project")).toBe(24);
    expect(reads).toBe(1);

    text = JSON.stringify({ diffusion: { frameRate: 60 } });
    stat = { mtimeMs: 2, size: 10 };
    expect(rate("/project")).toBe(60);
    expect(reads).toBe(2);
  });

  it("makes a tool call count its frames at that rate, and at 30 with none", () => {
    const rate = projectFrameRateReader(disk);
    let open: string | null = project("film", { diffusion: { frameRate: 24 } });
    countToolFramesAt(() => (open ? rate(open) : undefined));
    expect(Time.parse("48f")).toBe(2);

    open = project("plain", { name: "plain" });
    expect(Time.parse("45f")).toBe(1.5);
    open = null;
    expect(Time.parse("45f")).toBe(1.5);
  });
});
