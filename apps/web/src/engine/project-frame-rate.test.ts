import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), register: vi.fn() }));
vi.mock('@/projects/host', () => ({ readProjectConfig: mocks.read, writeProjectConfig: mocks.write }));
vi.mock('@/projects/edits', () => ({ registerProjectSaveParticipant: mocks.register }));
import { mount } from '@diffusionstudio/reconciler';
import { Computed, FrameRate, Source, Workarea, createRuntimeWorld, getParentNode, serializeEntity, setFrameRate, setPlayhead } from '@diffusionstudio/runtime';
import { ProjectConfig, parseExportConfig } from './project-config';
import { frameRateChanges, mountAtFrameRate, parseProjectFrameRate, playheadTimes, restorePlayheads } from './project-frame-rate';
import { bundle, el } from './project-fixture';
import { authoredTime } from './timing';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';

afterAll(() => vi.unstubAllGlobals());

// Something of every kind of time a project holds: butted clips with a trim
// and a transition, a shape placed by a frame count, keyframes in seconds and
// in frames, a preset animation, a text with no end (16 s), a marker, and the
// scene's work area and playhead.
const project = () => el('Stage', 'stage', {}, [
  el('Scene', 'scene', { width: 1920, height: 1080, active: true, workarea: [1, 9.5], playhead: 2.5 }, [
    el('Sequence', 'v1', { name: 'V1' }, [
      el('Video', 'a', { src: 'a.mp4', start: 0, end: 4.1, transition: { type: 'dissolve', duration: 0.5 } }),
      el('Video', 'b', { src: 'b.mp4', start: 4.1, end: 9, sourceIn: 1.25 }),
    ]),
    el('Rect', 'box', { width: 100, height: 100, start: '48f', end: 7.3 }, [
      el('KeyframeTrack', 'track', { property: 'opacity' }, [
        el('Keyframe', 'k1', { time: 0, value: 0 }),
        el('Keyframe', 'k2', { time: '12f', value: 1 }),
        el('Keyframe', 'k3', { time: 1.7, value: 0.5 }),
      ]),
      el('Animation', 'fade', { type: 'fade', duration: 0.5 }),
    ]),
    el('Text', 'title', {}, [], 'Title'),
    el('Marker', 'flag', { time: 3.3 }),
  ]),
]);

const worlds: World[] = [];
const mounts: Mount[] = [];
let storage: Map<string, string>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.register.mockReturnValue(vi.fn());
  mocks.write.mockResolvedValue(undefined);
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
});

afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.dispose();
  for (const world of worlds.splice(0)) world.destroy();
});

function newWorld(): World {
  const world = createRuntimeWorld('project-frame-rate');
  worlds.push(world);
  return world;
}

/** Opens the project the way the editor does: its settings read, then the stage put up at their rate. */
async function open(settings: Record<string, unknown>): Promise<World> {
  mocks.read.mockResolvedValueOnce(settings);
  const world = newWorld();
  const config = new ProjectConfig(world, '/project');
  await config.load();
  mounts.push(mountAtFrameRate(bundle(project()), world, config.frameRate()));
  config.dispose();
  return world;
}

