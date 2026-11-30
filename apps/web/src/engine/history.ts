/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo for the mounted project. The history is a listener on the
 * one funnel every mutation already goes through: it keeps the edits the
 * `DocumentEditor` reports as invertible pairs, and an undo replays the
 * inverses through the same editor commands the edit was made with — so the
 * canvas changes the way any edit changes it, and the file hears about it
 * through the same writer. Nothing here knows about a disk, or a second way
 * to change anything.
 *
 * Everything is addressed by `Source` stamp, never by entity: entities die
 * on remount, stamps survive it. When an undo has to put an element back
 * (or a redo insert one again), the reinsert mints fresh pending sources —
 * the history pairs them with the ones it recorded and rewrites itself, the
 * same rename it hears from `restamp` when a write answers with real names.
 *
 * The history is cleared whenever a bundle is (re)mounted: a mount comes
 * from the file, and edits recorded against a document that is gone cannot
 * be replayed against the one that replaced it.
 */

import { Mapped, Source, getEntityChildren } from '@diffusionstudio/runtime';
import { authoredElement, renderAuthored } from '@diffusionstudio/reconciler';
import { createSignal } from 'solid-js';

import { getDocumentEditor, nextPendingSource } from './editor';
import { listItems } from './list-items';
import { VIEW_PROPS } from './view-props';

import type { AuthoredTree } from '@diffusionstudio/reconciler';
import type { InspectValue, PropValue } from '@diffusionstudio/jsx';
import type { Entity, World } from 'koota';
import type { CapturedNode, DocumentEditor, EntityEdit, LoopIteration } from './editor';

export { VIEW_PROPS };

/**
 * How long after one step a same-shaped step still merges into it. Edits
 * that arrive through the DOM rather than a canvas gesture — an inspector
 * slider, repeated nudges — come as bursts of tiny transactions; within
 * this window a repeat of the same props reads as one continuing adjustment.
 */
const COALESCE_WINDOW = 600;

/** How many steps back the history keeps; beyond it, the oldest fall off. */
const MAX_TRANSACTIONS = 100;

/**
 * How long a hold of the pointer may go without an edit before the next one
 * is taken to belong to something else, in ms. A hold is let go of by whoever
 * opened it; this is for the one that never is, which would otherwise take
 * everything that came after it into its step.
 */
const STALE_HOLD = 20_000;

/**
 * What `beginGroup` hands back for `endGroup`: whether it set a hold's step
 * aside, which `endGroup` then puts back.
 */
export interface HistoryGroup {
	readonly setAside: boolean;
}

/**
 * Who holds a gesture open. Each lets go of its own and no one else's: the
 * stage's pointer input listens for the pointer being lifted anywhere in the
 * window, so a release over the timeline reaches it too, and it must not end a
 * hold that is not its own. The gesture is open for as long as any owner holds it.
 */
export type GestureOwner = 'stage' | 'timeline' | 'group';

/** A hold set aside while a group runs: its own step so far, and who held it. */
interface SetAside {
	open: Transaction | null;
	holders: Set<GestureOwner>;
}

/**
 * One recorded edit with what it takes to play it in either direction. An
 * insert's and a remove's `node` is the element as captured at the moment it
 * existed (see `CapturedNode`); `parent`/`before` are its place. A move's
 * two ends are both spelled out. All sources, everywhere, are rewritten as
 * renames come in.
 */
interface PropOp {
	kind: 'prop';
	source: string;
	name: string;
	before: unknown;
	after: unknown;
}

interface TextOp {
	kind: 'text';
	source: string;
	before: string;
	after: string;
}

interface InsertOp {
	kind: 'insert';
	parent: string;
	before?: string;
	node: CapturedNode;
}

interface RemoveOp {
	kind: 'remove';
	parent: string;
	before?: string;
	node: CapturedNode;
}

interface MoveOp {
	kind: 'move';
	source: string;
	fromParent?: string;
	fromBefore?: string;
	toParent: string;
	toBefore?: string;
}

/**
 * An `@inspect` variable, set. Addressed by file and variable name — no
 * source, no entity, so renames never touch it and it replays against
 * whatever the current mount declared under that name.
 */
interface VariableOp {
	kind: 'variable';
	file: string;
	name: string;
	before: InspectValue;
	after: InspectValue;
}

