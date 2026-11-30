/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * "Make clips editable": the way out of a hand edit refused because the
 * project's code renders the clip from a list (see `isGenerated`). Offered on
 * the refusal and as a command over such clips, never done on its own: the
 * list is spelled out in the file (see `./spell-out`), one undo puts it back,
 * and the clips the person was after are what is selected afterwards. Where
 * the list cannot be spelled out, the person is told why and offered a request
 * to the agent instead, ready to send.
 *
 * What to say is decided here, as data (`Notice`); the page says it.
 */

import { parseSource } from '@diffusionstudio/jsx';
import { Loop, Mapped, Selected, Source } from '@diffusionstudio/runtime';

import { getDocumentEditor } from './editor';
import { isGenerated } from './generated';
import { canSpellOut, spellOut } from './spell-out';

import type { Entity, World } from 'koota';
import type { SpellOutHost } from './spell-out';

/** A way out a notice offers: spelling the list out, or a request the chat gets, unsent. */
export type NoticeAction =
	| { kind: 'make-editable'; label: 'Make editable'; entities: Entity[] }
	| { kind: 'ask-agent'; label: 'Ask the agent'; prompt: string };

/** What to tell the person, and the way out it offers. */
export interface Notice {
	tone: 'error' | 'success';
	title: string;
	description: string;
	action?: NoticeAction;
}

const hosts = new WeakMap<World, SpellOutHost>();

/**
 * Says what a spell-out needs of the page that mounted the project in `world`
 * (see `SpellOutHost`), or with `undefined`, that nothing is mounted: the
 * command and the refusal reach the page through this.
 */
export function setSpellOutHost(world: World, host: SpellOutHost | undefined): void {
	if (host) hosts.set(world, host);
	else hosts.delete(world);
}

export function getSpellOutHost(world: World): SpellOutHost | undefined {
	return hosts.get(world);
}

/** Whether Make editable is offered for `entities`: one of them is an element the project renders more than once. */
export function offersMakeEditable(world: World, entities: Entity[]): boolean {
	return entities.some((entity) => isGenerated(world, entity));
}

/** How the agent is pointed at the element `source` names. */
function where(source: string | undefined): string {
	const address = source === undefined ? undefined : parseSource(source);
	if (!address) return 'these clips';
	return typeof address.locator === 'string' ? `the clips with id "${address.locator}" in ${address.file}` : `the clips at element ${address.locator} of ${address.file}`;
}

/**
 * A request the agent can act on without asking back: which element, why the
 * editor cannot write it out, and what the file should say instead.
 */
export function askAgentPrompt(source: string | undefined, why: string): string {
	return `In the timeline, ${where(source)} come from a list in the project's code, so I can't edit them one by one. The editor says: ${why} Please rewrite that list as one element per clip, each with its own literal id, keeping what every clip shows now.`;
}

/** What the chat's message box says once `prompt` is put in it, after anything typed there already. */
export function withPrompt(draft: string, prompt: string): string {
	return draft.trim() ? `${draft.replace(/\s+$/, '')}\n\n${prompt}` : prompt;
}

const askAgent = (source: string | undefined, why: string): NoticeAction => ({ kind: 'ask-agent', label: 'Ask the agent', prompt: askAgentPrompt(source, why) });

const REFUSED = "This can't be edited by hand";

/**
 * What to say when a hand edit to `entities` was refused because the project
 * renders them from code (the `generated` refusal): the button that makes them
 * editable where it can, and otherwise why not, with the request for the agent.
 */
export function refusalNotice(world: World, entities: Entity[]): Notice {
	const entity = entities.find((candidate) => isGenerated(world, candidate)) ?? entities[0];
	const source = entity?.get(Source)?.value;

	// A `<For>` the editor writes out by itself before an edit reaches it, but not this one.
	if (!entity || (entity.isAlive() && entity.has(Loop))) {
		const why = "The project's code builds it from a list in a way the editor can't write out clip by clip.";
		return { tone: 'error', title: REFUSED, description: why, action: { kind: 'ask-agent', label: 'Ask the agent', prompt: askAgentPrompt(source, why) } };
	}

	const check = canSpellOut(world, entity);
	if (check.ok) {
		return {
			tone: 'error',
			title: REFUSED,
			description: `The project's code builds it from a list, so one edit would change every copy. Make the ${check.count} clips editable to edit each on its own.`,
			action: { kind: 'make-editable', label: 'Make editable', entities },
		};
	}
	return {
		tone: 'error',
		title: REFUSED,
		description: `The project's code generates it, so one edit would change every copy. ${check.message}`,
		action: { kind: 'ask-agent', label: 'Ask the agent', prompt: askAgentPrompt(source, check.message) },
	};
}

/**
 * One item per list among `entities`, for each list to be spelled out once:
 * a `.map`'s items share its stamp, and an element generated some other way
 * is a list of its own, which the spell-out refuses with the reason.
 */
function listsAmong(world: World, entities: Entity[]): Entity[] {
	const seen = new Set<string>();
	return entities.filter((entity) => {
		if (!isGenerated(world, entity)) return false;
		const key = entity.get(Mapped)?.value ?? `source ${entity.get(Source)?.value ?? entity.id()}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * Spells out the lists `entities` belong to, one after the other, each a step
 * the person can undo (see `spellOut`), and selects `entities` once each is
 * an element of its own: the clips the person was after, written to the file
 * as selected like any clip clicked on. A list that cannot be spelled out does
 * not hold back the others: what was made editable is said, and why the rest
 * was not, with the request for the agent. Says nothing when the edit writer
 * has said so already, since it puts up the file again.
 */
export async function makeEditable(world: World, entities: Entity[], host: SpellOutHost): Promise<Notice | undefined> {
	const files: string[] = [];
	let count = 0;
	let unsaved = false;
	let left: { source: string | undefined; message: string } | undefined;
	for (const entity of listsAmong(world, entities)) {
		const source = entity.get(Source)?.value;
		const result = await spellOut(world, entity, host);
		if (!result.ok) {
			if (result.announced) return undefined;
			left ??= { source, message: result.message };
			continue;
		}
		count += result.count;
		if (result.unsaved) unsaved = true;
		if (!files.includes(result.file)) files.push(result.file);
	}
	if (!count) return left && { tone: 'error', title: 'The clips were left as they are', description: left.message, action: askAgent(left.source, left.message) };

	const editor = getDocumentEditor(world);
	const targets = entities.filter((entity) => entity.isAlive() && !isGenerated(world, entity));
	// Selected already on the canvas, but not in the file: an item of a list
	// could not say so there (see `reportEdit`), and its copy now can.
	const selected = targets.filter((entity) => entity.has(Selected));
	editor.select(targets);
	for (const entity of selected) editor.reportEdit(entity, 'selected', true);

	const made = count === 1 ? 'Made 1 clip editable' : `Made ${count} clips editable`;
	// The writer has said why the write failed; it writes the copies once saving is retried.
	const written = (each: string) => unsaved
		? `${files.join(', ')} gets ${each} as an element of its own once saving works again.`
		: `${files.join(', ')} now has ${each} as an element of its own.`;
	if (!left) return { tone: 'success', title: made, description: `${written('each clip')} Undo puts the list back.` };
	return {
		tone: 'error',
		title: `${made}, not the rest`,
		description: `${written('each of them')} The rest were left as they are: ${left.message}`,
		action: askAgent(left.source, left.message),
	};
}
