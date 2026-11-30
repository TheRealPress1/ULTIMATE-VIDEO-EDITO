import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetLibrary, VideoAsset } from '@diffusionstudio/assets';
import type { World } from 'koota';
const mocks = vi.hoisted(() => ({ videoTrack: vi.fn(), canvases: vi.fn(), keyPacket: vi.fn(), disposed: vi.fn(), sinks: [] as Array<{ poolSize?: number }> }));
vi.mock('mediabunny', async (original) => ({ ...await original<typeof import('mediabunny')>(),
  Input: class { getPrimaryVideoTrack = mocks.videoTrack; dispose() { mocks.disposed(); } },
  EncodedPacketSink: class { getKeyPacket = mocks.keyPacket; },
  CanvasSink: class { canvases = mocks.canvases; constructor(_track: unknown, options: { poolSize?: number }) { mocks.sinks.push(options); } },
}));
vi.mock('../../../../packages/runtime/src/media/keyframe-index', () => ({ getKeyframeIndex: () => ({ floor: () => null }) }));
import { clearVideoTrackCache, takePreviewPaints, VideoBuffer } from '../../../../packages/runtime/src/media/video';
import { playbackSystem } from '../../../../packages/runtime/src/systems/playback';
import { createRuntimeWorld } from '../../../../packages/runtime/src/world/create-world';
import { createEntity } from '../../../../packages/runtime/src/actions/entities';
import { Active, AssetId, ChildOf, Computed, Geometry, Library, Paint, Playback, Root, Scene, Time } from '../../../../packages/runtime/src/traits';
import { PaintType } from '../../../../packages/runtime/src/constants';

const FPS = 30;

/** A canvas that remembers which frame was last drawn into it whole (a decoded picture carries its index). */
class Canvas {
  width: number; height: number; picture: number | null = null;
  constructor(width = 0, height = 0) { this.width = width; this.height = height; }
  getContext() {
    return { clearRect() {}, resetTransform() {}, translate() {}, rotate() {}, drawImage: (source: { frame?: number }) => { this.picture = source.frame ?? null; } };
  }
}
/** A decoded 4K frame, as WebCodecs hands one over. */
class Frame {
  readonly displayWidth = 3840; readonly displayHeight = 2160;
  constructor(readonly timestamp: number) {}
  close() {}
}
const micros = (index: number) => Math.round((index / FPS) * 1e6);
/** The keyframe at or before `seconds` of a source with one every `gop` frames, as the container's index gives it. */
const keyframeEvery = (gop: number) => async (seconds: number) => ({ timestamp: (Math.floor(Math.round(seconds * FPS) / gop) * gop) / FPS });

// What the export's reader yields from a seek on: every frame from there, at full size.
async function* fullFrames(start: number) {
  for (let index = Math.round(start * FPS); index < 300; index++) {
    yield { timestamp: index / FPS, duration: 1 / FPS, canvas: Object.assign(new Canvas(3840, 2160), { frame: index }) };
  }
}

const buffers: VideoBuffer[] = [];
const worlds: World[] = [];
function clip(id = 'a7s-4k'): VideoAsset {
  return { id, type: 'VIDEO', path: `clips/${id}.mov`, source: `/media/${id}.mov`, duration: 10, width: 3840, height: 2160, frameRate: FPS,
    stat: { size: 1, mtime: 1 }, handle: { getFile: async () => new File(['bytes'], `${id}.mov`) } } as VideoAsset;
}
/** A buffer whose own decoder never runs: the frames it decodes are handed to it with `decoded`. */
async function open(asset = clip(), proxy?: VideoAsset) {
  const buffer = new VideoBuffer(asset, proxy); buffers.push(buffer);
  await buffer.initialized;
  buffer.packetSink = { getKeyPacket: async () => null } as unknown as typeof buffer.packetSink;
  return buffer;
}
type Inner = { frameCallback(frame: Frame): void; shownFrame: number; holds: Map<number, number> };
const decoded = (buffer: VideoBuffer, ...indices: number[]) => indices.forEach((index) => (buffer as unknown as Inner).frameCallback(new Frame(micros(index))));
const shown = (buffer: VideoBuffer) => (buffer as unknown as Inner).shownFrame;
const holds = (buffer: VideoBuffer) => (buffer as unknown as Inner).holds;
const picture = (buffer: VideoBuffer) => buffer.toBitmap() as unknown as Canvas | null;