const find = (world: World, id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;

/** Every time the world holds, element by element: what an open at one rate must give back unchanged. */
function timing(world: World) {
  return world.query(Source).map((entity) => {
    // Ids are the world's own; the parent is named by its stamp instead.
    const record: Record<string, unknown> = { ...serializeEntity(entity) };
    for (const key of ['id', 'eid', 'ChildOf']) delete record[key];
    const parent = getParentNode(entity)?.get(Source)?.value;
    return { source: entity.get(Source)?.value, parent, computed: entity.get(Computed), workarea: entity.get(Workarea), record };
  }).sort((a, b) => String(a.source).localeCompare(String(b.source)));
}

describe("a project's frame rate", () => {
  it('opens a project that sets 24000/1001 at that rate, every time on its frames and "Nf" in its frames', async () => {
    const world = await open({ frameRate: '24000/1001' });
    expect(world.get(FrameRate)).toEqual({ value: 24000 / 1001, num: 24000, den: 1001 });

    const at = (seconds: number) => Math.round((seconds * 24000) / 1001);
    const computed = (id: string) => find(world, id).get(Computed)!;
    const record = (id: string) => serializeEntity(find(world, id));

    expect([computed('a').start, computed('a').end]).toEqual([0, at(4.1)]);
    // Butted at 4.1 s on either side, so still butted at 23.976.
    expect(computed('b').start).toBe(computed('a').end);
    expect([computed('b').end, record('b').Trim?.start]).toEqual([at(9), at(1.25)]);
    expect(record('a').Transition?.duration).toBe(at(0.5));
    expect([computed('box').start, computed('box').end]).toEqual([48, at(7.3)]);
    // What an edit reads back of the file is in the same frames.
    expect(authoredTime(world, find(world, 'box'), 'start')).toBe(48);
    expect([record('k1').Keyframe?.time, record('k2').Keyframe?.time, record('k3').Keyframe?.time]).toEqual([0, 12, at(1.7)]);
    expect(record('fade').Animation?.duration).toBe(at(0.5));
    expect(computed('title').duration).toBe(at(16));
    expect(record('flag').Marker?.time).toBe(at(3.3));
    expect(find(world, 'scene').get(Workarea)).toEqual({ start: at(1), end: at(9.5) });
    expect(computed('scene').localTime).toBe(at(2.5));
  });

  it('opens a project that sets none at 30, exactly as a project opened before there was a setting', async () => {
    const before = newWorld();
    mounts.push(mount(bundle(project()), before));

    for (const settings of [{}, { initialized: true, export: { scene: { format: 'mp4', video: { fps: 60 } } } }]) {
      const world = await open(settings);
      expect(world.get(FrameRate)).toEqual({ value: 30, num: 30, den: 1 });
      expect(timing(world)).toEqual(timing(before));
      // "48f" is 48 thirtieths, 1.6 s, as it always was.
      expect(find(world, 'box').get(Computed)?.start).toBe(48);
      expect(find(world, 'title').get(Computed)?.duration).toBe(480);
    }
  });

  it('opens a project whose rate is written upside down at 30, every clip as long as it was', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = newWorld();
    mounts.push(mount(bundle(project()), before));

    const world = await open({ frameRate: '1001/30000' });
    expect(world.get(FrameRate)).toEqual({ value: 30, num: 30, den: 1 });
    expect(timing(world)).toEqual(timing(before));
    expect(find(world, 'a').get(Computed)?.duration).toBe(123);
    warn.mockRestore();
  });

  it('takes the stage down for a new rate, since a live mount keeps the frames it was put up with', () => {
    const world = newWorld();
    const code = bundle(project());
    const first = mountAtFrameRate(code, world, { num: 30, den: 1 });
    const ntsc = { num: 24000, den: 1001 };
    expect(frameRateChanges(world, { num: 30, den: 1 })).toBe(false);
    expect(frameRateChanges(world, { num: 60, den: 2 })).toBe(false);
    expect(frameRateChanges(world, ntsc)).toBe(true);

    // The rate alone, on the mounted stage: every frame stays the old rate's.
    setFrameRate(world, ntsc);
    expect(find(world, 'box').get(Computed)?.end).toBe(Math.round(7.3 * 30));

    first.dispose();
    mounts.push(mountAtFrameRate(code, world, ntsc));
    expect(find(world, 'box').get(Computed)?.end).toBe(Math.round((7.3 * 24000) / 1001));
    expect(frameRateChanges(world, ntsc)).toBe(false);
  });

  it('keeps each playhead on the instant it was on when the stage goes up again at a new rate', () => {
    const world = newWorld();
    const code = bundle(el('Stage', 'stage', {}, [
      el('Scene', 'one', { width: 1920, height: 1080, active: true, playhead: 2.5 }, [el('Rect', 'r1', { width: 10, height: 10, end: 10 })]),
      el('Scene', 'two', { width: 1920, height: 1080 }, [el('Rect', 'r2', { width: 10, height: 10, end: 10 })]),
    ]));
    const first = mountAtFrameRate(code, world, { num: 30, den: 1 });
    // Moved since the file last heard (a step, playback): 1.5 s and 3.33 s.
    setPlayhead(world, find(world, 'one'), 45);
    setPlayhead(world, find(world, 'two'), 100);
    const times = playheadTimes(world);
    first.dispose();

    const ntsc = { num: 24000, den: 1001 };
    mounts.push(mountAtFrameRate(code, world, ntsc));
    // Up again from the file alone, a playhead is where the file last put it, or at the start.
    expect(find(world, 'one').get(Computed)?.localTime).toBe(Math.round((2.5 * 24000) / 1001));
    expect(find(world, 'two').get(Computed)?.localTime).toBe(0);

    restorePlayheads(world, times);
    // 1.5 s is frame 35.96 at 23.976, and 3.33 s frame 79.92: each on its nearest.
    const playhead = (id: string) => { const { localTime, localTimeInSeconds } = find(world, id).get(Computed)!; return { localTime, localTimeInSeconds }; };
    expect(playhead('one')).toEqual({ localTime: 36, localTimeInSeconds: expect.closeTo((36 * 1001) / 24000, 9) });
    expect(playhead('two')).toEqual({ localTime: 80, localTimeInSeconds: expect.closeTo((80 * 1001) / 24000, 9) });
  });

  it('reads a fraction or a number, and plays at 30 when the setting is not a rate', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseProjectFrameRate(undefined)).toEqual({ num: 30, den: 1 });
    expect(parseProjectFrameRate('24000/1001')).toEqual({ num: 24000, den: 1001 });
    expect(parseProjectFrameRate(23.976)).toEqual({ num: 24000, den: 1001 });
    expect(parseProjectFrameRate('25')).toEqual({ num: 25, den: 1 });
    expect(parseProjectFrameRate(60)).toEqual({ num: 60, den: 1 });
    expect(warn).not.toHaveBeenCalled();
    // A fraction written upside down is no rate either: at 0.03 fps every clip here would last no frame.
    for (const typo of ['fast', '24/0', 0, -30, true, { num: 24 }, '1001/30000', 0.5, '0.5']) {
      expect(parseProjectFrameRate(typo), JSON.stringify(typo)).toEqual({ num: 30, den: 1 });
    }
    expect(warn).toHaveBeenCalledTimes(9);
    warn.mockRestore();
  });
});

