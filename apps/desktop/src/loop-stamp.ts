/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The stamp the compile gives every element a `<For>`/`<Index>` renders (see
// LOOP_ATTR in @diffusionstudio/jsx), and what the edit writer holds it
// against before it spells that loop out. The canvas carries the stamp from
// one to the other without reading it: the compile reads the loop off the
// file it compiles, the writer off the file it is about to write, and an
// unroll is only theirs to agree on.

import { createHash } from "node:crypto";

import { formatSource } from "@diffusionstudio/jsx";

/**
 * A digest of a loop's text, its indentation aside: moving the element that
 * holds a loop re-indents the loop's lines with it (see `reindent` in
 * `./edit`), and that changes nothing the loop renders.
 */
export function loopDigest(text: string): string {
  return createHash("sha256").update(text.replace(/\n[ \t]*/g, "\n")).digest("hex").slice(0, 16);
}

/** `<file>:<position of the loop>#<digest of its text>`: where the loop was, and what it said. */
export const formatLoop = (file: string, position: number, text: string): string =>
  `${formatSource(file, position)}#${loopDigest(text)}`;

/**
 * The digest a loop stamp carries, or undefined for a stamp that carries none
 * — one a build from before stamps had digests made, which says nothing about
 * what the loop was.
 */
export function digestOf(stamp: unknown): string | undefined {
  if (typeof stamp !== "string") return undefined;
  const at = stamp.lastIndexOf("#");
  return at === -1 ? undefined : stamp.slice(at + 1) || undefined;
}