/**
 * A `.map` spelled out on the person's request (see `./spell-out`). Undone,
 * the file has the list back and the items are its again; redone, it is
 * spelled out once more, from what the items render then. `source` and
 * `loop` are the unroll's; `items` are each item's elements, the root first,
 * by the source they share as the list's and the one they have of their own,
 * which is renamed as names come like any source here.
 */
interface SpellOp {
	kind: 'spell';
	source: string;
	loop: string;
	items: { list: string; own: string }[][];
}

type HistoryOp = PropOp | TextOp | InsertOp | RemoveOp | MoveOp | VariableOp | SpellOp;

/**
 * The identity a sliding op coalesces on: the same prop of the same element,
 * or the same variable, adjusted again is one continuing adjustment.
 */
const slidingKey = (op: HistoryOp): string | undefined => {
	if (op.kind === 'prop') return `prop ${op.source} ${op.name}`;
	if (op.kind === 'variable') return `variable ${op.file} ${op.name}`;
	return undefined;
};

/**
 * One undo step: the ops of one gesture, or of one synchronous burst of
 * edits (a shortcut, a compound command, an inspector change). `broken`
 * marks a step holding an edit that could not be captured whole — replaying
 * around it would lie, so committing it clears the history instead.
 */
interface Transaction {
	ops: HistoryOp[];
	gesture: boolean;
	committedAt: number;
	broken?: boolean;
}

export class EditHistory {
	private readonly world: World;
	private readonly editor: DocumentEditor;

	private undos: Transaction[] = [];
	private redos: Transaction[] = [];
	/** The transaction edits are landing in right now, not yet a step. */
	private open: Transaction | null = null;
	/** The transaction being replayed right now: renames reach it too. */
	private replaying: Transaction | null = null;
	private holders = new Set<GestureOwner>();
	/** When the hold last did something: it opened, or an edit landed in it. */
	private touched = 0;
	/** The holds that groups have set aside while they run. */
	private setAside: SetAside[] = [];
	private scheduled = false;
	private applying = false;

	/** Bumped on every change, so the menu's disabled states stay honest. */
	private readonly changed: () => void;
	private readonly version: () => number;

	/** Whether a hold of the pointer, or a group, has a step open that edits are to land in. */
	private get gesture(): boolean {
		return this.holders.size > 0;
	}

	public constructor(world: World) {
		this.world = world;
		this.editor = getDocumentEditor(world);
		this.editor.onEdit((edit) => this.record(edit));
		this.editor.onRename((ids) => this.rename(ids));

		const [version, setVersion] = createSignal(0);
		this.version = version;
		this.changed = () => setVersion((current) => current + 1);
	}

	/** Whether there is a step to undo. Reactive under a Solid computation. */
	public canUndo(): boolean {
		this.version();
		return this.undos.length > 0 || (this.open?.ops.length ?? 0) > 0;
	}

	/** Whether there is a step to redo. Reactive under a Solid computation. */
	public canRedo(): boolean {
		this.version();
		return this.redos.length > 0;
	}

	/**
	 * Starts over, for a fresh mount: what was recorded against the previous
	 * document cannot be replayed against this one.
	 */
	public reset(): void {
		this.undos = [];
		this.redos = [];
		this.open = null;
		this.holders.clear();
		this.setAside = [];
		this.changed();
	}

	/**
	 * Brackets a pointer hold: every edit from press to release — however
	 * many frames a drag writes — is one step. A press while a burst is
	 * still open commits it first, so the gesture starts on its own step.
	 */
	public beginGesture(owner: GestureOwner = 'stage'): void {
		// What is open from before is a step of its own, unless another owner's hold is what is open.
		if (this.open && (!this.gesture || this.holders.has(owner))) this.commit();
		this.holders.add(owner);
		this.touched = performance.now();
	}

	public endGesture(owner: GestureOwner = 'stage'): void {
		if (!this.holders.delete(owner)) return;
		if (!this.gesture && this.open) this.commit();
	}

	/**
	 * Opens a step for a command that is several edits and means one (a cut, a
	 * restyle, a change someone else made to the file), to be closed with
	 * `endGroup`. Unlike a hold of the pointer it does not take what is open
	 * with it: a hold still down keeps its own step, which is set aside for the
	 * group and put back after it. Without this, an edit that landed in the
	 * middle of a drag would either end up in the drag's step or cut it in two.
	 */
	public beginGroup(): HistoryGroup {
		const held = this.gesture;
		if (held) {
			this.setAside.push({ open: this.open, holders: this.holders });
			this.open = null;
			this.holders = new Set();
		}
		this.beginGesture('group');
		return { setAside: held };
	}

