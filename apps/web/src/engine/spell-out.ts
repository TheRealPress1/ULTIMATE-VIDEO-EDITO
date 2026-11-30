/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Making a list the project's code renders editable by hand. The items of a
 * `.map` share one element in the file, so an edit to one of them is refused
 * (see `isGenerated`): it would change every item. Spelled out — the list
 * written in the source as one element per item, the way the editor writes a
 * `<For>` out before an edit reaches one of its items — each is an element of
 * its own. That changes how the file is written, not only what it says, so it
 * happens only when the person asks for it.
 *
 * Each item is written with the values it rendered, read off the canvas, so
 * however the list was computed the copies say what the canvas shows. Before
 * anything is written, main plans the write and compiles the project as it
 * would leave it and as it is, and both are held against the stage (see
 * `stageDifference`): only a project that renders what the canvas shows, and
 * goes on rendering it, is written. A list that cannot be spelled out is
 * refused with the reason, and nothing is touched. Spelled out, it is one
 * step in the history: undone, the file has the list back (see `SpellOp`).
 */

import { Mapped, Source } from '@diffusionstudio/runtime';

import { getDocumentEditor, nextPendingSource } from './editor';
import { stageDifference } from './external-edit';
import { getEditHistory } from './history';
import { listItems } from './list-items';

import type { SourceEdit, WritePlan } from '@desktop/edit-types';
import type { Entity, World } from 'koota';
import type { LoopIteration, UnrollEdit } from './editor';
import type { ListDecline, ListItems } from './list-items';

/**
 * Why a list is not spelled out: what the compile found in its code (see
 * `MapDecline`), or what the canvas or the file says about it now.
 */
export type SpellOutReason =
	| ListDecline
	/** A write already declined to spell it out since the project was mounted. */
	| 'declined'
	/** The project reacts to signals, so the list could render itself again over the copies. */
	| 'reactive'
	/** The project changed since the canvas rendered it, or the list did while it was being written out. */
	| 'stale'
	/** The file has the list in a way it cannot write out after all. */
	| 'unsupported'
	/** Written out, the file would not render what the canvas shows. */
	| 'mismatch'
	/** The dry run or the write failed. */
	| 'failed';

const MESSAGES: Record<SpellOutReason, string> = {
	callback: "Its items are computed by code the editor can't copy, rather than written as elements.",
	component: "Part of each item is built by a component, or holds HTML, which the editor can't write out item by item.",
	conditional: 'What each item holds depends on the item (a condition, or text that is not in a title).',
	fragment: "Each item is several elements side by side, which the editor can't write out item by item yet.",
	nested: 'It is a list inside another list.',
	placement: 'The list is built before it is shown (into a variable, or behind a condition) rather than where it appears.',
	single: 'It is the only element of its kind here, so it can be edited by hand already.',
	unknown: "It is built by a component, or by a list the editor can't find in the code.",
	elsewhere: 'The same list is shown in more than one place.',
	uneven: "Its items are not all made of the same elements, so the editor can't tell one from the next.",
	declined: 'The file would not write it out earlier. Open the project again to try once more.',
	reactive: 'The project reacts to signals (an @inspect value, the timeline), so the list could render itself again.',
	stale: 'The project changed since the canvas showed it, so the list was left as it is.',
	unsupported: "The file can't write this list out item by item.",
	mismatch: 'Written out, the file would not show exactly what the canvas shows, so it was left as it is.',
	failed: 'The file could not be written out.',
};

/**
 * Whether a list can be, or was, spelled out: where and how many items, or
 * why not, as a sentence for the person (`message`) and what was found
 * (`detail`). `announced` says the edit writer has told the person already.
 * `unsaved` says the list was spelled out on the canvas and in the history
 * but the write failed, which the edit writer has said and keeps to retry.
 */
export type SpellOutCheck =
	| { ok: true; file: string; count: number; unsaved?: true }
	| { ok: false; reason: SpellOutReason; message: string; detail?: string; announced?: boolean };

type Refused = Extract<SpellOutCheck, { ok: false }>;

const refusal = (reason: SpellOutReason, detail?: string, announced = false): Refused =>
	({ ok: false, reason, message: MESSAGES[reason], ...(detail ? { detail } : {}), ...(announced ? { announced } : {}) });

/** What the canvas reads off `entity`'s list, or why it cannot be spelled out (see `listItems`). */
function gather(world: World, entity: Entity): ListItems | Refused {
	const items = listItems(world, entity);
	return 'decline' in items ? refusal(items.decline) : items;
}

/**
 * Whether `entity` is one item of a list the person could have spelled out
 * (see `spellOut`), and if not, why. Reads the canvas, and with `host` asks
 * whether the project reacts to signals, so it answers at once; what the file
 * says now and whether the result would render the same are `spellOut`'s to
 * find out.
 */
export function canSpellOut(world: World, entity: Entity, host?: SpellOutHost): SpellOutCheck {
	const gathered = gather(world, entity);
	if (!('stamp' in gathered)) return gathered;
	if (getDocumentEditor(world).wasDeclined(gathered.stamp)) return refusal('declined');
	if (host?.reactive()) return refusal('reactive');
	return { ok: true, file: gathered.file, count: gathered.members.length };
}

