/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';
import { engineInputSuspended, suspendEngineInput } from './suspend';

const releases: (() => void)[] = [];
const suspend = (...args: Parameters<typeof suspendEngineInput>) => {
  const release = suspendEngineInput(...args);
  releases.push(release);
  return release;
};

afterEach(() => releases.splice(0).forEach((release) => release()));

describe('suspending the engine’s keys', () => {
  it('holds while a suspension is held, and ends with it', () => {
    expect(engineInputSuspended()).toBe(false);
    const release = suspend();
    expect(engineInputSuspended()).toBe(true);
    release();
    expect(engineInputSuspended()).toBe(false);
  });

  it('lasts until the last of several is released, whichever order they go in', () => {
    const first = suspend();
    const second = suspend();
    first();
    expect(engineInputSuspended()).toBe(true);
    second();
    expect(engineInputSuspended()).toBe(false);
  });

  it('counts a release made twice once, so it cannot end another’s suspension', () => {
    const first = suspend();
    const second = suspend();
    first();
    first();
    expect(engineInputSuspended()).toBe(true);
    second();
    expect(engineInputSuspended()).toBe(false);
  });

  it('empties what the engine holds down as it starts, so no key stays down under it', () => {
    const keys = { held: new Set(['shift', ' ', 'mod']), pressed: new Set(['delete']) };
    suspend(keys);
    expect([...keys.held]).toEqual([]);
    expect([...keys.pressed]).toEqual([]);
  });
});
