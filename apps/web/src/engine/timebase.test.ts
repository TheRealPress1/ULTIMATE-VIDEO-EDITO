import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { renderAuthored } from '@diffusionstudio/reconciler';
import { Computed, Library, Source, createRuntimeWorld, frameRateOf } from '@diffusionstudio/runtime';
import { getDocumentEditor } from './editor';
import { mountAtFrameRate } from './project-frame-rate';
import { bundle, el } from './project-fixture';
import {
  FrameRateAdoption, adoptionRateOf, clipFramesAt, listClipNames, nearestStandardRate, planTimebaseChange,
  projectClips, timebaseLabel, timebaseOptions, timebaseStep,
} from './timebase';

import type { Asset, AssetLibrary, VideoAsset } from '@diffusionstudio/assets';
import type { Mount } from '@diffusionstudio/reconciler';
import type { Rational } from '@diffusionstudio/runtime';
import type { Spec } from './project-fixture';
import type { Entity, World } from 'koota';

afterAll(() => vi.unstubAllGlobals());

const rate = (num: number, den = 1): Rational => ({ num, den });
const NTSC_24 = rate(24000, 1001);
const NTSC_30 = rate(30000, 1001);

const worlds: World[] = [];
const mounts: Mount[] = [];
afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.dispose();
  for (const world of worlds.splice(0)) world.destroy();
});

/** A video asset as the library holds it; `fraction` absent is one probed before fractions were recorded. */
const video = (path: string, frameRate: number, fraction?: string): VideoAsset => ({
  id: `id-${path}`, type: 'VIDEO', path, source: `/footage/${path}`, mimeType: 'video/mp4', createdAt: '', duration: 20,
  width: 1920, height: 1080, frameRate, bitRate: 1, ...(fraction ? { frameRateFraction: fraction } : {}),
  handle: { getFile: async () => new File([], path) },
} as VideoAsset);

/** Puts `root` up at `at` in a world of its own, with `assets` in its library. */
function open(root: Spec, at: Rational, assets: Asset[] = []): World {
  const world = createRuntimeWorld('timebase');
  worlds.push(world);
  world.set(Library, { get: (key: string) => assets.find((asset) => asset.id === key || asset.path === key) } as unknown as AssetLibrary);
  mounts.push(mountAtFrameRate(bundle(root), world, at));
  return world;
}

