/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { join } from "node:path";
import { frameRateValue, parseFrameRate } from "@diffusionstudio/jsx";

/** The two reads the rate takes, synchronous: a tool call's times are parsed before its handler runs. */
export type PackageFiles = {
  /** Size and modification time, or null when the file is not there. */
  stat(path: string): { mtimeMs: number; size: number } | null;
  read(path: string): string;
};

/**
 * The frame rate of the project at a folder, as its package.json sets it
 * (`diffusion.frameRate`), for counting "45f" in a tool call the way the
 * project's JSX counts it. Undefined when the project sets none, sets
 * something that is not a rate, or its package.json cannot be read: the
 * call then counts at 30, as the project plays.
 *
 * The file is read again only when it changed, since every call that takes
 * a time asks.
 */
export function projectFrameRateReader(files: PackageFiles): (dir: string) => number | undefined {
  let cached: { path: string; mtimeMs: number; size: number; fps: number | undefined } | undefined;

  return (dir) => {
    const path = join(dir, "package.json");
    let stat: ReturnType<PackageFiles["stat"]>;
    try {
      stat = files.stat(path);
    } catch {
      stat = null;
    }
    if (!stat) return undefined;
    if (cached && cached.path === path && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.fps;

    let fps: number | undefined;
    try {
      const pkg: unknown = JSON.parse(files.read(path));
      const config = isRecord(pkg) && isRecord(pkg.diffusion) ? pkg.diffusion : undefined;
      const rate = parseFrameRate(config?.frameRate);
      fps = rate && frameRateValue(rate);
    } catch {
      fps = undefined;
    }
    cached = { path, mtimeMs: stat.mtimeMs, size: stat.size, fps };
    return fps;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