	/** Closes the step `beginGroup` opened, and gives a hold that was set aside its own back. */
	public endGroup(group: HistoryGroup): void {
		this.endGesture('group');
		if (!group.setAside) return;

		const aside = this.setAside.pop();
		this.open = aside?.open ?? null;
		this.holders = aside?.holders ?? new Set();
		this.changed();
	}

	/**
	 * Runs `apply` with the history not listening: for edits that the history
	 * could not put back, because it names an element by its stamp and the
	 * stamp names several. What was recorded before stays as it was.
	 */
	public untracked<T>(apply: () => T): T {
		const outer = this.applying;
		this.applying = true;
		try {
			return apply();
		} finally {
			this.applying = outer;
		}
	}

	/** Takes back the last step, and hands it to redo. */
	public undo(): void {
		if (this.open) this.commit();
		const transaction = this.undos.pop();
		if (!transaction) return;

		this.replay(transaction, [...transaction.ops].reverse(), (op) => this.revert(op));
		this.redos.push(transaction);
		this.changed();
	}

	/** Plays the last undone step again, and hands it back to undo. */
	public redo(): void {
		if (this.open) this.commit();
		const transaction = this.redos.pop();
		if (!transaction) return;

		this.replay(transaction, transaction.ops, (op) => this.apply(op));
		this.undos.push(transaction);
		this.changed();
	}

	/**
	 * Runs one direction of a step through the editor. `applying` keeps the
	 * recorder from hearing the replay as new edits; the writer hears it like
	 * any other change, which is the point. The transaction is held where
	 * renames can reach it: a reinsert in the middle of it renames sources
	 * its own later ops refer to.
	 */
	private replay(transaction: Transaction, ops: HistoryOp[], step: (op: HistoryOp) => void): void {
		this.applying = true;
		this.replaying = transaction;
		try {
			for (const op of ops) step(op);
		} finally {
			this.applying = false;
			this.replaying = null;
		}
	}

	/** ---- Recording ---- */

	private record(edit: EntityEdit): void {
		if (this.applying) return;

		switch (edit.kind) {
			// An unroll renders exactly what the loop rendered: nothing to
			// invert on the canvas. The edits that follow it address the settled
			// copies. A `<For>` stays written out: it is the edit's way into the
			// file, not one of its own. A `.map` the person asked to have spelled
			// out is a step of its own, and comes undone (see `SpellOp`).
			case 'unroll': {
				if (!edit.mapped) return;
				this.ensureOpen().ops.push({
					kind: 'spell',
					source: edit.source,
					loop: edit.loop,
					items: edit.iterations.map((iteration) =>
						Object.entries(iteration).map(([list, { pending }]) => ({ list, own: pending ?? list }))),
				});
				return;
			}

			// Only ever the history's own: an undo of the above.
			case 'reroll':
				return;

			case 'prop': {
				if (VIEW_PROPS.has(edit.name)) return;
				// No inverse reported (see `reportEdit`): not undoable, and a
				// step pretending otherwise would restore the wrong value.
				if (!('previous' in edit)) return;
				const transaction = this.ensureOpen();
				// A drag writes the same prop every frame; one op, sliding.
				const existing = transaction.ops.find(
					(op): op is PropOp => op.kind === 'prop' && op.source === edit.source && op.name === edit.name,
				);
				if (existing) {
					existing.after = edit.value;
					return;
				}
				transaction.ops.push({ kind: 'prop', source: edit.source, name: edit.name, before: edit.previous, after: edit.value });
				return;
			}

			case 'text': {
				const transaction = this.ensureOpen();
				const existing = transaction.ops.find(
					(op): op is TextOp => op.kind === 'text' && op.source === edit.source,
				);
				if (existing) {
					existing.after = edit.value;
					return;
				}
				transaction.ops.push({ kind: 'text', source: edit.source, before: edit.previous ?? '', after: edit.value });
				return;
			}

			case 'variable': {
				const transaction = this.ensureOpen();
				// A slider writes the same variable every frame; one op, sliding.
				const existing = transaction.ops.find(
					(op): op is VariableOp => op.kind === 'variable' && op.file === edit.file && op.name === edit.name,
				);
				if (existing) {
					existing.after = edit.value;
					return;
				}
				transaction.ops.push({ kind: 'variable', file: edit.file, name: edit.name, before: edit.previous, after: edit.value });
				return;
			}

			case 'insert': {
				const transaction = this.ensureOpen();
				// The element as it stands, live values included, rather than
				// the wire form the edit carries: a redo re-renders it the way
				// `duplicate` renders a copy. Children arrive as inserts of
				// their own (parents first), so the node holds none.
				const entity = this.resolve(edit.source);
				const element = entity ? authoredElement(entity) : undefined;
				transaction.ops.push({
					kind: 'insert',
					parent: edit.parent,
					...(edit.before ? { before: edit.before } : {}),
					node: {
						source: edit.source,
						tag: edit.tag,
						props: element ? element.props : { ...edit.props },
						...(edit.text === undefined ? {} : { text: edit.text }),
						children: [],
					},
				});
				return;
			}

			case 'move': {
				const transaction = this.ensureOpen();
				transaction.ops.push({
					kind: 'move',
					source: edit.source,
					toParent: edit.parent,
					...(edit.before ? { toBefore: edit.before } : {}),
					...(edit.fromParent ? { fromParent: edit.fromParent } : {}),
					...(edit.fromBefore ? { fromBefore: edit.fromBefore } : {}),
				});
				return;
			}

			case 'remove': {
				const transaction = this.ensureOpen();
				if (!edit.parent || !edit.node) {
					// Gone without a capture: nothing can put it back, and any
					// older step referring into it would replay wrong.
					transaction.broken = true;
					return;
				}
				transaction.ops.push({
					kind: 'remove',
					parent: edit.parent,
					...(edit.before ? { before: edit.before } : {}),
					node: edit.node,
				});
				return;
			}
		}
	}

