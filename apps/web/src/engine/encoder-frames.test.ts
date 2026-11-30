import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// The encoder's own loop, run in Node: the browser pieces it drives are
// stand-ins that record what they are handed. The canvas draws nothing, the
// audio graph renders what its worklet is let through, quantum by quantum,
// and mediabunny's encoders are the recorder below.
const recorded = vi.hoisted(() => ({
	frames: [] as { timestamp: number; duration: number; playhead: number }[],
	videoTracks: [] as unknown[],
	contextLength: 0,
	samples: [] as Float32Array[],
	playhead: (): number => 0,
}));

vi.hoisted(() => {
	const anything = (): unknown => new Proxy(function () {}, {
		// Not a thenable: anything awaited would wait for ever.
		get: (_, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => 0 : anything()),
		apply: () => anything(),
		construct: () => anything() as object,
		set: () => true,
	});
	class Canvas { width = 2; height = 2; getContext() { return anything(); } }
	vi.stubGlobal('HTMLCanvasElement', Canvas);
	for (const name of ['DOMMatrix', 'Path2D', 'OffscreenCanvas']) vi.stubGlobal(name, anything());
	for (const name of ['HTMLImageElement', 'HTMLElement', 'Element', 'Text', 'ResizeObserver']) vi.stubGlobal(name, class {});
	vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });

	const QUANTUM = 128;
	const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } });
	let worklet: { credit: Uint32Array; channels: number; port: { onmessage: ((event: { data: Float32Array }) => void) | null; postMessage(message: unknown): void } } | undefined;

	vi.stubGlobal('AudioWorkletNode', class {
		port = {
			onmessage: null as ((event: { data: Float32Array }) => void) | null,
			postMessage: () => queueMicrotask(() => this.port.onmessage?.({ data: new Float32Array(0) })),
		};
		constructor(_: unknown, __: string, options: { channelCount: number; processorOptions: { buffer: Uint32Array } }) {
			worklet = { credit: options.processorOptions.buffer, channels: options.channelCount, port: this.port };
		}
		connect() {}
	});
	vi.stubGlobal('OfflineAudioContext', class {
		audioWorklet = { addModule: async () => {} };
		destination = node();
		constructor(private channels: number, private length: number, public sampleRate: number) {
			recorded.contextLength = length;
		}
		createGain() { return node(); }
		/** Renders whole quanta as the encoder lets them through, each sample its index in every channel (plus 1e6 a channel). */
		async startRendering() {
			for (let at = 0; at < this.length; at += QUANTUM) {
				while (Atomics.load(worklet!.credit, 0) < QUANTUM) await new Promise((resolve) => setTimeout(resolve, 0));
				const planar = new Float32Array(this.channels * QUANTUM);
				for (let channel = 0; channel < this.channels; channel++) {
					for (let i = 0; i < QUANTUM; i++) planar[channel * QUANTUM + i] = channel * 1e6 + at + i;
				}
				worklet!.port.onmessage?.({ data: planar });
				Atomics.sub(worklet!.credit, 0, QUANTUM);
			}
			return {};
		}
	});
});

vi.mock('mediabunny', async (original) => ({
	...await original<typeof import('mediabunny')>(),
	canEncodeVideo: async () => true,
	Output: class {
		state = 'pending';
		setMetadataTags() {}
		addAudioTrack() {}
		addVideoTrack(_: unknown, metadata: unknown) { recorded.videoTracks.push(metadata); }
		async start() { this.state = 'started'; }
		async finalize() { this.state = 'finalized'; }
		async cancel() { this.state = 'canceled'; }
	},
	CanvasSource: class {
		async add(timestamp: number, duration: number) { recorded.frames.push({ timestamp, duration, playhead: recorded.playhead() }); }
	},
	AudioSampleSource: class {
		async add(sample: { data: Float32Array }) { recorded.samples.push(sample.data); }
	},
	AudioSample: class {
		data: Float32Array;
		constructor(init: { data: Float32Array }) { this.data = init.data; }
		close() {}
	},
}));

import { mount } from '@diffusionstudio/reconciler';
import { Computed, FrameRate, FramePromises, Mode, RenderSurface, Source, Workarea, createRuntimeWorld, framesToSeconds } from '@diffusionstudio/runtime';
import { createEncoder } from '../../../../packages/encoder/src/encoder';
import { bundle, el } from './project-fixture';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';

afterAll(() => vi.unstubAllGlobals());

let world: World | undefined;
let mounted: Mount | undefined;

/** Drops the world and what was recorded from it; a loop over cases calls it between them. */
function reset() {
	mounted?.dispose();
	world?.destroy();
	world = mounted = undefined;
	recorded.frames = [];
	recorded.videoTracks = [];
	recorded.samples = [];
	recorded.contextLength = 0;
}

afterEach(reset);

