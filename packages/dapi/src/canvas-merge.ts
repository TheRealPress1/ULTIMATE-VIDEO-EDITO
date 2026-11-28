/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Changes to a canvas as data. The Canvas page and agents both write
// canvas.json whole, so the app never overwrites a file it has not read:
// a save that finds the file changed merges the two versions (merge3) and
// tries again, and what an agent changed becomes one undo step. The page's
// history keeps patches rather than snapshots, and undo applies a patch's
// inverse only where nothing changed since (rebasePatchInverse), so undoing
// your own move never clobbers the note an agent edited in the meantime.
//
// Items are matched by id (parseCanvas makes ids unique) and compared field
// by field as JSON values; a field that is absent and one that is undefined
// are the same. Every function returns new objects and leaves its inputs
// alone; an unchanged item may be shared with the input. Pure: no clock.

import { CANVAS_VERSION } from "./canvas";

import type { CanvasFile, CanvasItem } from "./canvas";

/** One field's change; `undefined` is a field that is absent (JSON has no undefined). */
export type CanvasFieldChange = { before: unknown; after: unknown };

/** The fields of one item that changed, by field name; never `id`. */
export type CanvasItemChange = { id: string; fields: Record<string, CanvasFieldChange> };

/**
 * A change from one canvas to another.
 * - `added`/`removed`: whole items (removed ones as they were, so the change
 *   can be inverted).
 * - `changed`: per-item field changes, `type` included.
 * - `order`: every id in z-order before and after, whenever the sequence of
 *   ids changed at all (an add or a removal changes it too).
 * - `top`: top-level fields other than `items` (unknown ones, kept as data).
 */
export type CanvasPatch = {
  added: CanvasItem[];
  removed: CanvasItem[];
  changed: CanvasItemChange[];
  order?: { before: string[]; after: string[] };
  top?: Record<string, CanvasFieldChange>;
};

// Fields that mean one thing together: a position, a size, a subclip. A
// merge takes each group from one side and an undo reverts a group whole, so
// a horizontal drag merged with someone else's vertical one never lands an
// item where nobody put it.
const GROUPS: readonly (readonly string[])[] = [["x", "y"], ["w", "h"], ["in", "out"]];
const groupOf = (key: string): readonly string[] => GROUPS.find((group) => group.includes(key)) ?? [key];

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => value as Fields;

/** Equality of JSON values; a key holding undefined counts as absent. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => equal(value, b[index]));
  }
  const left = fieldsOf(a);
  const right = fieldsOf(b);
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  if (keys.length !== Object.keys(right).filter((key) => right[key] !== undefined).length) return false;
  return keys.every((key) => equal(left[key], right[key]));
}

/**
 * A plain deep copy of a JSON value. Reads through property access, so it
 * also copies a Solid store proxy into plain data (structuredClone would not).
 */
function clone<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((entry) => clone(entry)) as T;
  const out: Fields = {};
  for (const key of Object.keys(value)) {
    const entry = fieldsOf(value)[key];
    if (key !== "__proto__" && entry !== undefined) out[key] = clone(entry);
  }
  return out as T;
}

const byId = (items: readonly CanvasItem[]): Map<string, CanvasItem> => new Map(items.map((item) => [item.id, item]));
const idsOf = (items: readonly CanvasItem[]): string[] => items.map((item) => item.id);
const sameSequence = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

/** The canvas's top-level fields other than `items`. */
function topOf(canvas: CanvasFile): Fields {
  const out: Fields = {};
  for (const key of Object.keys(canvas)) if (key !== "items") out[key] = fieldsOf(canvas)[key];
  return out;
}

/** Field changes from `a` to `b` (ignoring `skip`), or null when there are none. */
function fieldChanges(a: Fields, b: Fields, skip: string): Record<string, CanvasFieldChange> | null {
  const changes: Record<string, CanvasFieldChange> = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === skip || key === "__proto__" || equal(a[key], b[key])) continue;
    changes[key] = { before: clone(a[key]), after: clone(b[key]) };
  }
  return Object.keys(changes).length ? changes : null;
}

function withFields<T extends object>(target: T, fields: Record<string, CanvasFieldChange>): T {
  const out = { ...target } as Fields;
  for (const [key, change] of Object.entries(fields)) {
    if (key === "id" || key === "__proto__") continue;
    if (change.after === undefined) delete out[key];
    else out[key] = clone(change.after);
  }
  return out as T;
}