	/**
	 * The transaction edits are landing in, opened on the first of them. A
	 * burst outside a gesture commits on the microtask, so everything one
	 * event handler did — a shortcut over a whole selection, a compound
	 * command — is one step.
	 */
	private ensureOpen(): Transaction {
		const now = performance.now();
		if (this.gesture && now - this.touched > STALE_HOLD) {
			// Never let go of: whatever opened it is gone, and this edit is not part of it.
			this.holders.clear();
			if (this.open) this.commit();
		}
		this.touched = now;

		if (!this.open) {
			this.open = { ops: [], gesture: this.gesture, committedAt: 0 };
			this.changed();
		}
		if (!this.gesture && !this.scheduled) {
			this.scheduled = true;
			queueMicrotask(() => {
				this.scheduled = false;
				// A gesture that began meanwhile owns the step now.
				if (!this.gesture && this.open) this.commit();
			});
		}
		return this.open;
	}

	private commit(): void {
		const transaction = this.open;
		this.open = null;
		if (!transaction) return;

		if (transaction.broken) {
			// Better no history than a history that lies.
			this.undos = [];
			this.redos = [];
			this.changed();
			return;
		}

		if (transaction.ops.length === 0) return;

		transaction.committedAt = performance.now();

		const last = this.undos[this.undos.length - 1];
		if (last && this.coalesces(last, transaction)) {
			for (const op of transaction.ops as (PropOp | VariableOp)[]) {
				const target = last.ops.find(
					(candidate): candidate is PropOp | VariableOp => slidingKey(candidate) === slidingKey(op),
				);
				if (target) target.after = op.after;
			}
			last.committedAt = transaction.committedAt;
		} else {
			this.undos.push(transaction);
			if (this.undos.length > MAX_TRANSACTIONS) this.undos.shift();
		}

		this.redos = [];
		this.changed();
	}

	/**
	 * Whether `next` is `last` still going: both bursts of sliding ops only —
	 * props or variables, never gestures (two drags are two steps) — over the
	 * same keys, close enough in time. A slider writes this shape.
	 */
	private coalesces(last: Transaction, next: Transaction): boolean {
		if (last.gesture || next.gesture) return false;
		if (next.committedAt - last.committedAt > COALESCE_WINDOW) return false;

		const keysOf = (transaction: Transaction): Set<string> | undefined => {
			const keys = new Set<string>();
			for (const op of transaction.ops) {
				const key = slidingKey(op);
				if (key === undefined) return undefined;
				keys.add(key);
			}
			return keys;
		};
		const lastKeys = keysOf(last);
		const nextKeys = keysOf(next);
		if (!lastKeys || !nextKeys) return false;
		return lastKeys.size === nextKeys.size && [...nextKeys].every((entry) => lastKeys.has(entry));
	}

