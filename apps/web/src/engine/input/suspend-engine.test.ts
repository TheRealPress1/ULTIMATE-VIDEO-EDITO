/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The engine under something that holds its keys (the Canvas over the
// editor): Delete and ⌘Z are not recorded for the shortcut system, the
// browser keeps them, and a paste does not land on the timeline. The
// engine is the real one, mounted on a stand-in canvas and window.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'DOMRect', 'Path2D', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Text']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} } });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('AudioContext', class { close() {} resume() {} });
});
// The settings and the project cache read localStorage and IndexedDB as they load.
vi.mock('@/init', () => ({ store: { define: (_key: string, value: unknown) => ({ value }), get: () => null, set: () => {} } }));
vi.mock('@/lib/db', () => ({}));
vi.mock('somoto', () => ({ toast: Object.assign(() => {}, { error() {}, success() {}, info() {}, dismiss() {} }) }));
vi.mock('@/lib/clipboard', () => ({ pastedMedia: () => ({ paths: [], images: [] }) }));
vi.mock('./shortcuts', async (original) => ({ ...(await original<typeof import('./shortcuts')>()), pasteInto: vi.fn() }));

import { createEngine } from '../create-engine';
import { Keys } from '../traits';
import { pasteInto } from './shortcuts';
import { suspendEngineInput } from './suspend';

import type { Engine } from '../create-engine';

afterAll(() => vi.unstubAllGlobals());

type Listener = (event: unknown) => void;

let engine: Engine;
let listeners: Map<string, Listener>;
let releases: (() => void)[];

beforeEach(() => {
  listeners = new Map();
  releases = [];
  vi.stubGlobal('window', {
    devicePixelRatio: 1,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  engine = createEngine('suspend');
  engine.mount({ addEventListener() {}, removeEventListener() {}, getContext: () => null, parentElement: {} } as unknown as HTMLCanvasElement);
  vi.mocked(pasteInto).mockClear();
});

afterEach(() => {
  releases.forEach((release) => release());
  engine.dispose();
});

const suspend = () => releases.push(suspendEngineInput(engine.world.get(Keys)));

/** A key press on the window, as the browser hands it over; `prevented` says whether the engine kept it from the browser. */
function press(key: string, modifiers: Partial<Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>> = {}) {
  const event = { key, code: key, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, repeat: false, target: null, ...modifiers, defaultPrevented: false, preventDefault: vi.fn() };
  listeners.get('keydown')?.(event);
  return { prevented: event.preventDefault.mock.calls.length > 0 };
}

function paste() {
  const event = { target: null, defaultPrevented: false, clipboardData: null, preventDefault: vi.fn() };
  listeners.get('paste')?.(event);
  return { prevented: event.preventDefault.mock.calls.length > 0 };
}

const recorded = () => {
  const keys = engine.world.get(Keys)!;
  return { held: [...keys.held], pressed: [...keys.pressed] };
};

describe('the engine with its keys held elsewhere', () => {
  it('records Delete for its shortcuts and keeps it from the browser while nothing covers it', () => {
    expect(press('Delete').prevented).toBe(true);
    expect(recorded().pressed).toEqual(['delete']);
  });

  it('leaves Delete alone under a suspension: not recorded, not kept from the browser', () => {
    suspend();
    expect(press('Delete').prevented).toBe(false);
    expect(recorded()).toEqual({ held: [], pressed: [] });
  });

  it('leaves ⌘Z alone under a suspension, so the timeline is not undone', () => {
    suspend();
    expect(press('Meta').prevented).toBe(false);
    expect(press('z', { metaKey: true }).prevented).toBe(false);
    expect(recorded()).toEqual({ held: [], pressed: [] });
  });

  it('forgets a key held as the suspension starts', () => {
    press('Shift');
    expect(recorded().held).toEqual(['shift']);
    suspend();
    expect(recorded().held).toEqual([]);
  });

  it('pastes onto the timeline only while nothing covers it', () => {
    expect(paste().prevented).toBe(true);
    expect(pasteInto).toHaveBeenCalledOnce();

    suspend();
    expect(paste().prevented).toBe(false);
    expect(pasteInto).toHaveBeenCalledOnce();
  });

  it('listens again once the suspension is released', () => {
    suspend();
    releases.pop()!();
    expect(press('Delete').prevented).toBe(true);
    expect(recorded().pressed).toEqual(['delete']);
  });

  // ⌘\ on the Canvas closes it with ⌘ still down: C next is ⌘C (copy), not the Razor.
  it('knows a modifier pressed under the suspension is still down once it ends', () => {
    suspend();
    press('Meta', { metaKey: true });
    releases.pop()!();
    press('c', { metaKey: true });
    expect(recorded()).toEqual({ held: ['c', 'meta', 'mod'], pressed: ['c'] });
  });

  it('knows Shift, Option and Control the same way', () => {
    suspend();
    press('Shift', { shiftKey: true });
    releases.pop()!();
    press('a', { shiftKey: true, altKey: true, ctrlKey: true });
    expect(new Set(recorded().held)).toEqual(new Set(['a', 'control', 'mod', 'shift', 'alt']));
  });
});
