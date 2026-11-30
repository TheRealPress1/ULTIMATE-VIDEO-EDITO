/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the canvas's writes spelled out of a `.map`, kept so an undo can put
// the list back (see `SourceReroll`). The `{…}` the copies took the place of
// is in no file any more, and the canvas never had it: it renders the list,
// it does not read it. So the writer keeps it, beside what it wrote in its
// place and the file it left, which is what an undo is held against.
//
// Kept in memory and bounded, like the write lineage: a restart forgets it,
// and so does the canvas's history, which is the only thing that asks.

import type { SourceSpellings, Spelling } from "./edit-types";

export class SpellLedger implements SourceSpellings {
  // By file and the unroll's source, oldest first.
  private readonly spellings = new Map<string, Spelling>();
  private readonly limit: number;

  public constructor(limit = 256) {
    this.limit = limit;
  }

  public note(path: string, source: string, spelling: Spelling): void {
    const key = `${path}\n${source}`;
    // Re-inserted, so what goes first past the limit is what was spelled out longest ago.
    this.spellings.delete(key);
    this.spellings.set(key, spelling);
    for (const oldest of this.spellings.keys()) {
      if (this.spellings.size <= this.limit) break;
      this.spellings.delete(oldest);
    }
  }

  public get(path: string, source: string): Spelling | undefined {
    return this.spellings.get(`${path}\n${source}`);
  }

  public forget(path: string, source: string): void {
    this.spellings.delete(`${path}\n${source}`);
  }
}
