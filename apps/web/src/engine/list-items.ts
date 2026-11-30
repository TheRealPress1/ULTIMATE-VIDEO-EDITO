/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The items of a `.map` as the canvas shows them: what spelling the list out
 * (see `./spell-out`) and doing it again after an undo (see `./history`) both
 * read off the canvas, touching nothing.
 */

import { mapDecline, parseSource } from '@diffusionstudio/jsx';
import { authoredElement } from '@diffusionstudio/reconciler';
import { getEntityChildren, getEntityTree, getParentEntity, Mapped, Source } from '@diffusionstudio/runtime';

import { iterationRecord } from './editor';
import { isGenerated } from './generated';

import type { MapDecline } from '@diffusionstudio/jsx';
import type { Entity, World } from 'koota';
import type { LoopIteration } from './editor';

/**
 * Why the canvas does not show a list it could spell out: what the compile
 * found in its code (see `MapDecline`), or what the canvas shows of it.
 */
export type ListDecline =
	| MapDecline
	/** Nothing to spell out: the element is not one of several a list renders. */
	| 'single'
	/** Rendered more than once, but by no `.map` the compile found: a component used twice, a list built elsewhere. */
	| 'unknown'
	/** The same list is rendered in more than one place (a component with the list in it, used twice). */
	| 'elsewhere'
	/** Its items do not all hold the same elements, or something not of the list sits among them. */
	| 'uneven';

/** What the canvas reads off a list to spell it out. */
export interface ListItems {
	/** The list's stamp, the same on every element it rendered. */
	stamp: string;
	/** The source of the element each item is: what the unroll is addressed to. */
	source: string;
	file: string;
	/** Each item's elements, in order, the first of them its root. */
	members: Entity[][];
	/** What each item rendered, element by element (see `LoopIteration`), without the names the copies will get. */
	iterations: LoopIteration[];
}

/**
 * What `entity`'s list rendered, or why it cannot be spelled out. The items
 * are the children of one element that carry the list's stamp, side by side
 * (a `{…}` renders its items in one run), each rendering the same elements;
 * every element carrying the stamp is in one of them, or the list is rendered
 * somewhere else too, and the file would write one place's items for all of
 * them.
 */
export function listItems(world: World, entity: Entity): ListItems | { decline: ListDecline } {
	if (!entity.isAlive() || !authoredElement(entity)) return { decline: 'single' };
	const stamp = entity.get(Mapped)?.value;
	const generated = isGenerated(world, entity);
	if (stamp === undefined) return { decline: generated ? 'unknown' : 'single' };
	const decline = mapDecline(stamp);
	if (decline) return { decline };
	if (!generated) return { decline: 'single' };

	const stamped = (candidate: Entity | null): candidate is Entity => candidate !== null && candidate.get(Mapped)?.value === stamp;
	let top = entity;
	while (stamped(getParentEntity(top))) top = getParentEntity(top)!;
	const container = getParentEntity(top);
	if (container === null) return { decline: 'uneven' };

	const children = getEntityChildren(world, container);
	const roots = children.filter(stamped);
	const first = children.indexOf(roots[0]!);
	if (children.slice(first, first + roots.length).some((child) => !stamped(child))) return { decline: 'uneven' };
	const source = roots[0]!.get(Source)?.value;
	if (!source || roots.some((root) => root.get(Source)?.value !== source)) return { decline: 'uneven' };

	const inside = new Set(roots.flatMap((root) => getEntityTree(world, root)));
	for (const other of world.query(Mapped)) {
		if (other.get(Mapped)?.value === stamp && !inside.has(other)) return { decline: 'elsewhere' };
	}

	const members: Entity[][] = [];
	const iterations: LoopIteration[] = [];
	for (const root of roots) {
		const iteration: LoopIteration = {};
		const own: Entity[] = [];
		for (const member of getEntityTree(world, root)) {
			// Only what the project authored: the runtime's own sub-entities are
			// derived from that, not written.
			const authored = authoredElement(member);
			if (!authored) continue;
			const memberSource = member.get(Source)?.value;
			if (!memberSource || !stamped(member) || memberSource in iteration) return { decline: 'uneven' };
			iteration[memberSource] = iterationRecord(authored);
			own.push(member);
		}
		members.push(own);
		iterations.push(iteration);
	}
	const layout = (iteration: LoopIteration): string => Object.keys(iteration).join('\n');
	if (iterations.some((iteration) => layout(iteration) !== layout(iterations[0]!))) return { decline: 'uneven' };

	const file = parseSource(source)?.file;
	if (file === undefined) return { decline: 'uneven' };
	return { stamp, source, file, members, iterations };
}