/**
 * A decoder taking 12 ms over each picture. With `reorder`, a picture comes out only once that many
 * more chunks are in, as a decoder of B-frames keeps its last ones until more packets push them out.
 */
function stubDecoder(reorder = 0) {
  vi.stubGlobal('VideoDecoder', class {
    static isConfigSupported = async () => ({ supported: true });
    state = 'unconfigured'; decodeQueueSize = 0;
    held: number[] = []; run = 0;
    constructor(private readonly init: { output(frame: Frame): void }) {}
    addEventListener() {}
    configure() { this.state = 'configured'; }
    reset() { this.state = 'unconfigured'; this.held = []; this.run++; }
    close() { this.state = 'closed'; }
    async flush() { this.release(0); }
    decode(chunk: { timestamp: number }) { this.held.push(chunk.timestamp); this.release(reorder); }
    release(keep: number) {
      const run = this.run;
      for (const timestamp of this.held.splice(0, Math.max(0, this.held.length - keep))) {
        setTimeout(() => { if (this.state === 'configured' && this.run === run) this.init.output(new Frame(timestamp)); }, 12);
      }
    }
  });
}
/** Hands `buffer` the packets of its ten-second clip, a keyframe every 30, leaving out the frames in `missing`. */
function feed(buffer: VideoBuffer, missing = new Set<number>()) {
  const packet = (index: number) => ({ type: index % 30 === 0 ? 'key' : 'delta', timestamp: index / FPS, microsecondTimestamp: micros(index),
    toEncodedVideoChunk: () => ({ type: index % 30 === 0 ? 'key' : 'delta', timestamp: micros(index) }) });
  buffer.packetSink = {
    getKeyPacket: async (seconds: number) => packet(Math.floor(Math.round(seconds * FPS) / 30) * 30),
    packets: async function* (start: { timestamp: number }) { for (let i = Math.round(start.timestamp * FPS); i < 300; i++) if (!missing.has(i)) yield packet(i); },
  } as unknown as typeof buffer.packetSink;
}

beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', Canvas);
  vi.stubGlobal('VideoFrame', Frame);
  vi.stubGlobal('VideoDecoder', class { static isConfigSupported = async () => ({ supported: true }); });
  mocks.videoTrack.mockResolvedValue({ getFirstTimestamp: async () => 0, getDecoderConfig: async () => ({ codec: 'avc1' }), rotation: 0 });
  mocks.canvases.mockImplementation(fullFrames);
  mocks.keyPacket.mockImplementation(keyframeEvery(30));
  mocks.sinks.length = 0;
  takePreviewPaints();
});
afterEach(() => {
  buffers.splice(0).forEach((buffer) => buffer.dispose());
  worlds.splice(0).forEach((world) => world.destroy());
  clearVideoTrackCache(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks();
});

describe('the picture of a 4K clip while playing', () => {
  it('is a tile of at most 720p, a neighbour within four frames standing in for one still decoding, and counted late', async () => {
    const buffer = await open();
    buffer.seekTo(100, FPS);

    decoded(buffer, 98);
    expect(picture(buffer)).toMatchObject({ width: 1280, height: 720 });
    expect(shown(buffer)).toBe(98);

    decoded(buffer, 100);
    buffer.toBitmap();
    expect(shown(buffer)).toBe(100);
    expect(takePreviewPaints()).toMatchObject({ exact: 1, late: 1 });
    expect(mocks.canvases).not.toHaveBeenCalled();
  });
});

describe('the picture of a 4K clip while paused', () => {
  it('waits for the exact frame, then shows it at the source\'s full resolution', async () => {
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(100, FPS);

    // Neighbours are no stand-in for the frame being looked at.
    decoded(buffer, 98, 99, 101);
    expect(buffer.toBitmap()).toBeNull();

    decoded(buffer, 100);
    expect(picture(buffer)).toMatchObject({ width: 1280, height: 720 });
    expect(shown(buffer)).toBe(100);

    await vi.waitFor(() => expect(picture(buffer)).toMatchObject({ width: 3840, height: 2160, picture: 100 }));
    // The export's own reader, drawing into one canvas the preview copies out of.
    expect(mocks.sinks).toEqual([{ poolSize: 1 }]);
    expect(takePreviewPaints()).toMatchObject({ exact: 0, late: 0 });
  });

  it('holds the full-resolution frame through a step until the next one lands, never a neighbour', async () => {
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(100, FPS);
    decoded(buffer, 100);
    await vi.waitFor(() => expect(picture(buffer)).toMatchObject({ width: 3840, picture: 100 }));

    buffer.seekTo(101, FPS);
    decoded(buffer, 102);
    expect(picture(buffer)).toMatchObject({ width: 3840, picture: 100 });

    decoded(buffer, 101);
    expect(picture(buffer)).toMatchObject({ width: 1280 });
    expect(shown(buffer)).toBe(101);
    await vi.waitFor(() => expect(picture(buffer)).toMatchObject({ width: 3840, picture: 101 }));
    // A step forward walks on with the reader it has.
    expect(mocks.canvases).toHaveBeenCalledOnce();
  });

  it('waits for the playhead to rest before decoding at full resolution', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const buffer = await open();
    buffer.setStill(true);
    for (let frame = 100; frame < 110; frame++) {
      buffer.seekTo(frame, FPS);
      await vi.advanceTimersByTimeAsync(40);
    }
    expect(mocks.canvases).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ width: 3840, picture: 109 }));
    expect(mocks.canvases).toHaveBeenCalledOnce();
  });

  it('decodes the original, not its playback copy', async () => {
    const original = clip('original');
    const proxy = { ...clip('proxy'), width: 1280, height: 720 };
    const readOriginal = vi.spyOn(original.handle, 'getFile');
    const buffer = await open(original, proxy);
    expect(readOriginal).not.toHaveBeenCalled();

    buffer.setStill(true);
    buffer.seekTo(100, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ width: 3840, picture: 100 }));
    expect(readOriginal).toHaveBeenCalled();
  });

  it('lets the full-resolution frame and its decoder go when playback starts', async () => {
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(100, FPS);
    decoded(buffer, 100);
    await vi.waitFor(() => expect(picture(buffer)).toMatchObject({ width: 3840 }));
    const disposed = mocks.disposed.mock.calls.length;

    buffer.setStill(false);
    expect(picture(buffer)).toMatchObject({ width: 1280, height: 720 });
    expect(buffer.stillCanvas).toMatchObject({ width: 0, height: 0 });
    expect(mocks.disposed.mock.calls.length).toBe(disposed + 1);
  });

  it('keeps to the tiles for good when the original cannot be read at full resolution', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.canvases.mockImplementation(() => { throw new Error('Unsupported codec'); });
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(100, FPS);
    decoded(buffer, 100);

    // Once may be the frame: the next rest tries again, with a reader of its own.
    await vi.waitFor(() => expect(mocks.canvases).toHaveBeenCalledOnce());
    expect(picture(buffer)).toMatchObject({ width: 1280, height: 720 });
    buffer.seekTo(101, FPS);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(mocks.sinks).toHaveLength(2);
    expect(warn.mock.calls[0]![0]).toContain('clips/a7s-4k.mov');

    buffer.seekTo(102, FPS);
    decoded(buffer, 102);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(mocks.canvases).toHaveBeenCalledTimes(2);
    expect(picture(buffer)).toMatchObject({ width: 1280, height: 720 });
  });

  it('shows a clip held past its source\'s last frame with that frame', async () => {
    const buffer = await open();
    buffer.setStill(true);
    // Ten seconds at 30 fps: frames 0 to 299.
    buffer.seekTo(300, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ width: 3840, picture: 299 }));
    expect(picture(buffer)).toMatchObject({ width: 3840, picture: 299 });
  });

  it('starts its reader again at the keyframe before a far jump, rather than drawing every frame up to it', async () => {
    const pulled: number[] = [];
    mocks.canvases.mockImplementation(async function* (start: number) {
      for await (const frame of fullFrames(start)) { pulled.push(frame.canvas.frame); yield frame; }
    });
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(10, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ picture: 10 }));

    pulled.length = 0;
    buffer.seekTo(290, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ width: 3840, picture: 290 }));
    expect(pulled).toEqual([290]);
    expect(mocks.canvases).toHaveBeenCalledTimes(2);
  });

  it('walks on to a far frame when no keyframe lies between, since starting again would decode from further back', async () => {
    // One keyframe for the whole clip, at frame 0.
    mocks.keyPacket.mockImplementation(keyframeEvery(300));
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(10, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ picture: 10 }));

    buffer.seekTo(200, FPS);
    await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ picture: 200 }));
    expect(mocks.canvases).toHaveBeenCalledOnce();
  });

  it('stops walking to a frame the playhead has left, and decodes the one it rests on now', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mocks.keyPacket.mockImplementation(keyframeEvery(300));
    // 40 ms over each frame at full resolution.
    const pulled: number[] = [];
    mocks.canvases.mockImplementation(async function* (start: number) {
      for await (const frame of fullFrames(start)) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        pulled.push(frame.canvas.frame);
        yield frame;
      }
    });
    const buffer = await open();
    buffer.setStill(true);
    buffer.seekTo(10, FPS);
    await vi.advanceTimersByTimeAsync(500);
    expect(buffer.stillCanvas).toMatchObject({ picture: 10 });

    // Walking the 280 frames would take longer than a paused clip keeps its decoder.
    buffer.seekTo(290, FPS);
    await vi.advanceTimersByTimeAsync(1000);
    buffer.seekTo(20, FPS);
    await vi.advanceTimersByTimeAsync(500);
    expect(buffer.stillCanvas).toMatchObject({ width: 3840, picture: 20 });
    expect(pulled.length).toBeLessThan(40);
  });

  it('ends the reader it leaves behind at each step back, and its last one when playback starts', async () => {
    let started = 0;
    let ended = 0;
    mocks.canvases.mockImplementation(async function* (start: number) {
      started++;
      try { yield* fullFrames(start); } finally { ended++; }
    });
    const buffer = await open();
    buffer.setStill(true);
    for (const frame of [200, 150, 100, 50]) {
      buffer.seekTo(frame, FPS);
      await vi.waitFor(() => expect(buffer.stillCanvas).toMatchObject({ picture: frame }));
    }
    expect({ started, ended }).toEqual({ started: 4, ended: 3 });

    buffer.setStill(false);
    await vi.waitFor(() => expect(ended).toBe(4));
  });
});

