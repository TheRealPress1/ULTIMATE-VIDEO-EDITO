import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { renderAuthored } from '@diffusionstudio/reconciler';
import { Computed, Library, LoadRequest, Source, assetSystem, createRuntimeWorld } from '@diffusionstudio/runtime';
import { getDocumentEditor } from './editor';
import { applyExternalEdit, stageSays } from './external-edit';
import { getEditHistory } from './history';
import { mountAtFrameRate } from './project-frame-rate';
import { bundle, el } from './project-fixture';
import {
  FrameRateAdoption, adoptionRateOf, clipFramesAt, clipName, clipsTimedInFrames, listClipNames, nearestStandardRate,
  onMediaSettled, planTimebaseChange, projectClips, timebaseChangeNote, timebaseLabel, timebaseOptions, timebaseStep,
} from './timebase';

import type { Asset, AssetLibrary, VideoAsset } from '@diffusionstudio/assets';
import type { Mount } from '@diffusionstudio/reconciler';
import type { Rational } from '@diffusionstudio/runtime';
import type { Spec } from './project-fixture';
import type { Adoption } from './timebase';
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

/** Puts a video of `src` on the scene by hand, as a drop from the Project panel does. */
const drop = (world: World, src: string, name?: string): Entity[] => getDocumentEditor(world).insertElement(find(world, 'scene'), () =>
  renderAuthored({ tag: 'video', props: { ...(name ? { name } : {}), src, width: 1920, height: 1080 }, children: [] }));

/** What the adoption did to a project: the rate the project names, and every adoption it was told of. */
type ProjectState = { named: Rational | undefined; adopted: Adoption[] };

/** A project as the adoption sees it, naming `named` (none when absent), with an adoption for it. */
function newProject(named?: Rational): { state: ProjectState; adoption: FrameRateAdoption } {
  const state: ProjectState = { named, adopted: [] };
  const adoption = new FrameRateAdoption({
    rateSet: () => state.named !== undefined,
    rate: () => state.named ?? rate(30),
    adopt: (found) => {
      state.adopted.push(found);
      state.named = found.rate;
    },
    // As the config does, the rate is set once the file has been read: not before the check a redo's insert queues.
    setRate: async (to) => {
      await Promise.resolve();
      state.named = to ?? undefined;
    },
  });
  return { state, adoption };
}

