import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { mount } from '@diffusionstudio/reconciler';
import { Computed, FrameRate, Source, createEntity, createRuntimeWorld } from '@diffusionstudio/runtime';
import { bundle, el } from './project-fixture';

import type { Mount } from '@diffusionstudio/reconciler';
import type { World } from 'koota';

afterAll(() => vi.unstubAllGlobals());

let world: World | undefined;
let mounted: Mount | undefined;

afterEach(() => {
  mounted?.dispose();
  world?.destroy();
  world = mounted = undefined;
});

// Everything with nothing to measure its length by, side by side: a shape and
// a text with no `end`, a still, an empty group, and a caption with no
// transcript that starts after its parent has ended, so has no span to follow.
const project = () => el('Stage', 'stage', {}, [
  el('Scene', 'scene', { width: 1920, height: 1080, active: true }, [
    el('Rect', 'shape', { width: 100, height: 100 }),
    el('Text', 'title', {}, [], 'Title'),
    el('Image', 'still', { src: 'still.png' }),
    el('Group', 'empty', {}),
    el('Group', 'short', { end: 5 }, [el('Captions', 'words', { start: 10 })]),
  ]),
]);

function durations(rate: number) {
  world = createRuntimeWorld('default-duration');
  world.set(FrameRate, { value: rate });
  mounted = mount(bundle(project()), world);
  const duration = (id: string) => world!.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!.get(Computed)?.duration;
  return {
    shape: duration('shape'), title: duration('title'), still: duration('still'), empty: duration('empty'), words: duration('words'),
    // The length a node is born with, before anything places it.
    spawned: createEntity(world).get(Computed)?.duration,
  };
}

describe('a node with nothing to measure its length by', () => {
  it.each([[24, 384], [30, 480], [60, 960], [30000 / 1001, 480], [24000 / 1001, 384]])('lasts 16 s at %d fps', (rate, frames) => {
    expect(durations(rate)).toEqual({ shape: frames, title: frames, still: frames, empty: frames, words: frames, spawned: frames });
  });
});
