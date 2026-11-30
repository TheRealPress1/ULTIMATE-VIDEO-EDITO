/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The shapes of a source edit and its outcome: the contract between the
// canvas (renderer) and the edit writer (main). Types only, with no Node
// imports, so the renderer's program can include it without Node's types.

import type { InspectValue, PropValue } from "@diffusionstudio/jsx";

export type { PropValue };

export interface SourceContext {
  /** Absolute path of the project folder. */
  dir: string;
  /**
   * Called with the project-relative path of every file about to be written
   * and the exact text it is about to hold, so that whatever is watching the
   * folder can tell the write apart from someone else's.
   */
  onWrite?: (file: string, text: string) => void;
  /** A transactional writer takes a complete plan instead of writing files here. */
  commit?: (files: { path: string; before: string; after: string }[], result: WriteResult) => Promise<void>;
  strict?: boolean;
  /**
   * What the canvas's earlier writes made of each file, for a write that is
   * the canvas's too: it is told what this one makes of them, and an unroll
   * holds the file against it (see `SourceUnroll.loop`). Without it, a file is
   * only the one a stamp names if nothing has written to it since.
   */
  lineage?: SourceLineage;
  /**
   * What the canvas's earlier writes spelled out of a `.map`, for a write that
   * is the canvas's too: it is told what this one spells out, and a reroll is
   * put back from it (see `SourceReroll`). Without it, nothing is put back.
   */
  spellings?: SourceSpellings;
}

/** See `WriteLineage` in `./loop-stamp`. Paths are absolute. */
export interface SourceLineage {
  note(path: string, before: string, after: string): void;
  descends(path: string, text: string, digest: string): boolean;
}

/**
 * A `.map` a write spelled out, as the writer needs it to put the list back:
 * what the file said in its place (the `{…}` with the call in it) and at what
 * indentation, what the unroll wrote there instead (from the first copy's
 * start to the last one's end), and a digest of the file as the write left it.
 */
export interface Spelling {
  text: string;
  indent: string;
  written: string;
  digest: string;
}

/** See `SpellLedger` in `./spell-ledger`. Paths are absolute; `source` is the unroll's. */
export interface SourceSpellings {
  note(path: string, source: string, spelling: Spelling): void;
  get(path: string, source: string): Spelling | undefined;
  forget(path: string, source: string): void;
}

/**
 * Overwrites props of the element named by `source` (a `SOURCE_ATTR` value),
 * and — for a `<text>` — what it says. `text` is its literal content, which is
 * its children rather than a prop and so arrives on its own; an element that
 * only says something new comes with no props at all.
 */
export interface SourceSet {
  kind: "set";
  source: string;
  props: Record<string, PropValue>;
  text?: string;
}

/**
 * Adds `<tag {...props} />` under the element named by `parent`, in front of
 * the child named by `before` or last. `source` is the pending name the canvas
 * knows the new element by; the write answers with the real one in `ids`.
 * A parent may itself be pending when it was inserted earlier in the same
 * write. `text`, when present, is the element's literal text content
 * (`<text>Hello</text>`); without it the element is written self-closing.
 */
export interface SourceInsert {
  kind: "insert";
  source: string;
  parent: string;
  tag: string;
  props: Record<string, PropValue>;
  before?: string;
  text?: string;
}

/**
 * Moves the element named by `source` under the one named by `parent`, in
 * front of the child named by `before` or last. The element travels as it was
 * written — its own text, re-indented for where it lands — so a move is the
 * one edit that does not touch what an element says, only where it says it.
 * Both ends must be in one file: an element cannot move into another module's
 * JSX any more than a project could have put it there.
 */
export interface SourceMove {
  kind: "move";
  source: string;
  parent: string;
  before?: string;
}

/**
 * Removes the element named by `source` from the file, and with it everything
 * it contains: its children are its text, and go the way a move takes them
 * along. Addressed like a move — an unnamed element is a position, and cutting
 * text renumbers positions, so the element is found before anything is cut.
 * One that an earlier remove in the same write already took along with an
 * element above it is removed, and is not skipped.
 */
export interface SourceRemove {
  kind: "remove";
  source: string;
}

/**
 * One iteration of a loop as the canvas rendered it: for every composition
 * element of the loop body, by its source, the props it came out with and (for
 * a `<text>`) its literal content — the values that were computed from the
 * item, spelled as literals. `pending` is the name the canvas already knows
 * that iteration's copy of the element by; the write answers with the real
 * one in `ids`. The first iteration keeps the body's own names, so it carries
 * none.
 *
 * `unsent` names the props it came out with that no file can spell (code, an
 * object of the runtime's), which `props` leaves out: an attribute that has
 * neither came out undefined for this item (an optional field), and its copy
 * is written without it. A canvas from before `unsent` sent none, and said
 * nothing either way; an attribute without a value there is not dropped.
 */