describe('decode times', () => {
  it('are measured from a chunk going in to its frame coming out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    stubDecoder();
    const buffer = await open();
    feed(buffer);

    buffer.seekTo(0, FPS);
    await vi.advanceTimersByTimeAsync(500);

    const { decodeMs } = takePreviewPaints();
    expect(decodeMs.length).toBeGreaterThan(10);
    expect(new Set(decodeMs)).toEqual(new Set([12]));
  });

  it('leave out the time a decoder keeps a frame waiting for the next packets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    stubDecoder(2);
    const buffer = await open();
    feed(buffer);
    buffer.seekTo(0, FPS);
    await vi.advanceTimersByTimeAsync(500);

    // Playing at 1x, the cache is filled ahead a few frames at a time, and the decoder keeps its
    // last two frames through each wait.
    for (let frame = 1; frame <= 120; frame++) {
      buffer.seekTo(frame, FPS);
      await vi.advanceTimersByTimeAsync(33);
    }

    const { decodeMs } = takePreviewPaints();
    expect(decodeMs.length).toBeGreaterThan(60);
    expect(new Set(decodeMs)).toEqual(new Set([12]));
  });
});

describe('the frames counted late while playing', () => {
  it('leave out a frame a variable-rate source holds, which is shown in place of a later neighbour', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    stubDecoder();
    const buffer = await open();
    // A screen recording that stood still for a third of a second: no frames of its own from 40 to 49.
    feed(buffer, new Set(Array.from({ length: 10 }, (_, i) => 40 + i)));
    buffer.seekTo(30, FPS);
    await vi.advanceTimersByTimeAsync(500);
    takePreviewPaints();

    const pictures: number[] = [];
    for (let frame = 31; frame <= 60; frame++) {
      buffer.seekTo(frame, FPS);
      await vi.advanceTimersByTimeAsync(1000 / FPS);
      buffer.toBitmap();
      pictures.push(shown(buffer));
    }

    expect(pictures).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, ...Array(10).fill(39), ...Array.from({ length: 11 }, (_, i) => 50 + i)]);
    expect(takePreviewPaints()).toMatchObject({ exact: 30, late: 0 });
  });

  it('still count the picture from before while a constant-rate source decodes, and find no gap where a decoder started again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    stubDecoder();
    const buffer = await open();
    feed(buffer);
    buffer.seekTo(30, FPS);
    await vi.advanceTimersByTimeAsync(500);
    buffer.toBitmap();
    takePreviewPaints();

    // A jump the cache has not reached: the frame from before stays up until the decoder catches up.
    buffer.seekTo(100, FPS);
    buffer.toBitmap();
    expect(shown(buffer)).toBe(30);
    await vi.advanceTimersByTimeAsync(100);
    buffer.toBitmap();
    expect(shown(buffer)).toBe(100);
    expect(takePreviewPaints()).toMatchObject({ exact: 1, late: 1 });
    // The decoder started again at frame 90, after handing back 49: that is no gap in the source.
    expect(holds(buffer).size).toBe(0);
  });
});