const find = (world: World, id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
const scene = (children: Spec[]) => el('Stage', 'stage', {}, [el('Scene', 'scene', { width: 1920, height: 1080, active: true }, children)]);

// Clips of every kind of length at 30: a one-frame flash that lands its in
// and out on the same frame at 24 (frames 2 and 3 of 30 are 1.6 and 2.4 of
// 24), one that keeps a frame there (frames 1 and 2), a cut in frames, a
// trimmed source window, a title with no end and a sequence of two.
const cut = () => scene([
  el('Rect', 'flash', { name: 'Flash', width: 10, height: 10, start: 2 / 30, end: 3 / 30 }),
  el('Rect', 'blip', { name: 'Blip', width: 10, height: 10, start: 1 / 30, end: 2 / 30 }),
  el('Rect', 'counted', { name: 'Counted', width: 10, height: 10, start: '10f', end: '11f' }),
  el('Video', 'window', { name: 'Window', src: 'a.mp4', width: 10, height: 10, start: 1, sourceIn: 2, sourceOut: 2 + 1 / 30 }),
  el('Text', 'title', { name: 'Title' }, [], 'Title'),
  el('Sequence', 'v1', { name: 'V1' }, [
    el('Video', 'a', { src: 'a.mp4', start: 0, end: 4.1 }),
    el('Video', 'b', { src: 'a.mp4', start: 4.1, end: 9, sourceIn: 1.25 }),
  ]),
]);
const footage = [video('a.mp4', 30, '30/1')];

describe('the Timebase control', () => {
  it('offers the eight rates an editor works at, and the project\'s own when it is another', () => {
    expect(timebaseOptions(rate(30)).map(timebaseLabel)).toEqual(['23.976 fps', '24 fps', '25 fps', '29.97 fps', '30 fps', '50 fps', '59.94 fps', '60 fps']);
    expect(timebaseOptions(NTSC_24)).toHaveLength(8);
    expect(timebaseOptions(rate(48)).map(timebaseLabel).at(-1)).toBe('48 fps');
  });

  it('names the clips that would vanish, a few and how many more', () => {
    const world = open(cut(), rate(30), footage);
    const named = (...ids: string[]) => ids.map((id) => find(world, id));
    expect(listClipNames(named('flash'))).toBe('Flash');
    expect(listClipNames(named('flash', 'blip'))).toBe('Flash and Blip');
    expect(listClipNames(named('flash', 'blip', 'counted', 'window', 'title'))).toBe('Flash, Blip, Counted and 2 more');
  });
});

describe('a change of timebase', () => {
  it('says how long each clip will be, as the stage put up again at the new rate makes it', () => {
    const world = open(cut(), rate(30), footage);
    for (const to of [rate(24), NTSC_24, rate(25), NTSC_30, rate(50), rate(60)]) {
      const again = open(cut(), to, footage);
      for (const id of ['flash', 'blip', 'counted', 'window', 'a', 'b']) {
        expect(clipFramesAt(find(world, id), to), `${id} at ${to.num}/${to.den}`).toBe(find(again, id).get(Computed)?.duration);
      }
    }
    // A title and a sequence take their length from what is not authored, which a rate does not shorten.
    expect(clipFramesAt(find(world, 'title'), rate(24))).toBeUndefined();
    expect(clipFramesAt(find(world, 'v1'), rate(24))).toBeUndefined();
  });

  it('is refused while a clip would land its in and out on the same frame, and names it', () => {
    const world = open(cut(), rate(30), footage);
    expect(find(world, 'flash').get(Computed)?.duration).toBe(1);
    // Put up at 24, the flash is gone: what the refusal keeps from happening.
    expect(find(open(cut(), rate(24), footage), 'flash').get(Computed)?.duration).toBe(0);

    const step = timebaseStep(world, rate(24));
    expect(step.kind).toBe('refuse');
    expect(step.kind === 'refuse' && step.collapsing.map((clip) => clip.get(Source)?.value)).toEqual(['index.tsx:flash']);
    // At 60 and 50 every clip keeps a frame or more.
    expect(planTimebaseChange(world, rate(60)).collapsing).toEqual([]);
    expect(planTimebaseChange(world, rate(50)).collapsing).toEqual([]);
  });

  it('asks first when clips will snap to the new frames, and goes straight there on an empty stage', () => {
    const world = open(cut(), rate(30), footage);
    expect(timebaseStep(world, rate(60))).toEqual({ kind: 'confirm', clips: 8 });
    expect(timebaseStep(world, rate(30))).toEqual({ kind: 'none' });
    expect(timebaseStep(world, rate(60, 2))).toEqual({ kind: 'none' });

    const empty = open(scene([]), rate(30));
    expect(projectClips(empty)).toEqual([]);
    expect(timebaseStep(empty, NTSC_24)).toEqual({ kind: 'apply' });
  });

  it('counts a cut written in frames at the rate it will be read at', () => {
    const world = open(cut(), rate(30), footage);
    // "10f" to "11f" is one frame at any rate.
    expect(clipFramesAt(find(world, 'counted'), rate(24))).toBe(1);
    expect(clipFramesAt(find(world, 'counted'), rate(60))).toBe(1);
  });
});

describe('the rate a new project takes from its first video', () => {
  it('is the standard rate within 0.1% of the video\'s', () => {
    expect(nearestStandardRate(24000 / 1001)).toEqual(NTSC_24);
    expect(nearestStandardRate(23.976)).toEqual(NTSC_24);
    expect(nearestStandardRate(29.97)).toEqual(NTSC_30);
    expect(nearestStandardRate(30)).toEqual(rate(30));
    expect(nearestStandardRate(25.02)).toEqual(rate(25));
    expect(nearestStandardRate(25.05)).toBeUndefined();
    expect(nearestStandardRate(48)).toBeUndefined();
  });

  it('is the container\'s exact fraction for any other rate, and nothing from an average alone', () => {
    expect(adoptionRateOf(video('a.mp4', 23.97602397602397, '24000/1001'))).toEqual(NTSC_24);
    expect(adoptionRateOf(video('a.mp4', 47.99, '48/1'))).toEqual(rate(48));
    expect(adoptionRateOf(video('a.mp4', 12.5, '25/2'))).toEqual(rate(25, 2));
    // A phone's variable rate, recorded at 30.
    expect(adoptionRateOf(video('a.mp4', 29.83, '30/1'))).toEqual(rate(30));
    // Probed before fractions were recorded: a standard rate, or nothing.
    expect(adoptionRateOf(video('a.mp4', 29.97002997002997))).toEqual(NTSC_30);
    expect(adoptionRateOf(video('a.mp4', 29.83))).toBeUndefined();
    expect(adoptionRateOf({ ...video('a.mp4', 30), type: 'AUDIO' } as unknown as Asset)).toBeUndefined();
  });

  it('is taken once, from the first video put on an empty project that names no rate', () => {
    const clip = video('clip.mp4', 24000 / 1001, '24000/1001');
    const world = open(scene([]), rate(30), [clip]);
    const adopted: unknown[] = [];
    let rateSet = false;
    const adoption = new FrameRateAdoption({ rateSet: () => rateSet, adopt: (found) => adopted.push(found) });
    adoption.mounted(world);

    adoption.changed(world);
    expect(adopted).toEqual([]);

    const editor = getDocumentEditor(world);
    editor.insertElement(find(world, 'scene'), () => renderAuthored({ tag: 'video', props: { name: 'Interview', src: 'clip.mp4', width: 1920, height: 1080 }, children: [] }));
    adoption.changed(world);
    expect(adopted).toEqual([{ rate: NTSC_24, clip: expect.anything(), name: 'Interview' }]);

    // Once: a second video, or the same one moved, does not set it again.
    editor.insertElement(find(world, 'scene'), () => renderAuthored({ tag: 'video', props: { src: 'clip.mp4', width: 1920, height: 1080 }, children: [] }));
    adoption.changed(world);
    expect(adopted).toHaveLength(1);

    // Nor does a project that has named a rate, or had clips when it opened.
    rateSet = true;
    adoption.mounted(open(scene([]), rate(30), [clip]));
    rateSet = false;
    const cutAlready = open(cut(), rate(30), [...footage, clip]);
    adoption.mounted(cutAlready);
    getDocumentEditor(cutAlready).insertElement(find(cutAlready, 'scene'), () => renderAuthored({ tag: 'video', props: { src: 'clip.mp4', width: 1920, height: 1080 }, children: [] }));
    adoption.changed(cutAlready);
    expect(adopted).toHaveLength(1);
    expect(frameRateOf(cutAlready)).toEqual(rate(30));
  });

  it('is not taken when the first clip is no video, or a video at the project\'s rate', () => {
    const clip = video('clip.mp4', 24, '24/1');
    const adopted: unknown[] = [];
    const adoption = new FrameRateAdoption({ rateSet: () => false, adopt: (found) => adopted.push(found) });

    const titled = open(scene([]), rate(30), [clip]);
    adoption.mounted(titled);
    getDocumentEditor(titled).insertElement(find(titled, 'scene'), () => renderAuthored({ tag: 'text', props: {}, text: 'Title', children: [] }));
    adoption.changed(titled);
    getDocumentEditor(titled).insertElement(find(titled, 'scene'), () => renderAuthored({ tag: 'video', props: { src: 'clip.mp4', width: 1920, height: 1080 }, children: [] }));
    adoption.changed(titled);

    const same = open(scene([]), rate(24), [clip]);
    adoption.mounted(same);
    getDocumentEditor(same).insertElement(find(same, 'scene'), () => renderAuthored({ tag: 'video', props: { src: 'clip.mp4', width: 1920, height: 1080 }, children: [] }));
    adoption.changed(same);
    expect(adopted).toEqual([]);
  });
});