describe("setting a project's frame rate", () => {
  it('writes the rate the way diffusion.frameRate spells it, beside what the file already holds, and says so once written', async () => {
    mocks.read.mockResolvedValueOnce({ initialized: true, export: { scene: { format: 'mp4' } } });
    const config = new ProjectConfig(newWorld(), '/project');
    await config.load();
    expect(config.frameRateSet()).toBe(false);

    const heard: unknown[] = [];
    config.onFrameRateSet((rate) => heard.push({ rate, written: mocks.write.mock.calls.length }));
    await config.setFrameRate({ num: 24000, den: 1001 });
    expect(mocks.write).toHaveBeenLastCalledWith('/project', { initialized: true, export: { scene: { format: 'mp4' } }, frameRate: '24000/1001' });
    expect(heard).toEqual([{ rate: { num: 24000, den: 1001 }, written: 1 }]);
    expect([config.frameRate(), config.frameRateSet()]).toEqual([{ num: 24000, den: 1001 }, true]);

    await config.setFrameRate({ num: 25, den: 1 });
    expect(mocks.write).toHaveBeenLastCalledWith('/project', expect.objectContaining({ frameRate: 25 }));

    // Taken back (an undo of the rate a first video set): the file names none, and the project plays at 30.
    await config.setFrameRate(null);
    expect(mocks.write).toHaveBeenLastCalledWith('/project', { initialized: true, export: { scene: { format: 'mp4' } } });
    expect(heard.at(-1)).toEqual({ rate: { num: 30, den: 1 }, written: 3 });
    expect([config.frameRate(), config.frameRateSet()]).toEqual([{ num: 30, den: 1 }, false]);
    config.dispose();
  });

  it('counts a rate the project wrote as set, even one it plays at 30 for', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.read.mockResolvedValueOnce({ frameRate: 'fast' });
    const config = new ProjectConfig(newWorld(), '/project');
    await config.load();
    expect([config.frameRate(), config.frameRateSet()]).toEqual([{ num: 30, den: 1 }, true]);
    config.dispose();
    warn.mockRestore();
  });
});

describe("an export's frame rate", () => {
  it('reads a fraction or a decimal written as a string, and a number as it is', () => {
    const fps = (value: unknown) => parseExportConfig({ video: { fps: value } })?.video?.fps;
    expect(fps('30000/1001')).toBe(30000 / 1001);
    expect(fps('29.97')).toBe(30000 / 1001);
    expect(fps('24')).toBe(24);
    // A number exports at what it says, as it always has: 29.97 is not quite 30000/1001.
    expect(fps(29.97)).toBe(29.97);
    expect(fps(25)).toBe(25);
    expect(fps('fast')).toBeUndefined();
    expect(fps(undefined)).toBeUndefined();
  });
});