/** A capture world the way `createCapture` makes one: the rate set before the project is mounted at it. */
function capture(rate: number, scene: ReturnType<typeof el>): Entity {
	world = createRuntimeWorld('encoder-frames');
	world.set(Mode, { value: 'offline-video' });
	const canvas = new HTMLCanvasElement();
	world.set(RenderSurface, { canvas, ctx: canvas.getContext('2d'), resolution: 1 });
	world.set(FrameRate, { value: rate });
	world.set(FramePromises, { list: [] });
	mounted = mount(bundle(el('Stage', 'stage', {}, [scene])), world);
	const node = world.query(Source).find((entity) => entity.get(Source)?.value === 'index.tsx:scene')!;
	recorded.playhead = () => node.get(Computed)!.localTime;
	return node;
}

const sceneOf = (...children: ReturnType<typeof el>[]) => el('Scene', 'scene', { width: 320, height: 180, active: true }, children);
const shape = (props: Record<string, unknown> = {}) => el('Rect', 'shape', { width: 100, height: 100, fill: '#ff0000', ...props });

async function encode(options: { audio?: boolean } = {}) {
	const encoder = await createEncoder(world!, {
		format: 'mp4',
		video: { codec: 'avc' },
		audio: { enabled: options.audio ?? true, sampleRate: 48_000, numberOfChannels: 2 },
	});
	const result = await encoder.render();
	expect(result.type).toBe('success');
}

/** Every channel's samples, end to end, as the file holds them. */
function channel(index: number): number[] {
	return recorded.samples.flatMap((chunk) => {
		const length = chunk.length / 2;
		return [...chunk.subarray(index * length, (index + 1) * length)];
	});
}

const RATES: [string, number][] = [['24', 24], ['25', 25], ['30000/1001', 30000 / 1001], ['30', 30], ['60', 60]];
// Each rate's first lengths that `floor(seconds × rate)` lost a frame of
// (1, 4, 7 at 30; 2, 5 at 24, 30000/1001 and 60; 29 and 57 at 25), and some
// it did not.
const LENGTHS = [1, 2, 3, 4, 5, 7, 29, 31, 57, 100, 301, 1001];

describe('an export', () => {
	it.each(RATES)('writes every frame of the work area at %s fps, the last one included', async (_, rate) => {
		for (const length of LENGTHS) {
			const scene = capture(rate, sceneOf(shape({ start: 0, end: 60 })));
			scene.add(Workarea({ start: 12, end: 12 + length }));
			await encode({ audio: false });

			expect(recorded.frames.map((frame) => frame.playhead)).toEqual(Array.from({ length }, (_, i) => 12 + i));
			recorded.frames.forEach((frame, i) => {
				expect(frame.timestamp).toBeCloseTo(i / rate, 12);
				expect(frame.duration).toBeCloseTo(1 / rate, 12);
			});
			expect(recorded.videoTracks).toEqual([{ frameRate: rate }]);
			reset();
		}
	});

	it.each(RATES)('makes the sound exactly as long as the picture at %s fps', async (_, rate) => {
		// Some lengths the seconds rounded to the microsecond made one sample
		// longer (2 at 30, 10 at 30000/1001), and some it did not.
		for (const length of [1, 2, 7, 10, 31, 301]) {
			const scene = capture(rate, sceneOf(shape({ start: 0, end: 60 })));
			scene.add(Workarea({ start: 0, end: length }));
			await encode();

			const samples = Math.ceil(length * 48_000 / rate - 1e-6);
			expect(recorded.contextLength).toBe(samples);
			// Each channel's samples in order, none past the last frame.
			expect(channel(0)).toEqual(Array.from({ length: samples }, (_, i) => i));
			expect(channel(1)).toEqual(Array.from({ length: samples }, (_, i) => 1e6 + i));
			reset();
		}
	});

	it('of a 30 fps project made before is the same, with its last frame back', async () => {
		// What the loop wrote before: `floor` of the span's length in seconds
		// (rounded to the microsecond) times the rate, at the same times.
		const legacy = (start: number, span: number) => {
			const count = Math.floor(framesToSeconds(span, 30) * 30);
			const startSeconds = framesToSeconds(start, 30);
			return Array.from({ length: count }, (_, frame) => ({
				timestamp: frame * (1 / 30),
				duration: 1 / 30,
				playhead: Math.round((startSeconds + frame * (1 / 30)) * 30),
			}));
		};
		let restored = 0;
		for (const [start, span] of [[0, 31], [0, 90], [45, 100], [7, 200], [30, 301]] as const) {
			const scene = capture(30, sceneOf(shape({ start: 0, end: 30 })));
			scene.add(Workarea({ start, end: start + span }));
			await encode({ audio: false });

			const before = legacy(start, span);
			expect(recorded.frames.slice(0, before.length)).toEqual(before);
			expect(recorded.frames).toHaveLength(span);
			restored += span - before.length;
			reset();
		}
		// 31, 100 and 301 frames came out one short; 90 and 200 did not.
		expect(restored).toBe(3);
	});

	it.each([['24', 24, 384], ['60', 60, 960], ['30000/1001', 30000 / 1001, 480]] as const)('of a shape with no end at %s fps lasts 16 s', async (_, rate, frames) => {
		const scene = capture(rate, sceneOf(shape()));
		expect(scene.get(Computed)?.duration).toBe(frames);
		await encode({ audio: false });
		expect(recorded.frames).toHaveLength(frames);
	});
});
