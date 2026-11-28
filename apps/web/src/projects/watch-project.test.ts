/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// watchProject shared between the editor and the Canvas page: one main
// watch per folder, one receiver for the change events, every listener
// told, and the folder let go only when its last listener stops.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAIN_CHANNELS } from '@desktop/main-channels';

const mocks = vi.hoisted(() => {
	const receivers: ((event: { dir: string; path: string }) => void)[] = [];
	return {
		receivers,
		call: vi.fn(async (_channel: string, _data: unknown) => undefined),
		handle: vi.fn((_channel: string, receiver: (event: { dir: string; path: string }) => void) => {
			receivers.push(receiver);
			return () => void receivers.splice(receivers.indexOf(receiver), 1);
		}),
	};
});
vi.mock('@/lib/ipc', () => ({ mainBridge: { call: mocks.call, handle: mocks.handle } }));
vi.mock('@/lib/db', () => ({}));
vi.stubGlobal('window', { desktop: { platform: 'darwin' } });

const { watchProject } = await import('./host');

const emit = (dir: string, path: string) => {
	for (const receiver of [...mocks.receivers]) receiver({ dir, path });
};
const calls = (channel: string) => mocks.call.mock.calls.filter(([name]) => name === channel).map(([, data]) => data);

beforeEach(() => {
	vi.useFakeTimers();
	mocks.call.mockClear();
	mocks.handle.mockClear();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('watchProject', () => {
	it('watches, batches a burst and lets go, as the editor has it', () => {
		const onChange = vi.fn();
		const stop = watchProject('/p/A', onChange, 80);
		expect(calls(MAIN_CHANNELS.PROJECTS_WATCH)).toEqual([{ dir: '/p/A' }]);
		emit('/p/A', 'index.tsx');
		emit('/p/A', 'assets.yml');
		emit('/p/B', 'index.tsx');
		vi.advanceTimersByTime(79);
		expect(onChange).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(onChange).toHaveBeenCalledExactlyOnceWith(['index.tsx', 'assets.yml']);

		stop();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([{ dir: '/p/A' }]);
		expect(mocks.receivers).toHaveLength(0);
	});

	it('shares one main watch per folder and unwatches only when the last listener stops', () => {
		const editor = vi.fn();
		const canvas = vi.fn();
		const stopEditor = watchProject('/p/A', editor, 80);
		const stopCanvas = watchProject('/p/A', canvas, 10);
		expect(calls(MAIN_CHANNELS.PROJECTS_WATCH)).toEqual([{ dir: '/p/A' }]);
		expect(mocks.handle).toHaveBeenCalledOnce();

		emit('/p/A', 'canvas.json');
		vi.advanceTimersByTime(10);
		expect(canvas).toHaveBeenCalledExactlyOnceWith(['canvas.json']);
		expect(editor).not.toHaveBeenCalled();
		vi.advanceTimersByTime(70);
		expect(editor).toHaveBeenCalledExactlyOnceWith(['canvas.json']);

		stopCanvas();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([]);
		emit('/p/A', 'index.tsx');
		vi.advanceTimersByTime(80);
		expect(editor).toHaveBeenLastCalledWith(['index.tsx']);
		expect(canvas).toHaveBeenCalledOnce();

		stopEditor();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([{ dir: '/p/A' }]);
		expect(mocks.receivers).toHaveLength(0);
	});

	it('keeps folders apart with one receiver for all of them', () => {
		const a = vi.fn();
		const b = vi.fn();
		const stopA = watchProject('/p/A', a, 0);
		const stopB = watchProject('/p/B', b, 0);
		expect(mocks.handle).toHaveBeenCalledOnce();
		expect(calls(MAIN_CHANNELS.PROJECTS_WATCH)).toEqual([{ dir: '/p/A' }, { dir: '/p/B' }]);
		emit('/p/B', 'canvas.json');
		vi.advanceTimersByTime(0);
		expect(b).toHaveBeenCalledOnce();
		expect(a).not.toHaveBeenCalled();

		stopA();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([{ dir: '/p/A' }]);
		expect(mocks.receivers).toHaveLength(1);
		stopB();
		expect(mocks.receivers).toHaveLength(0);
	});

	it('counts a stop once, so stopping twice never takes another listener\'s watch away', () => {
		const stopFirst = watchProject('/p/A', vi.fn());
		const stopSecond = watchProject('/p/A', vi.fn());
		stopFirst();
		stopFirst();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([]);
		stopSecond();
		expect(calls(MAIN_CHANNELS.PROJECTS_UNWATCH)).toEqual([{ dir: '/p/A' }]);
	});

	it('drops a stopped listener\'s pending batch and watches again from scratch', () => {
		const late = vi.fn();
		const stop = watchProject('/p/A', late, 80);
		emit('/p/A', 'index.tsx');
		stop();
		vi.advanceTimersByTime(100);
		expect(late).not.toHaveBeenCalled();

		const again = vi.fn();
		const stopAgain = watchProject('/p/A', again, 0);
		expect(calls(MAIN_CHANNELS.PROJECTS_WATCH)).toEqual([{ dir: '/p/A' }, { dir: '/p/A' }]);
		emit('/p/A', 'brief.md');
		vi.advanceTimersByTime(0);
		expect(again).toHaveBeenCalledWith(['brief.md']);
		stopAgain();
	});
});
