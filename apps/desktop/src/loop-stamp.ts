/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The stamp the compile gives every element a `<For>`/`<Index>` renders (see
// LOOP_ATTR in @diffusionstudio/jsx), and what the edit writer holds it
// against before it spells that loop out. The canvas carries the stamp from
// one to the other without reading it: the compile reads the file it
// compiles, the writer the file it is about to write, and an unroll is only
// theirs to agree on.
//
// What a loop renders is not in the loop's text alone. Its list can be built
// anywhere in the file (`const clips = kept.map(...)`, a component's props, a
// helper), and so can any value its body reads; the unroll writes all of it
// down as the canvas rendered it. So the stamp names the whole file the canvas
// was compiled from, and the writer spells a loop out only over that file, or
// over what the canvas's own writes have made of it since.

import { createHash } from "node:crypto";

import { formatSource } from "@diffusionstudio/jsx";

/** A digest of a file's text: which text a stamp was compiled from. */
export function fileDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** `<file>:<position of the loop>#<digest of the file>`: where the loop was, and the file it was compiled from. */
export const formatLoop = (file: string, position: number, digest: string): string =>
  `${formatSource(file, position)}#${digest}`;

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

/**
 * What the canvas's own writes made of each file. A write is the file catching
 * up with an edit the canvas already shows, and nothing is compiled after it,
 * so the stamps the canvas holds keep naming the file as it was compiled. Each
 * write links the text it left to the text it was made over: a file that
 * leads back that way to the text a stamp names differs from it only by what
 * the canvas did itself. Anyone else's write breaks the chain, and so does a
 * restart, which forgets it — an unroll from before either is stale.
 *
 * Kept in memory and bounded: a chain cut short only makes an old stamp stale.
 */
export class WriteLineage {
  // By file and text: the texts the canvas's writes left it in were made over.
  // More than one when an undo comes back to a text by another way.
  private readonly parents = new Map<string, Set<string>>();
  private readonly limit: number;

  public constructor(limit = 4096) {
    this.limit = limit;
  }

  /** `after` is what the canvas's write made of `before`, in the file at the absolute `path`. */
  public note(path: string, before: string, after: string): void {
    const key = `${path}#${fileDigest(after)}`;
    const parents = this.parents.get(key) ?? new Set<string>();
    parents.add(fileDigest(before));
    // Re-inserted, so what goes first past the limit is what was written longest ago.
    this.parents.delete(key);
    this.parents.set(key, parents);
    for (const oldest of this.parents.keys()) {
      if (this.parents.size <= this.limit) break;
      this.parents.delete(oldest);
    }
  }

  /** Whether `text`, in the file at `path`, is the text `digest` names or what the canvas's writes made of it. */
  public descends(path: string, text: string, digest: string): boolean {
    const seen = new Set<string>();
    const next = [fileDigest(text)];
    for (let at = next.pop(); at !== undefined; at = next.pop()) {
      if (at === digest) return true;
      // An undo leads back to a text the walk has been through already.
      if (seen.has(at)) continue;
      seen.add(at);
      next.push(...(this.parents.get(`${path}#${at}`) ?? []));
    }
    return false;
  }
}