/** What `spellOut` needs of whoever mounted the project. */
export interface SpellOutHost {
	/** Whether the mounted project still reacts to signals (see `Mount.reactive`). */
	reactive(): boolean;
	/** Waits until every edit made so far is in the file, or throws why it could not be written. */
	flush(): Promise<void>;
	/** What writing `edits` would make of the project, with nothing written (main's dry run). */
	plan(edits: SourceEdit[]): Promise<WritePlan>;
}

const sameItems = (a: ListItems, b: ListItems): boolean =>
	a.stamp === b.stamp &&
	a.members.length === b.members.length &&
	a.members.every((members, index) => members.length === b.members[index]!.length && members.every((member, at) => member === b.members[index]![at])) &&
	JSON.stringify(a.iterations) === JSON.stringify(b.iterations);

/**
 * Spells out the list `entity` is an item of: the file gets one element per
 * item, each with what it rendered, the first keeping the list's names and
 * the others named after them (`clip-2`, `clip-3`), and from then on each item
 * on the canvas is that element. Nothing changes unless main's dry run shows
 * the file would then render exactly what the canvas shows.
 *
 * Resolves with how many items were written out, and where, or with why not.
 * A write that declines after the dry run (someone changed the file in
 * between) is told to the person by the edit writer, which also mounts the
 * file again; that refusal says it was `announced`. A write that fails then
 * leaves the items spelled out, `unsaved` until saving is retried.
 */
export async function spellOut(world: World, entity: Entity, host: SpellOutHost): Promise<SpellOutCheck> {
	const early = canSpellOut(world, entity, host);
	if (!early.ok) return early;

	// What the file owes the canvas goes first: the dry run reads the file, and
	// the stage is held against what it would make of it.
	try {
		await host.flush();
	} catch (error) {
		return refusal('failed', error instanceof Error ? error.message : String(error));
	}
	const gathered = gather(world, entity);
	if (!('stamp' in gathered)) return gathered;

	// Every item but the first is a copy, known by a pending name until the write names it.
	const iterations: LoopIteration[] = gathered.iterations.map((iteration, index) => Object.fromEntries(
		Object.entries(iteration).map(([source, record]) => [source, index === 0 ? { ...record } : { ...record, pending: nextPendingSource() }]),
	));
	const edit: UnrollEdit = { kind: 'unroll', source: gathered.source, loop: gathered.stamp, iterations, mapped: true };

	let plan: WritePlan;
	try {
		plan = await host.plan([{ kind: 'unroll', source: edit.source, loop: edit.loop, iterations: edit.iterations }]);
	} catch (error) {
		return refusal('failed', error instanceof Error ? error.message : String(error));
	}
	const declined = plan.result.declined?.[edit.source];
	if (declined) return refusal(declined === 'stale' ? 'stale' : 'unsupported');
	if (plan.result.error || plan.result.skipped.length || !plan.result.unrolled?.includes(edit.source)) return refusal('failed', plan.result.error);
	if (plan.code === undefined || plan.current === undefined) return refusal('failed', plan.error);

	// The canvas went on while main planned: an agent's edit, made in place,
	// can have changed the items since.
	const now = gather(world, entity);
	if (!('stamp' in now)) return now;
	if (!sameItems(now, gathered)) return refusal('stale');
	// Or it has not caught up yet. The write holds the file the list is in
	// against the one the canvas compiled, but the items can come from another
	// (a list imported from its own module): one an agent changed is written
	// over by what the canvas shows unless the project, as it is, shows that.
	const behind = stageDifference(world, plan.current, new Map());
	if (behind) return refusal('stale', behind);

	// The stage as the file will name it: each copy under the name the write gives it.
	const rename = new Map<Entity, string>();
	for (const [index, members] of now.members.entries()) {
		for (const member of members) {
			const pending = iterations[index]![member.get(Source)!.value]?.pending;
			if (pending === undefined) continue;
			const named = plan.result.ids?.[pending];
			if (!named) return refusal('failed', `the copy of ${member.get(Source)!.value} was not named`);
			rename.set(member, named);
		}
	}
	const difference = stageDifference(world, plan.code, rename);
	if (difference) return refusal('mismatch', difference);

	// A step of its own in the history, which an undo takes back by putting
	// the list back (see `SpellOp`), even with a hold of the pointer open.
	const history = getEditHistory(world);
	const group = history.beginGroup();
	try {
		getDocumentEditor(world).unrollList(edit, now.members);
	} finally {
		history.endGroup(group);
	}
	// A write that failed from here on keeps the spell-out to retry, and the
	// items stay the copies they now are, on the canvas and in the history.
	try {
		await host.flush();
	} catch {
		return { ok: true, file: now.file, count: now.members.length, unsaved: true };
	}
	// A write that declined after all has given the items back to the list (see `unsettle`).
	if (now.members[0]![0]!.has(Mapped)) return refusal('stale', undefined, true);
	return { ok: true, file: now.file, count: now.members.length };
}