/**
 * `items` in the z-order `order` gives. An item the order does not mention
 * (one made after the order was taken) stays just above the item that is
 * below it in `items`, or at the bottom when nothing is.
 */
function arrange<T extends { id: string }>(items: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  const known = items.filter((item) => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  if (known.length === items.length) return known;
  const above = new Map<string | null, T[]>();
  let anchor: string | null = null;
  for (const item of items) {
    if (rank.has(item.id)) {
      anchor = item.id;
      continue;
    }
    above.set(anchor, [...(above.get(anchor) ?? []), item]);
  }
  const out = [...(above.get(null) ?? [])];
  for (const item of known) out.push(item, ...(above.get(item.id) ?? []));
  return out;
}

export const emptyPatch = (): CanvasPatch => ({ added: [], removed: [], changed: [] });

export function isEmptyPatch(patch: CanvasPatch): boolean {
  return !patch.added.length && !patch.removed.length && !patch.changed.length && !patch.order && !(patch.top && Object.keys(patch.top).length);
}

/** The patch that turns `a` into `b`: applyPatch(a, diffCanvas(a, b)) equals `b`. */
export function diffCanvas(a: CanvasFile, b: CanvasFile): CanvasPatch {
  const before = byId(a.items);
  const after = byId(b.items);
  const patch = emptyPatch();
  for (const item of a.items) if (!after.has(item.id)) patch.removed.push(clone(item));
  for (const item of b.items) {
    const old = before.get(item.id);
    if (!old) {
      patch.added.push(clone(item));
      continue;
    }
    const fields = fieldChanges(fieldsOf(old), fieldsOf(item), "id");
    if (fields) patch.changed.push({ id: item.id, fields });
  }
  const aIds = idsOf(a.items);
  const bIds = idsOf(b.items);
  if (!sameSequence(aIds, bIds)) patch.order = { before: aIds, after: bIds };
  const top = fieldChanges(topOf(a), topOf(b), "items");
  if (top) patch.top = top;
  return patch;
}

/**
 * `canvas` with `patch` applied. Lenient, so a patch can meet a canvas that
 * moved on: a removal or change for an item that is not there is skipped, an
 * added item whose id is already there replaces it in place, and with no
 * `order` added items go on top. `order.after` then sets the z-order (see
 * arrange for items it does not mention).
 */
export function applyPatch(canvas: CanvasFile, patch: CanvasPatch): CanvasFile {
  const removed = new Set(patch.removed.map((item) => item.id));
  const changes = new Map(patch.changed.map((change) => [change.id, change.fields]));
  const added = byId(patch.added);
  let items: CanvasItem[] = [];
  for (const item of canvas.items) {
    if (removed.has(item.id)) continue;
    const replacement = added.get(item.id);
    if (replacement) {
      items.push(clone(replacement));
      added.delete(item.id);
      continue;
    }
    const fields = changes.get(item.id);
    items.push(fields ? withFields(item, fields) : item);
  }
  for (const item of added.values()) items.push(clone(item));
  if (patch.order) items = arrange(items, patch.order.after);
  const top = patch.top ? withFields(topOf(canvas), patch.top) : topOf(canvas);
  return { ...top, version: CANVAS_VERSION, items } as CanvasFile;
}

/** The patch that undoes `patch` on the canvas it produced. */
export function invertPatch(patch: CanvasPatch): CanvasPatch {
  const swap = (fields: Record<string, CanvasFieldChange>) =>
    Object.fromEntries(Object.entries(fields).map(([key, change]) => [key, { before: change.after, after: change.before }]));
  const inverse: CanvasPatch = {
    added: patch.removed,
    removed: patch.added,
    changed: patch.changed.map((change) => ({ id: change.id, fields: swap(change.fields) })),
  };
  if (patch.order) inverse.order = { before: patch.order.after, after: patch.order.before };
  if (patch.top) inverse.top = swap(patch.top);
  return clone(inverse);
}

/**
 * The part of `patch`'s inverse that still applies to `current`, as a patch
 * to apply to `current`: undo for a canvas that may have moved on since
 * `patch` was made (merged agent work, the user's own later edits).
 * - A changed field (a whole group: x/y, w/h, in/out) is reverted only while
 *   its current value is still the patch's `after`; a field changed since
 *   keeps the newer value. An item removed since is left removed.
 * - An item the patch added is removed only while it is exactly as the patch
 *   added it; one edited since stays (an edit beats a deletion, as in merge3).
 * - An item the patch removed comes back unless an item with its id is there.
 * - The z-order goes back to the patch's `before` only while nothing has
 *   reordered the patch's items since; otherwise the current order stays and
 *   restored items go back just above the item that was below them.
 * - A top-level field follows the same rule as an item's.
 *
 * The result is itself a patch from `current`, with true `before` values, so
 * rebasePatchInverse(result, later) is the redo.
 */
export function rebasePatchInverse(patch: CanvasPatch, current: CanvasFile): CanvasPatch {
  const now = byId(current.items);
  const result = emptyPatch();
  for (const item of patch.added) {
    const present = now.get(item.id);
    if (present && equal(present, item)) result.removed.push(clone(present));
  }
  for (const item of patch.removed) if (!now.has(item.id)) result.added.push(clone(item));

  const revert = (present: Fields, fields: Record<string, CanvasFieldChange>): Record<string, CanvasFieldChange> | null => {
    const out: Record<string, CanvasFieldChange> = {};
    const seen = new Set<string>();
    for (const key of Object.keys(fields)) {
      if (seen.has(key)) continue;
      const group = groupOf(key).filter((member) => member in fields);
      for (const member of group) seen.add(member);
      if (!group.every((member) => equal(present[member], fields[member].after))) continue;
      for (const member of group) out[member] = { before: clone(present[member]), after: clone(fields[member].before) };
    }
    return Object.keys(out).length ? out : null;
  };
  for (const change of patch.changed) {
    const present = now.get(change.id);
    const fields = present && revert(fieldsOf(present), change.fields);
    if (fields) result.changed.push({ id: change.id, fields });
  }
  if (patch.top) {
    const top = revert(topOf(current), patch.top);
    if (top) result.top = top;
  }

  const currentIds = idsOf(current.items);
  const draft = idsOf(applyPatch(current, result).items);
  let target = draft;
  if (patch.order) {
    const present = new Set(currentIds);
    const touched = new Set(patch.order.after);
    const untouched = sameSequence(currentIds.filter((id) => touched.has(id)), patch.order.after.filter((id) => present.has(id)));
    target = untouched
      ? arrange(draft.map((id) => ({ id })), patch.order.before).map((item) => item.id)
      : restoreBelow(draft, new Set(idsOf(result.added)), patch.order.before);
  }
  if (!sameSequence(currentIds, target)) result.order = { before: currentIds, after: target };
  return result;
}

/** `ids` with each of `restored` moved back above the item below it in `before` (the bottom when none is left). */
function restoreBelow(ids: readonly string[], restored: ReadonlySet<string>, before: readonly string[]): string[] {
  const out = ids.filter((id) => !restored.has(id));
  for (const id of before) {
    if (!restored.has(id)) continue;
    let index = before.indexOf(id) - 1;
    while (index >= 0 && !out.includes(before[index])) index--;
    out.splice(index < 0 ? 0 : out.indexOf(before[index]) + 1, 0, id);
  }
  return out;
}

/**
 * `mine` (the app's unsaved state) and `theirs` (what is on disk now), both
 * changed from `base` (the version both started from), merged item by item:
 * - Fields merge one by one (x/y, w/h and in/out as groups): a field only
 *   one side changed takes that side's value; a field both changed takes
 *   mine. An item whose type one side changed comes whole from that side.
 * - Modification beats deletion: an item one side removed and the other
 *   changed is kept, as changed. Removed on one side and untouched on the
 *   other, it goes.
 * - Items new on either side are kept (both new under one id: mine).
 * - Z-order: theirs' order, then the kept items theirs does not have in
 *   mine's order (mine's new items go on top). When only mine reordered
 *   items both had, mine's order leads instead and theirs' new items go on
 *   top, so a local "bring to front" survives an agent adding a note.
 * - Top-level fields merge like an item's.
 */
export function merge3(base: CanvasFile, mine: CanvasFile, theirs: CanvasFile): CanvasFile {
  const b = byId(base.items);
  const m = byId(mine.items);
  const t = byId(theirs.items);
  const kept = new Map<string, CanvasItem>();
  for (const id of new Set([...idsOf(theirs.items), ...idsOf(mine.items), ...idsOf(base.items)])) {
    const item = mergeItem(b.get(id), m.get(id), t.get(id));
    if (item) kept.set(id, item);
  }

  const [lead, other] = reordered(base, mine) && !reordered(base, theirs) ? [mine, theirs] : [theirs, mine];
  const order = idsOf(lead.items).filter((id) => kept.has(id));
  const placed = new Set(order);
  for (const id of idsOf(other.items)) if (kept.has(id) && !placed.has(id)) order.push(id);

  const top = mergeFields(topOf(base), topOf(mine), topOf(theirs), "items");
  return { ...top, version: CANVAS_VERSION, items: order.map((id) => kept.get(id)!) } as CanvasFile;
}

function mergeItem(base: CanvasItem | undefined, mine: CanvasItem | undefined, theirs: CanvasItem | undefined): CanvasItem | null {
  if (!base) return mine ?? theirs ?? null;
  if (!mine && !theirs) return null;
  if (!mine) return equal(theirs, base) ? null : theirs!;
  if (!theirs) return equal(mine, base) ? null : mine;
  if (equal(mine, base)) return theirs;
  if (equal(theirs, base)) return mine;
  if (mine.type !== theirs.type) return mine.type !== base.type ? mine : theirs;
  return { id: mine.id, ...mergeFields(fieldsOf(base), fieldsOf(mine), fieldsOf(theirs), "id") } as CanvasItem;
}

function mergeFields(base: Fields, mine: Fields, theirs: Fields, skip: string): Fields {
  const out: Fields = {};
  const done = new Set([skip, "__proto__"]);
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)])) {
    if (done.has(key)) continue;
    const group = groupOf(key);
    for (const member of group) done.add(member);
    const source = group.some((member) => !equal(mine[member], base[member])) ? mine : theirs;
    for (const member of group) if (source[member] !== undefined) out[member] = clone(source[member]);
  }
  return out;
}