/** Lets what an undo or redo set going finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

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
    expect(listClipNames(world, named('flash'))).toBe('Flash');
    expect(listClipNames(world, named('flash', 'blip'))).toBe('Flash and Blip');
    expect(listClipNames(world, named('flash', 'blip', 'counted', 'window', 'title'))).toBe('Flash, Blip, Counted and 2 more');
  });

  it('calls an unnamed clip by the file it shows, a title by its words, and anything else by its id, never by its tag', () => {
    const world = open(scene([
      el('Video', 'interview', { src: 'a-roll/interview.mp4', start: '10f', end: 4 }),
      el('Video', 'k3f9x1', { src: 'b-roll/drone.mp4', start: 4, end: '200f' }),
      el('Rect', 'plate', { width: 10, height: 10, end: 4 }, [el('VideoPaint', 'paint', { src: '/footage/plate.mov' })]),
      el('Text', 'title', { start: '3f', end: 2 }, [], 'Welcome to the very first episode of the show'),
      el('Rect', 'wipe', { width: 10, height: 10, start: '5f', end: 2 }),
    ]), rate(30), [video('a-roll/interview.mp4', 30, '30/1')]);
    const name = (id: string) => clipName(world, find(world, id));

    // Found in the library, and still being found: its file either way.
    expect(name('interview')).toBe('interview.mp4');
    expect(name('k3f9x1')).toBe('drone.mp4');
    expect(name('plate')).toBe('plate.mov');
    expect(name('title')).toBe('“Welcome to the very first episo…”');
    expect(name('wipe')).toBe('wipe');

    const note = timebaseChangeNote(world, clipsTimedInFrames(world));
    expect(note).toContain(' interview.mp4, drone.mp4, “Welcome to the very first episo…” and 1 more are timed in frames');
    expect(note).not.toMatch(/\bvideo\b/);
  });

  it('tells pieces of one file apart by their ids', () => {
    const world = open(scene([
      el('Video', 'a1', { src: 'interview.mp4', start: 0, end: '40f' }),
      el('Video', 'a2', { src: 'interview.mp4', start: '40f', end: 3, sourceIn: 2 }),
      el('Video', 'b', { src: 'drone.mp4', start: 3, end: '120f' }),
    ]), rate(30), [video('interview.mp4', 30, '30/1'), video('drone.mp4', 30, '30/1')]);
    expect(listClipNames(world, clipsTimedInFrames(world))).toBe('interview.mp4 (a1), interview.mp4 (a2) and drone.mp4');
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
    expect(timebaseStep(world, rate(60))).toEqual({ kind: 'confirm', clips: 8, framed: [find(world, 'counted')] });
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

  it('names the clips timed in frames, which move with the rate where a time in seconds keeps its place', () => {
    const world = open(scene([
      el('Rect', 'seconds', { name: 'Seconds', width: 10, height: 10, start: 1, end: 2 }),
      el('Text', 'caption', { name: 'Caption', start: '45f', end: '90f' }, [], 'Caption'),
      el('Text', 'faded', { name: 'Faded', start: 1, end: 3 }, [el('Animation', 'fade', { type: 'fade', duration: '15f' })], 'Faded'),
      el('Rect', 'keyed', { name: 'Keyed', width: 10, height: 10, end: 4 }, [
        el('KeyframeTrack', 'track', { property: 'opacity' }, [el('Keyframe', 'k1', { time: 0, value: 0 }), el('Keyframe', 'k2', { time: '12f', value: 1 })]),
      ]),
      el('Group', 'group', { name: 'Group' }, [el('Rect', 'inner', { name: 'Inner', width: 10, height: 10, start: '3f', end: 2 })]),
      el('Video', 'dissolved', { name: 'Dissolved', src: 'a.mp4', start: 0, end: 4, transition: { type: 'dissolve', duration: '8f' } }),
    ]), rate(30), footage);
    const framed = clipsTimedInFrames(world);
    expect(framed.map((clip) => clipName(world, clip))).toEqual(['Caption', 'Faded', 'Keyed', 'Inner', 'Dissolved']);
    // "45f" is 1.5 s at 30 and 1.875 s at 24: the caption lasts its 45 frames there.
    expect(clipFramesAt(find(world, 'caption'), rate(24))).toBe(45);

    expect(timebaseStep(world, rate(24))).toEqual({ kind: 'confirm', clips: 7, framed });
    expect(timebaseChangeNote(world, [])).toBe('Cuts snap to the nearest frame at the new rate. Times written in seconds keep their place, so changing back puts them where they were.');
    expect(timebaseChangeNote(world, framed.slice(0, 1))).toMatch(/ Caption is timed in frames \("45f"\), which keep their count rather than their place, so it moves with the rate\.$/);
    expect(timebaseChangeNote(world, framed)).toMatch(/ Caption, Faded, Keyed and 2 more are timed in frames .* so they move with the rate\.$/);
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
    const { state, adoption } = newProject();
    adoption.mounted(world);

    adoption.changed(world);
    expect(state.adopted).toEqual([]);

    drop(world, 'clip.mp4', 'Interview');
    adoption.changed(world);
    expect(state.adopted).toEqual([{ rate: NTSC_24, clip: expect.anything(), name: 'Interview' }]);

    // Once: a second video, or the same one moved, does not set it again.
    drop(world, 'clip.mp4');
    adoption.changed(world);
    expect(state.adopted).toHaveLength(1);
  });

  it('names an unnamed video by its file, for the toast that says what the timeline was set to match', () => {
    const world = open(scene([]), rate(30), [video('b-roll/drone.mp4', 24000 / 1001, '24000/1001')]);
    const { state, adoption } = newProject();
    adoption.mounted(world);
    drop(world, 'b-roll/drone.mp4');
    adoption.changed(world);
    expect(state.adopted).toEqual([{ rate: NTSC_24, clip: expect.anything(), name: 'drone.mp4' }]);
  });

  it('is never taken by a project that names a rate, or had clips when it opened', () => {
    const clip = video('clip.mp4', 24000 / 1001, '24000/1001');
    const attempt = (named: Rational | undefined, root: Spec, change?: (state: ProjectState) => void) => {
      const world = open(root, rate(30), [...footage, clip]);
      const { state, adoption } = newProject(named);
      adoption.mounted(world);
      change?.(state);
      drop(world, 'clip.mp4');
      adoption.changed(world);
      return state.adopted;
    };
    // Named when it opens, and still when the video goes on.
    expect(attempt(rate(30), scene([]))).toEqual([]);
    // Named when it opens, and the setting taken out by hand before the video: what it said when it opened was the user's.
    expect(attempt(rate(30), scene([]), (state) => { state.named = undefined; })).toEqual([]);
    // Named after it opened, before the first video.
    expect(attempt(undefined, scene([]), (state) => { state.named = rate(25); })).toEqual([]);
    // Cut already.
    expect(attempt(undefined, cut())).toEqual([]);
  });

  it('is not taken when the first clip is no video, or a video at the project\'s rate', () => {
    const clip = video('clip.mp4', 24, '24/1');

    const titled = open(scene([]), rate(30), [clip]);
    const first = newProject();
    first.adoption.mounted(titled);
    getDocumentEditor(titled).insertElement(find(titled, 'scene'), () => renderAuthored({ tag: 'text', props: {}, text: 'Title', children: [] }));
    first.adoption.changed(titled);
    drop(titled, 'clip.mp4');
    first.adoption.changed(titled);
    expect(first.state.adopted).toEqual([]);

    const same = open(scene([]), rate(24), [clip]);
    const second = newProject();
    second.adoption.mounted(same);
    drop(same, 'clip.mp4');
    second.adoption.changed(same);
    expect(second.state.adopted).toEqual([]);
  });

  it('is taken from the first scene an agent writes into a new project, though that goes up as a new stage', () => {
    const clip = video('b-roll/drone.mp4', 24000 / 1001, '24000/1001');
    // What `open` writes into a new folder: a stage and no scene.
    const starter = el('Stage', 'stage', { background: '#161616' });
    const world = open(starter, rate(30), [clip]);
    const { state, adoption } = newProject();
    adoption.mounted(world);

    const written = bundle(el('Stage', 'stage', { background: '#161616' }, [
      el('Scene', 'scene', { width: 1920, height: 1080, active: true }, [el('Video', 'drone', { name: 'Drone', src: 'b-roll/drone.mp4' })]),
    ]));
    expect(applyExternalEdit(world, mounts.at(-1)!, written)).toEqual({ applied: false, reason: 'scenes were added, removed or reordered' });
    mounts.pop()!.dispose();
    mounts.push(mountAtFrameRate(written, world, rate(30)));
    adoption.mounted(world);
    expect(state.adopted).toEqual([{ rate: NTSC_24, clip: find(world, 'drone'), name: 'Drone' }]);
  });

  it('waits for a clip whose file is still being found, and takes the rate once it is', async () => {
    const clip = video('clip.mp4', 24000 / 1001, '24000/1001');
    const world = createRuntimeWorld('timebase');
    worlds.push(world);
    // A file the library has yet to probe: known by its id once found, and by no path until then.
    let found: (asset: Asset) => void = () => {};
    world.set(Library, {
      get: (key: string) => (key === clip.id ? clip : undefined),
      resolve: () => new Promise<Asset>((resolve) => { found = resolve; }),
    } as unknown as AssetLibrary);
    const live = mountAtFrameRate(bundle(scene([])), world, rate(30));
    mounts.push(live);
    const { state, adoption } = newProject();
    adoption.mounted(world);
    const stop = onMediaSettled(world, () => adoption.changed(world));

    // An agent names the file by its absolute path; the edit is made in place.
    const written = scene([el('Video', 'clip', { name: 'Clip', src: '/footage/clip.mp4', width: 1920, height: 1080 })]);
    expect(applyExternalEdit(world, live, bundle(written))).toMatchObject({ applied: true });
    expect(find(world, 'clip').has(LoadRequest)).toBe(true);
    adoption.changed(world);
    assetSystem(world);
    adoption.changed(world);
    expect(state.adopted).toEqual([]);

    found(clip);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.adopted).toEqual([{ rate: NTSC_24, clip: find(world, 'clip'), name: 'Clip' }]);
    stop();
  });

  it('is taken back by an undo of the drop that set it, and set again by its redo', async () => {
    const world = open(scene([]), rate(30), [video('clip.mp4', 24000 / 1001, '24000/1001'), video('other.mp4', 25, '25/1')]);
    const history = getEditHistory(world);
    history.reset();
    const { state, adoption } = newProject();
    adoption.mounted(world);
    const names = () => projectClips(world).map((clip) => clipName(world, clip));

    drop(world, 'clip.mp4', 'Interview');
    // The drop is a step once the handler that made it is done.
    await Promise.resolve();
    adoption.changed(world);
    expect(state.named).toEqual(NTSC_24);

    history.undo();
    expect(names()).toEqual([]);
    await settled();
    expect(state.named).toBeUndefined();

    history.redo();
    expect(names()).toEqual(['Interview']);
    // Quietly: the check the redo's insert sets off is no new adoption, and says nothing.
    adoption.changed(world);
    await settled();
    expect(state.named).toEqual(NTSC_24);
    expect(state.adopted).toHaveLength(1);

    // Undone again, the project is as new as it was: the next video sets the rate.
    history.undo();
    await settled();
    drop(world, 'other.mp4', 'Other');
    await Promise.resolve();
    adoption.changed(world);
    expect(state.adopted.map((found) => found.rate)).toEqual([NTSC_24, rate(25)]);

    // A rate picked since is the user's, and an undo of the drop leaves it.
    state.named = rate(60);
    history.undo();
    await settled();
    expect(names()).toEqual([]);
    expect(state.named).toEqual(rate(60));
    drop(world, 'clip.mp4');
    adoption.changed(world);
    expect(state.adopted).toHaveLength(2);
  });
});

describe('the undo history across a new rate', () => {
  it('carries over when the stage said what the file says, so the drop that set the rate can be undone', async () => {
    const world = open(scene([]), rate(30), [video('clip.mp4', 24000 / 1001, '24000/1001')]);
    const history = getEditHistory(world);
    history.reset();
    const editor = getDocumentEditor(world);
    const [dropped] = drop(world, 'clip.mp4', 'Interview');
    await Promise.resolve();

    const written = bundle(scene([el('Video', 'interview', { name: 'Interview', src: 'clip.mp4', width: 1920, height: 1080 })]));
    // Not the stage the file says until the write has named the clip.
    expect(stageSays(world, written)).toBe(false);
    editor.restamp({ [dropped!.get(Source)!.value]: 'index.tsx:interview' });
    expect(stageSays(world, written)).toBe(true);
    expect(stageSays(world, bundle(scene([])))).toBe(false);
    expect(stageSays(world, bundle(scene([el('Video', 'interview', { name: 'Interview', src: 'clip.mp4', width: 1280, height: 1080 })])))).toBe(false);

    // Put up again at the clip's rate, the same elements under the same stamps: the drop is still a step.
    mounts.pop()!.dispose();
    mounts.push(mountAtFrameRate(written, world, NTSC_24));
    expect(projectClips(world)).toHaveLength(1);
    history.undo();
    expect(projectClips(world)).toEqual([]);
  });
});
