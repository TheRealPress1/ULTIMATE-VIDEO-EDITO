/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A write, without the writing: what a batch of edits would make of a
// project's files, and what the project would compile to then. The canvas
// asks before an edit it cannot take back by itself (spelling a list out
// changes the file's structure, not just a value), so it can hold the result
// against what it shows and write only what renders the same.

import { applyEdits } from "./edit";

import type { CompileResult, SourceContext, SourceEdit, WritePlan } from "./edit-types";

/**
 * Plans `edits` against the project `context` names, as a strict write would
 * make them, and compiles the files the plan changes as the plan has them
 * (`compile`, given the new texts by project-relative path; nothing on disk
 * changes). The project is compiled as it is too, with no texts: a stamp
 * holds a write against the file it was compiled from, but what that file
 * renders can come from any file of the project (a list imported from
 * another), and the canvas has to know the project still renders what it
 * shows before it trusts the plan. The lineage is only read: a text no write
 * left in the file vouches for nothing (see `WriteLineage`). So is what the
 * canvas's writes spelled out (see `SpellLedger`): nothing was, here.
 */
export async function planWrite(
  context: SourceContext,
  edits: SourceEdit[],
  compile: (texts: ReadonlyMap<string, string>) => Promise<CompileResult>,
): Promise<WritePlan> {
  const texts = new Map<string, string>();
  const { lineage, spellings } = context;
  const result = await applyEdits({
    ...context,
    strict: true,
    ...(lineage ? { lineage: { note: () => {}, descends: (path, text, digest) => lineage.descends(path, text, digest) } } : {}),
    ...(spellings ? { spellings: { note: () => {}, forget: () => {}, get: (path, source) => spellings.get(path, source) } } : {}),
    onWrite: undefined,
    commit: async (files) => {
      for (const { path, after } of files) texts.set(path, after);
    },
  }, edits);
  if (result.error || !texts.size) return { result };

  const [planned, current] = await Promise.all([compile(texts), compile(new Map())]);
  if (!planned.ok) return { result, error: planned.error };
  if (!current.ok) return { result, error: current.error };
  return { result, code: planned.code, current: current.code };
}