/** Whether `other` has the items it shares with `base` in a different z-order. */
function reordered(base: CanvasFile, other: CanvasFile): boolean {
  const inOther = new Set(idsOf(other.items));
  const inBase = new Set(idsOf(base.items));
  return !sameSequence(idsOf(base.items).filter((id) => inOther.has(id)), idsOf(other.items).filter((id) => inBase.has(id)));
}

/** The ids a patch added or changed, in that order: what to highlight after an agent step. */
export function patchTouchedIds(patch: CanvasPatch): string[] {
  return [...new Set([...idsOf(patch.added), ...patch.changed.map((change) => change.id)])];
}

const NOUNS: Record<string, [string, string]> = { note: ["note", "notes"], section: ["section", "sections"], file: ["file", "files"], link: ["link", "links"] };
const counted = (count: number, type: string | undefined) => {
  const [one, many] = (type && NOUNS[type]) || ["item", "items"];
  return `${count} ${count === 1 ? one : many}`;
};
const byType = (items: readonly { type?: string }[]): string[] => {
  const counts = new Map<string | undefined, number>();
  for (const item of items) counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
  return [...counts].map(([type, count]) => counted(count, type));
};

/**
 * A short lowercase account of a patch for a history label: "added 3 notes,
 * moved 1 file". `canvas` (before or after the patch) names the type of the
 * items it changed; without it they are "items".
 */
export function describeCanvasPatch(patch: CanvasPatch, canvas?: CanvasFile): string {
  const types = canvas ? byId(canvas.items) : new Map<string, CanvasItem>();
  const typed = (id: string) => ({ type: types.get(id)?.type });
  const moved: { type?: string }[] = [];
  const resized: { type?: string }[] = [];
  const edited: { type?: string }[] = [];
  for (const change of patch.changed) {
    const keys = Object.keys(change.fields);
    const list = keys.every((key) => key === "x" || key === "y") ? moved : keys.every((key) => key === "w" || key === "h" || key === "x" || key === "y") ? resized : edited;
    list.push(typed(change.id));
  }
  const parts = [
    ...byType(patch.added).map((text) => `added ${text}`),
    ...byType(edited).map((text) => `changed ${text}`),
    ...byType(moved).map((text) => `moved ${text}`),
    ...byType(resized).map((text) => `resized ${text}`),
    ...byType(patch.removed).map((text) => `removed ${text}`),
  ];
  if (!parts.length && patch.order) parts.push("reordered items");
  if (!parts.length && patch.top && Object.keys(patch.top).length) parts.push("changed the canvas");
  return parts.join(", ") || "no changes";
}
