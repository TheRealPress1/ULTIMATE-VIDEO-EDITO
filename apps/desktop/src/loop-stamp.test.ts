/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A loop stamp names the file the canvas was compiled from, and the canvas's
// own writes change that file without a compile. The lineage is what tells
// those writes from anyone else's when an unroll arrives.

import { describe, expect, it } from "vitest";

import { WriteLineage, fileDigest } from "./loop-stamp";

const PATH = "/project/index.tsx";

describe("what the canvas's writes made of a file", () => {
  it("vouches for the compiled text, and for what the canvas's writes made of it, an undo back included", () => {
    const lineage = new WriteLineage();
    expect(lineage.descends(PATH, "compiled", fileDigest("compiled"))).toBe(true);

    lineage.note(PATH, "compiled", "moved");
    lineage.note(PATH, "moved", "trimmed");
    lineage.note(PATH, "trimmed", "moved");

    for (const text of ["moved", "trimmed"]) expect(lineage.descends(PATH, text, fileDigest("compiled"))).toBe(true);
    // A mount of one of those is a stamp of its own, which the next write leads back to as well.
    lineage.note(PATH, "moved", "retitled");
    expect(lineage.descends(PATH, "retitled", fileDigest("moved"))).toBe(true);
  });

  it("does not vouch for a text someone else wrote, nor for the same text in another file, and stops on a chain that comes back on itself", () => {
    const lineage = new WriteLineage();
    lineage.note(PATH, "compiled", "moved");
    lineage.note(PATH, "moved", "compiled");

    expect(lineage.descends(PATH, "an agent's", fileDigest("compiled"))).toBe(false);
    expect(lineage.descends("/project/scene.tsx", "moved", fileDigest("compiled"))).toBe(false);
    expect(lineage.descends(PATH, "moved", fileDigest("never compiled"))).toBe(false);
  });

  it("forgets the oldest writes past its limit, which only makes their stamps stale", () => {
    const lineage = new WriteLineage(2);
    lineage.note(PATH, "compiled", "one");
    lineage.note(PATH, "one", "two");
    lineage.note(PATH, "two", "three");

    expect(lineage.descends(PATH, "three", fileDigest("one"))).toBe(true);
    expect(lineage.descends(PATH, "three", fileDigest("compiled"))).toBe(false);
  });
});
