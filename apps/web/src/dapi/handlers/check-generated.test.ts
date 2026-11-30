/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
	for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
	vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { mount } from '@diffusionstudio/reconciler';
import { createRuntimeWorld } from '@diffusionstudio/runtime';
import { toolByName } from '@diffusionstudio/dapi';
import { bundle, el } from '@/engine/project-fixture';
import { check } from './check';

import type { Mount } from '@diffusionstudio/reconciler';
import type { World } from 'koota';
import type { ToolContext } from '../handler';
import type { Spec } from '@/engine/project-fixture';

afterAll(() => vi.unstubAllGlobals());

// `check` on a project as the compile would have rendered it: the clips a `.map` renders are one element in the file, so
// the editor refuses to trim or move them by hand, and the agent hears so before the person tries.
const MAP = 'index.tsx:4#0123456789abcdef';

const project = (clips: Spec[]) => el('Stage', 'stage', {}, [el('Scene', 'reel', { width: 1080, height: 1920, active: true }, [el('Sequence', 'row', {}, clips)])]);

let world: World;
let mounted: Mount;

async function run(spec: Spec) {
	world = createRuntimeWorld('check-generated');
	mounted = mount(bundle(spec), world);
	const ctx = { signal: new AbortController().signal, requireSession: () => ({ world }) } as unknown as ToolContext;
	const result = await check({ id: 'index.tsx:reel' } as never, ctx);
	expect(toolByName('check').output.safeParse(result).success).toBe(true);
	return result.issues.filter((issue) => issue.code === 'generated');
}

afterEach(() => {
	mounted.dispose();
	world.destroy();
});

describe('check: clips the code renders more than once', () => {
	it('warns once for the list, on the element its clips are copies of', async () => {
		const issues = await run(project([0, 1, 2].map((index) => el('Video', 'clip', { src: `${index}.mp4`, start: index * 3, end: index * 3 + 3, __map: MAP }))));

		expect(issues).toEqual([{ code: 'generated', severity: 'warning', node: 'index.tsx:clip', message: expect.stringMatching(/^Rendered 3 times from one element in the code \(a `\.map`\).*Make clips editable/) }]);
	});

	it('says nothing of clips written out one by one', async () => {
		expect(await run(project([0, 1, 2].map((index) => el('Video', index ? `clip-${index + 1}` : 'clip', { src: `${index}.mp4`, start: index * 3, end: index * 3 + 3 }))))).toEqual([]);
	});
});