	/** ---- Replaying ---- */

	private revert(op: HistoryOp): void {
		switch (op.kind) {
			case 'prop': {
				const entity = this.resolve(op.source);
				if (entity) this.editor.editProperty(entity, op.name, op.before as PropValue);
				return;
			}
			case 'text': {
				const entity = this.resolve(op.source);
				if (entity) this.editor.editText(entity, op.before);
				return;
			}
			case 'insert': {
				const entity = this.resolve(op.node.source);
				if (entity) this.editor.remove(entity);
				return;
			}
			case 'remove': {
				this.reinsert(op);
				return;
			}
			case 'move': {
				if (!op.fromParent) return;
				const entity = this.resolve(op.source);
				const parent = this.resolve(op.fromParent);
				if (!entity || !parent) return;
				const anchor = op.fromBefore === undefined ? undefined : this.resolve(op.fromBefore);
				this.editor.reparent(entity, parent, anchor);
				return;
			}
			case 'variable': {
				this.editor.editVariable(op.file, op.name, op.before);
				return;
			}
			case 'spell': {
				this.reroll(op);
				return;
			}
		}
	}

	private apply(op: HistoryOp): void {
		switch (op.kind) {
			case 'prop': {
				const entity = this.resolve(op.source);
				if (entity) this.editor.editProperty(entity, op.name, op.after as PropValue);
				return;
			}
			case 'text': {
				const entity = this.resolve(op.source);
				if (entity) this.editor.editText(entity, op.after);
				return;
			}
			case 'insert': {
				this.reinsert(op);
				return;
			}
			case 'remove': {
				const entity = this.resolve(op.node.source);
				if (entity) this.editor.remove(entity);
				return;
			}
			case 'move': {
				const entity = this.resolve(op.source);
				const parent = this.resolve(op.toParent);
				if (!entity || !parent) return;
				const anchor = op.toBefore === undefined ? undefined : this.resolve(op.toBefore);
				this.editor.reparent(entity, parent, anchor);
				return;
			}
			case 'variable': {
				this.editor.editVariable(op.file, op.name, op.after);
				return;
			}
			case 'spell': {
				this.respell(op);
				return;
			}
		}
	}

	/**
	 * Gives a spelled-out list's items back to the list (see `SpellOp`), and the
	 * file the list. Every item's element has to be there to be given back: an
	 * undo that cannot find one of them leaves the copies as they are, rather
	 * than a list on the canvas that the file does not have.
	 */
	private reroll(op: SpellOp): void {
		const members = op.items.map((item) => item.map(({ own }) => this.resolve(own)));
		if (members.some((item) => item.some((entity) => !entity || entity.has(Mapped)))) return;
		this.editor.rerollList(
			{ kind: 'reroll', source: op.source, loop: op.loop, items: op.items.map((item) => item.map((member) => ({ ...member }))) },
			members as Entity[][],
		);
	}

	/**
	 * Spells a list out again that an undo put back (see `SpellOp`): the same
	 * items, element for element, or nothing. Every item but the first is known
	 * by a pending name until the write names it, here as on the canvas, so
	 * what the later steps say of an item follows it to its name. The first is
	 * the list's names again, even when an undo had brought its copy back under
	 * a name of its own.
	 */
	private respell(op: SpellOp): void {
		const item = [...this.world.query(Mapped)].find((entity) => entity.get(Mapped)!.value === op.loop && entity.get(Source)?.value === op.source);
		const items = item ? listItems(this.world, item) : undefined;
		if (!items || 'decline' in items || items.source !== op.source || items.members.length !== op.items.length) return;
		const same = items.members.every((members, index) =>
			members.length === op.items[index]!.length && members.every((member, at) => member.get(Source)?.value === op.items[index]![at]!.list));
		if (!same) return;

		const renames: Record<string, string> = {};
		const iterations = items.iterations.map((iteration, index): LoopIteration => Object.fromEntries(
			Object.entries(iteration).map(([list, record], at) => {
				const { own } = op.items[index]![at]!;
				if (index === 0) {
					if (own !== list) renames[own] = list;
					return [list, { ...record }];
				}
				const pending = nextPendingSource();
				renames[own] = pending;
				return [list, { ...record, pending }];
			}),
		));
		this.rename(renames);
		this.editor.unrollList({ kind: 'unroll', source: op.source, loop: op.loop, iterations, mapped: true }, items.members);
	}

