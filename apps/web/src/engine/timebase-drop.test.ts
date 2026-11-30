import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
  // insertAsset's JSX, which the app compiles for Solid and esbuild, here, for React: a component is called with its
  // props and children, which is what Solid's compile makes of it as well.
  vi.stubGlobal('React', {
    createElement: (component: (props: object) => unknown, props: object | null, ...children: unknown[]) =>
      component({ ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) }),
  });
});
import { transformAsync } from '@babel/core';
import { transform } from 'esbuild';
import { applyEdits } from '@desktop/edit';
import { canonicalizeTagsPlugin, inspectPlugin, sourcePlugin } from '@desktop/source';
import { Library, createRuntimeWorld, frameRateOf } from '@diffusionstudio/runtime';
import { createEditWriter, flushProjectEdits } from '@/projects/edits';
import { getDocumentEditor } from './editor';
import { getEditHistory } from './history';
import { insertAsset } from './insert-asset';
import { mountAtFrameRate } from './project-frame-rate';
import { FrameRateAdoption, projectClips, retimeKeepsHistory } from './timebase';

import type { AssetLibrary, VideoAsset } from '@diffusionstudio/assets';
import type { Mount } from '@diffusionstudio/reconciler';
import type { Rational } from '@diffusionstudio/runtime';
import type { World } from 'koota';

const mocks = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('@/projects/host', () => ({ writeProject: mocks.write }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

afterAll(() => vi.unstubAllGlobals());

// The first video dropped on a new project, from the Project panel to the
// file and back: the drop sets the project's rate, the project is put up
// again at it from the file the drop was written to, and the drop can still
// be undone there, rate and all. The editor's own pieces (insertAsset, the
// writer, the desktop's patcher, the app's compile) do each part.

const SOURCE = `export default () => (
  <stage id="stage">
    <scene id="scene" width={1920} height={1080} active>
    </scene>
  </stage>
);
`;

// The presets ship without types (the desktop loads them the same way).
const load = createRequire(import.meta.url);
const preset = (name: string): unknown => {
  const loaded = load(name) as { default?: unknown };
  return loaded.default ?? loaded;
};

/** The project as the app compiles it (see `babelOptions` in the desktop's projects.ts). */
const compile = async (source: string): Promise<string> => {
  const file = 'index.tsx';
  const babel = await transformAsync(source, {
    filename: file,
    babelrc: false,
    configFile: false,
    plugins: [[sourcePlugin, { file }], canonicalizeTagsPlugin, [inspectPlugin, { file }]],
    presets: [
      [preset('babel-preset-solid'), { generate: 'universal', moduleName: '@diffusionstudio/jsx' }],
      [preset('@babel/preset-typescript'), { onlyRemoveTypeImports: true }],
    ],
  });
  return (await transform(babel!.code!, { format: 'cjs', loader: 'js' })).code;
};

const clip = {
  id: 'id-interview', type: 'VIDEO', path: 'footage/interview.mp4', source: '/footage/interview.mp4', mimeType: 'video/mp4', createdAt: '',
  duration: 20, width: 1920, height: 1080, frameRate: 24000 / 1001, frameRateFraction: '24000/1001', bitRate: 1,
  handle: { getFile: async () => new File([], 'interview.mp4') },
} as VideoAsset;

let dir: string;
let world: World;
let mounted: Mount;
let writer: ReturnType<typeof createEditWriter>;
let stopWriting: () => void;

/** Puts the project up at `rate` from the file, with a writer of its own, as the editor does. */
const mountFile = async (rate: Rational): Promise<string> => {
  const code = await compile(await readFile(join(dir, 'index.tsx'), 'utf8'));
  mounted = mountAtFrameRate(code, world, rate);
  writer = createEditWriter(dir, world);
  stopWriting = getDocumentEditor(world).onWrite((edit) => writer.push(edit));
  return code;
};

const unmount = (): void => {
  stopWriting();
  writer.dispose();
  mounted.dispose();
};

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => { storage.set(name, value); },
    removeItem: (name: string) => { storage.delete(name); },
  });
  dir = await mkdtemp(join(tmpdir(), 'timebase-drop-'));
  await writeFile(join(dir, 'index.tsx'), SOURCE);
  mocks.write.mockReset().mockImplementation((folder: string, edits) => applyEdits({ dir: folder, strict: true }, edits));

  world = createRuntimeWorld('timebase-drop');
  world.set(Library, { get: (key: string) => (key === clip.id || key === clip.path ? clip : undefined) } as unknown as AssetLibrary);
  await mountFile({ num: 30, den: 1 });
  getEditHistory(world).reset();
});

afterEach(async () => {
  await writer.flush().catch(() => {});
  unmount();
  world.destroy();
  await rm(dir, { recursive: true, force: true });
});

describe('the first video dropped on a new project', () => {
  it('sets the rate, and is still undone, rate and all, once the project is up again at it', async () => {
    let named: Rational | null = null;
    const adoption = new FrameRateAdoption({
      rateSet: () => named !== null,
      rate: () => named ?? { num: 30, den: 1 },
      adopt: (found) => { named = found.rate; },
      setRate: async (rate) => { named = rate; },
    });
    adoption.mounted(world);

    insertAsset(world, clip);
    await Promise.resolve();
    adoption.changed(world);
    expect(named).toEqual({ num: 24000, den: 1001 });

    // The editor puts the project up again at the new rate from what the drop wrote.
    await flushProjectEdits(dir);
    const written = await readFile(join(dir, 'index.tsx'), 'utf8');
    expect(written).toMatch(/<rect id="[a-z0-9]{6}" name="interview 1"[^>]*>\s*<videoPaint id="[a-z0-9]{6}" src="footage\/interview\.mp4" \/>/);
    const code = await compile(written);
    expect(retimeKeepsHistory(world, code, { num: 30, den: 1 })).toBe(false);
    expect(retimeKeepsHistory(world, code, named!)).toBe(true);
    unmount();
    await mountFile(named!);
    expect(frameRateOf(world)).toEqual({ num: 24000, den: 1001 });
    expect(projectClips(world)).toHaveLength(1);

    getEditHistory(world).undo();
    expect(projectClips(world)).toEqual([]);
    await flushProjectEdits(dir);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await readFile(join(dir, 'index.tsx'), 'utf8')).toBe(SOURCE);
    expect(named).toBeNull();

    // Up again at 30, as a new project: the drop can be redone there, and sets the rate again.
    expect(retimeKeepsHistory(world, await compile(SOURCE), { num: 30, den: 1 })).toBe(true);
    unmount();
    await mountFile({ num: 30, den: 1 });
    adoption.mounted(world);
    getEditHistory(world).redo();
    expect(projectClips(world)).toHaveLength(1);
    await flushProjectEdits(dir);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(named).toEqual({ num: 24000, den: 1001 });
    expect(await readFile(join(dir, 'index.tsx'), 'utf8')).toMatch(/<rect id="[a-z0-9]{6}" name="interview 1"/);
  });
});