describe('the playback system', () => {
  function fixture() {
    const source = clip();
    const world = createRuntimeWorld('still-test'); worlds.push(world);
    world.set(Library, { get: (id: string) => id === source.id ? source : undefined } as AssetLibrary);
    const scene = createEntity(world);
    scene.add(Scene, Geometry, Playback, Active, ChildOf(world.get(Root)!));
    scene.set(Computed, { start: 0, end: 300, duration: 300 });
    const video = createEntity(world);
    video.add(Geometry, AssetId({ value: source.id }), Paint({ value: PaintType.VIDEO }), ChildOf(scene));
    video.set(Computed, { start: 0, end: 300 });
    return { world, scene, video };
  }

  it('asks a clip under the program monitor\'s paused playhead for its exact, full-resolution frame, and no other', () => {
    const setStill = vi.spyOn(VideoBuffer.prototype, 'setStill');
    const { world, scene, video } = fixture();

    playbackSystem(world);
    expect(setStill).toHaveBeenLastCalledWith(true);

    // Time passes in the tick: with none, a playhead at 0 reads as having run back to its start, which stops it.
    world.set(Time, { delta: 16 });
    scene.set(Playback, { playing: true });
    playbackSystem(world);
    expect(scene.get(Playback)?.playing).toBe(true);
    expect(setStill).toHaveBeenLastCalledWith(false);

    // Paused short of the clip, which is only being got ready.
    scene.set(Playback, { playing: false });
    video.set(Computed, { start: 10, end: 300 });
    playbackSystem(world);
    expect(setStill).toHaveBeenLastCalledWith(false);

    // On the clip again, in a scene the Board shows beside the one in the program monitor.
    video.set(Computed, { start: 0, end: 300 });
    playbackSystem(world);
    expect(setStill).toHaveBeenLastCalledWith(true);
    scene.remove(Active);
    playbackSystem(world);
    expect(setStill).toHaveBeenLastCalledWith(false);
  });
});
