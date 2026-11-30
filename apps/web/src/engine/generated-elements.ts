/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What in a part of the project the editor refuses to edit by hand because
 * the project's code renders it more than once (the `generated` refusal, see
 * `DocumentEditor.blocked`), as `check` tells an agent: the person finds out
 * only when a drag or a trim is refused, and an agent that knows can write
 * such a list out as elements before then.
 */

import { authoredElement } from '@diffusionstudio/reconciler';
import { getEntityChildren, Loop, Mapped, Source } from '@diffusionstudio/runtime';

import { getDocumentEditor } from './editor';
import { getSpellOutHost } from './make-editable';
import { canSpellOut } from './spell-out';

import type { Entity, World } from 'koota';

/** An element the project renders more than once, every copy of which the editor refuses to edit by hand. */
export interface GeneratedElement {
	/** The element's source, the same on every copy. */
	source: string;
	/** How many copies of it the project renders, here and anywhere else. */
	copies: number;
	/** What renders it: a `.map`, a `<For>` the editor cannot write out, or neither (a component used twice, say). */
	by: 'map' | 'loop' | 'other';
	/** Why Make clips editable cannot write the copies out, when it cannot (see `makeEditableRefusal`). */
	unspellable?: string;
}

/**
 * Why Make clips editable would not write out the copies `entity` is one of,
 * or nothing when it would: it writes out a `.map` (see `canSpellOut`), and
 * refuses at once in a project that reacts to signals, so saying it could
 * there would send the person to a command that only says no.
 */
export function makeEditableRefusal(world: World, entity: Entity): string | undefined {
	// Not offered for one (see `offersMakeEditable`): the editor writes a `<For>` out by itself where it can.
	if (entity.has(Loop)) return 'It writes out a `.map`, not a `<For>`.';
	const check = canSpellOut(world, entity, getSpellOutHost(world));
	return check.ok ? undefined : check.message;
}

/**
 * The elements under `root` (itself included) whose copies the editor
 * refuses, in the order they first appear. Each copy is reported once, by
 * its topmost element: what a copy holds is written out with it, and a list
 * of twelve clips with a fade in each is one finding, not two.
 */
export function generatedElements(world: World, root: Entity): GeneratedElement[] {
	// What `isGenerated` counts, counted once rather than once per element:
	// a scene cut by transcript holds thousands of clips, and its captions as
	// many words under one source.
	const copies = new Map<string, number>();
	for (const entity of world.query(Source)) {
		if (!authoredElement(entity)) continue;
		const source = entity.get(Source)!.value;
		copies.set(source, (copies.get(source) ?? 0) + 1);
	}
	const editor = getDocumentEditor(world);
	// A lock is beside the point: unlocked, the edit would still be refused.
	const refused = (entity: Entity, source: string): boolean => entity.has(Loop)
		? editor.blocked(entity, 'locked') === 'generated'
		: (copies.get(source) ?? 0) > 1;

	const found = new Map<string, Entity>();
	const walk = (entity: Entity, inCopy: boolean): void => {
		const source = entity.get(Source)?.value;
		const copy = source !== undefined && !!authoredElement(entity) && refused(entity, source);
		if (copy && !inCopy && !found.has(source)) found.set(source, entity);
		for (const child of getEntityChildren(world, entity)) walk(child, inCopy || copy);
	};
	walk(root, false);

	return [...found].map(([source, entity]) => {
		const unspellable = makeEditableRefusal(world, entity);
		const by = entity.has(Loop) ? 'loop' : entity.has(Mapped) ? 'map' : 'other';
		return { source, copies: copies.get(source) ?? 0, by, ...(unspellable === undefined ? {} : { unspellable }) };
	});
}

const RENDERED_BY: Record<GeneratedElement['by'], string> = {
	map: 'a `.map`',
	loop: "a `<For>` the editor can't write out",
	other: "a component used more than once, or a list the editor can't find",
};

/** What `check` says of `element`: why its copies refuse hand edits, and how to make them editable. */
export function generatedWarning(element: GeneratedElement): string {
	const lead = `Rendered ${element.copies} times from one element in the code (${RENDERED_BY[element.by]}), so the editor refuses hand edits to each copy: an edit to one would change them all. Write each copy as its own element with a literal id.`;
	return element.unspellable === undefined
		? `${lead} The person can also do that with Make clips editable on one of them.`
		: `${lead} Make clips editable can't do it here. ${element.unspellable}`;
}