	/**
	 * Puts a captured element back where it was. The reinsert renders it the
	 * way a paste renders a copy, so the entities are real and the writer
	 * hears an insert like any other — under fresh pending sources, which
	 * the history immediately pairs with the recorded ones and renames
	 * itself by, so every other step naming the old sources now names the
	 * reborn element. An anchor that is not there anymore means last, the
	 * same answer the writer gives.
	 */
	private reinsert(op: InsertOp | RemoveOp): void {
		const parent = this.resolve(op.parent);
		if (!parent) return;
		const anchor = op.before === undefined ? undefined : this.resolve(op.before);

		const [top] = this.editor.insertElement(parent, () => renderAuthored(toAuthored(op.node)), anchor);
		if (!top) return;

		const ids: Record<string, string> = {};
		this.pair(op.node, top, ids);
		this.rename(ids);
	}

	/**
	 * Pairs a captured subtree with the entities its reinsert produced, in
	 * authored order — the render is the capture replayed, so the shapes
	 * match position for position.
	 */
	private pair(node: CapturedNode, entity: Entity, ids: Record<string, string>): void {
		const source = entity.get(Source)?.value;
		if (source && source !== node.source) ids[node.source] = source;

		const children = getEntityChildren(this.world, entity).filter((child) => authoredElement(child) !== undefined);
		node.children.forEach((child, index) => {
			const live = children[index];
			if (live) this.pair(child, live, ids);
		});
	}

	/**
	 * Rewrites every source the history holds, wherever it appears — both
	 * stacks, the open transaction, and the step being replayed right now.
	 * Fed by `restamp` (a write answered with real names) and by `reinsert`
	 * (a reborn element got new ones).
	 */
	private rename(ids: Record<string, string>): void {
		if (Object.keys(ids).length === 0) return;
		const next = (source: string): string => ids[source] ?? source;

		const transactions = [
			...this.undos,
			...this.redos,
			...(this.open ? [this.open] : []),
			...this.setAside.flatMap(({ open }) => (open ? [open] : [])),
			...(this.replaying ? [this.replaying] : []),
		];
		for (const transaction of transactions) {
			for (const op of transaction.ops) {
				switch (op.kind) {
					case 'prop':
					case 'text':
						op.source = next(op.source);
						break;
					case 'move':
						op.source = next(op.source);
						op.toParent = next(op.toParent);
						if (op.toBefore !== undefined) op.toBefore = next(op.toBefore);
						if (op.fromParent !== undefined) op.fromParent = next(op.fromParent);
						if (op.fromBefore !== undefined) op.fromBefore = next(op.fromBefore);
						break;
					case 'insert':
					case 'remove':
						op.parent = next(op.parent);
						if (op.before !== undefined) op.before = next(op.before);
						renameNode(op.node, next);
						break;
					// The list's names are the ones written in its body, which no
					// write renames; main keeps the spelling by them. Only each
					// item's element moves, even the first, which starts out under
					// the list's name and keeps it only until it is put back anew.
					case 'spell':
						for (const item of op.items) {
							for (const member of item) member.own = next(member.own);
						}
						break;
				}
			}
		}
	}

	/** The living entity stamped with `source`, or undefined for none. */
	private resolve(source: string): Entity | undefined {
		for (const entity of this.world.query(Source)) {
			if (entity.isAlive() && entity.get(Source)!.value === source) return entity;
		}
		return undefined;
	}
}

/** A captured node as `renderAuthored` takes it. */
function toAuthored(node: CapturedNode): AuthoredTree {
	return {
		tag: node.tag,
		props: { ...node.props },
		...(node.text === undefined ? {} : { text: node.text }),
		children: node.children.map(toAuthored),
	};
}

function renameNode(node: CapturedNode, next: (source: string) => string): void {
	node.source = next(node.source);
	for (const child of node.children) renameNode(child, next);
}

const histories = new WeakMap<World, EditHistory>();

/** The history for `world`, created on first use. Outlives mounts, like the editor; `reset` it per mount. */
export function getEditHistory(world: World): EditHistory {
	let history = histories.get(world);
	if (!history) {
		history = new EditHistory(world);
		histories.set(world, history);
	}
	return history;
}