export type SourceIteration = Record<string, { props: Record<string, PropValue>; unsent?: string[]; text?: string; pending?: string }>;

/**
 * Replaces the `<For>`/`<Index>` around the element named by `source` with
 * one copy of its body per iteration, each spelling out what that iteration
 * rendered. Nothing that comes after this in the same write can address a
 * looped element (see `inLoop`): the loop is a recipe for elements, and a
 * change to one of them means writing them down first.
 *
 * `loop` is the stamp the compile gave the loop's elements (see `LOOP_ATTR`),
 * which carries a digest of the file the canvas was compiled from. A write
 * that finds the file changed by anyone but the canvas since (an agent added
 * a shot, anywhere the list is built; a restart replays an old journal)
 * would write over that change by spelling out what the canvas rendered
 * then, so the unroll is declined as stale instead (see `./loop-stamp`).
 */
export interface SourceUnroll {
  kind: "unroll";
  source: string;
  loop: string;
  iterations: SourceIteration[];
  /**
   * Set for a `<For>` in the callback of a `.map` that the canvas saw render
   * one item: the file's loop is rendered once, so it is spelled out where it
   * is, in that callback. Without it, such a loop is rendered once per item of
   * the list, and declined: one item's would be written for all of them.
   */
  once?: boolean;
}

/**
 * Puts back a `.map` a write of the canvas's spelled out (an undo of it): the
 * copies give way to the `{…}` they were written from, as the file had it. The
 * writer keeps what it spelled out (see `SourceSpellings`); the canvas names
 * the list by the unroll's `source` and the copies by what it calls each
 * item's element now, in order (`copies`), since an undo can have put one back
 * under a new name.
 *
 * Declined, with the file left as it is, unless the copies are still side by
 * side and still say what the unroll wrote, and nobody but the canvas has
 * written to the file since: the list would otherwise render something other
 * than what the canvas shows. `views` are the attributes a copy may have taken
 * since without saying anything new about what it is (the selection), which
 * that comparison leaves out.
 */
export interface SourceReroll {
  kind: "reroll";
  source: string;
  copies: string[];
  views: string[];
}

/**
 * Overwrites the initializer of an `@inspect`-annotated top-level const (see
 * @diffusionstudio/jsx's inspect). Addressed by file and variable name — a
 * const's name is unique in its module, so no id is needed — and only written
 * when the declaration still carries the annotation and holds a literal: an
 * initializer someone rewrote into an expression is theirs again.
 */
export interface SourceVariable {
  kind: "variable";
  file: string;
  name: string;
  value: InspectValue;
}

export type SourceEdit = SourceSet | SourceInsert | SourceMove | SourceRemove | SourceUnroll | SourceReroll | SourceVariable;

/**
 * Why a write would not spell a loop out: the loop is no longer the one the
 * canvas rendered (`stale`), or it is one the source cannot be asked to spell
 * out (`unsupported`: a callback that computes its element, a component in
 * the body, a loop within a loop).
 */
export type UnrollDecline = "stale" | "unsupported";

/** What the project compiles to, or why it would not. */
export type CompileResult =
  { ok: true; code: string } | { ok: false; error: string };

/**
 * What a write would come to, without its being made (see `planWrite`): the
 * result it would answer with, the project compiled as the write would leave
 * it (`code`) and as its files are now (`current`), or why one of those
 * compiles failed (`error`). None when the write would fail or change
 * nothing.
 */
export interface WritePlan {
  result: WriteResult;
  code?: string;
  current?: string;
  error?: string;
}

export interface WriteResult {
  /** Sources that could not be written, as `id` or `id (prop)`. */
  skipped: string[];
  /**
   * Elements that earned a name in this write, as `old source id -> new one`.
   * The canvas re-stamps its entities with these, so identity does not have to
   * wait for a recompile.
   */
  ids?: Record<string, string>;
  /**
   * The loops this write unrolled, by the `source` of the `SourceUnroll` that
   * asked. An unroll not listed here was declined, and the canvas takes its
   * loop back (see the edit writer).
   */
  unrolled?: string[];
  /**
   * The unrolls this write declined, by the same `source`, and why. A decline
   * is not a failed write, not even a strict one: the loop stays as the file
   * has it, what was addressed to the elements it rendered goes with it — they
   * have no element of their own to land on — and everything else is written.
   * Nothing of it is worth asking for again, so it is not `skipped`.
   */
  declined?: Record<string, UnrollDecline>;
  /**
   * The lists this write put back, by the `source` of the `SourceReroll` that
   * asked. One not listed here was declined: the file keeps the copies, and the
   * canvas, which gave its items back to the list already, is put up again from
   * the file. Not `skipped`, for the same reason as a declined unroll.
   */
  rerolled?: string[];
  error?: string;
}
