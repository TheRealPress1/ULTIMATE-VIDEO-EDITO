import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { createRequire } from 'node:module';
import { transformAsync } from '@babel/core';
import { transform } from 'esbuild';
import { applyEdits } from '@desktop/edit';
import { WriteLineage } from '@desktop/loop-stamp';
import { canonicalizeTagsPlugin, inspectPlugin, sourcePlugin } from '@desktop/source';
import { mount } from '@diffusionstudio/reconciler';
import { Loop, Source, createRuntimeWorld, getEntityChildren } from '@diffusionstudio/runtime';
import { getDocumentEditor } from '@/engine/editor';
import { captureComposition, recordComposition } from '@/engine/external-edit';
import { getEditHistory } from '@/engine/history';
import { createEditWriter, flushProjectEdits, projectSaveState } from './edits';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';
import type { Mock } from 'vitest';

const mocks = vi.hoisted(() => ({ write: vi.fn(), toast: vi.fn() }));
vi.mock('./host', () => ({ writeProject: mocks.write }));
vi.mock('somoto', () => ({ toast: { error: mocks.toast } }));

afterAll(() => vi.unstubAllGlobals());

// A `<For>` from the file to the canvas and back: compiled the way the app compiles it (the desktop's babel
// plugins, then esbuild), mounted on the reactive build of Solid, edited through the editor, batched by the
// writer and written by the desktop's patcher in strict mode with what the canvas's writes made of the file, as
// the app runs it. The file has to end up saying
// what the canvas shows, and a loop the patcher will not spell out must leave the file and the save as they were.

const load = createRequire(import.meta.url);
const preset = (name: string): unknown => {
  const loaded = load(name) as { default?: unknown };
  return loaded.default ?? loaded;
};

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

const SHOTS = `const SHOTS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`;

const project = (body: string, header = SHOTS): string => `import { For } from "solid-js";

${header}
export default function Project() {
  return (
    <stage id="stage">
      <scene id="scene" width={1920} height={1080} active>
        <sequence id="row">
          ${body}
        </sequence>
        <text id="title" start={0} end={4}>Hello</text>
      </scene>
    </stage>
  );
}
`;

const FOR = `<For each={SHOTS}>{(shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />}</For>`;
// The same loop with a callback the file cannot be asked to spell out: it computes its element.
const COMPUTED = `<For each={SHOTS}>{(shot) => { const end = shot.end; return <video id="clip" src={shot.src} start={shot.start} end={end} sourceIn={shot.sourceIn} />; }}</For>`;

let dir: string;
let world: World;
let mounted: Mount | undefined;
let writer: ReturnType<typeof createEditWriter>;
let reload: Mock<() => void>;

const source = (): Promise<string> => readFile(join(dir, 'index.tsx'), 'utf8');
const find = (id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
/** The loop's items, in the order it rendered them. */
const clips = (): Entity[] => getEntityChildren(world, find('row'));
const journalKey = (): string => `cutroom:pending-edits:v1:${dir}`;

const open = async (text: string): Promise<void> => {
  await writeFile(join(dir, 'index.tsx'), text);
  mounted = mount(await compile(text), world);
  getEditHistory(world).reset();
  reload = vi.fn<() => void>();
  writer = createEditWriter(dir, world, reload);
  getDocumentEditor(world).onWrite((edit) => writer.push(edit));
};

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => { storage.set(name, value); },
    removeItem: (name: string) => { storage.delete(name); },
  });
  dir = await mkdtemp(join(tmpdir(), 'unroll-save-'));
  const lineage = new WriteLineage();
  mocks.write.mockReset().mockImplementation((folder: string, edits) => applyEdits({ dir: folder, strict: true, lineage }, edits));
  mocks.toast.mockReset();
  world = createRuntimeWorld('unroll-save');
});

afterEach(async () => {
  await writer.flush().catch(() => {});
  writer.dispose();
  mounted?.dispose();
  world.destroy();
  await rm(dir, { recursive: true, force: true });
});

describe('an edit to one item of a <For>', () => {
  it('saves that item, spelled out with the others, and the file renders what the canvas shows', async () => {
    await open(project(FOR));
    expect(clips().map((clip) => clip.has(Loop))).toEqual([true, true, true]);

    getDocumentEditor(world).editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    const written = await source();
    const ids = clips().map((clip) => clip.get(Source)!.value.slice('index.tsx:'.length));
    expect(ids[0]).toBe('clip');
    expect(written).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
      `<video id="${ids[1]}" src="b.mp4" start={3} end={6} sourceIn={20.004} />`,
      `<video id="${ids[2]}" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
    ].join('\n          ')));
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(captureComposition(world)).toEqual(recordComposition(await compile(written)));
  });

  it('saves an item without what it came out undefined for, a field some items leave out', async () => {
    const header = `const SHOTS: { src: string; start: number; end: number; sourceIn?: number }[] = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`;
    await open(project(FOR, header));

    getDocumentEditor(world).editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    const written = await source();
    const ids = clips().map((clip) => clip.get(Source)!.value.slice('index.tsx:'.length));
    expect(written).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
      `<video id="${ids[1]}" src="b.mp4" start={3} end={6} />`,
      `<video id="${ids[2]}" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
    ].join('\n          '), header));
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(projectSaveState(dir).status).toBe('saved');
    expect(captureComposition(world)).toEqual(recordComposition(await compile(written)));
  });

  it('saves it over what the canvas\'s own earlier writes made of the file', async () => {
    await open(project(FOR));
    const editor = getDocumentEditor(world);
    editor.editText(find('title'), 'Bye');
    await flushProjectEdits(dir);

    editor.editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    expect(await source()).toContain('>Bye</text>');
    expect((await source()).match(/<video /g)).toHaveLength(3);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(projectSaveState(dir).status).toBe('saved');
  });
});

describe('an edit to one item of a <For> in a .map', () => {
  const lanes = (count: number): string => `const LANES = ${JSON.stringify(Array.from({ length: count }, (_, lane) => ({ y: lane * 100 })))};\n${SHOTS}`;
  const LANE = `{LANES.map((lane) => <group id="lane" y={lane.y}><For each={SHOTS}>{(shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} />}</For></group>)}`;
  const inLane = (): Entity[] => getEntityChildren(world, find('lane'));

  it('saves that item, spelled out where the loop is, when the list renders the loop once', async () => {
    await open(project(LANE, lanes(1)));

    getDocumentEditor(world).editProperty(inLane()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    const written = await source();
    expect(written).toContain('LANES.map((lane) => <group id="lane" y={lane.y}><video id="clip" src="a.mp4" start={0} end={3} />');
    expect(written).not.toContain('<For');
    expect(written).toContain('end={6}');
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(projectSaveState(dir).status).toBe('saved');
    // The list's stamps aside, which the stage takes from the next compile.
    const unmapped = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, inner: unknown) => (key === 'map' ? undefined : inner)));
    expect(captureComposition(world)).toEqual(unmapped(recordComposition(await compile(written))));
  });

  it('is refused, with nothing written, when the list renders the loop more than once', async () => {
    const text = project(LANE, lanes(2));
    await open(text);
    const refusals: string[] = [];
    getDocumentEditor(world).onRefuse((reason) => refusals.push(reason));

    getDocumentEditor(world).editProperty(inLane()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    expect(refusals).toEqual(['generated']);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(await source()).toBe(text);
  });
});

describe('an edit to one item of a <For> the file cannot spell out', () => {
  it('writes nothing into the loop, saves what else was edited, and leaves nothing to retry', async () => {
    const text = project(COMPUTED);
    await open(text);
    const editor = getDocumentEditor(world);

    editor.editText(find('title'), 'Bye');
    editor.editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    expect(await source()).toBe(text.replace('>Hello</text>', '>Bye</text>'));
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    // Said once, and the page is asked to put the file back up over the edit it could not save.
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith("This can't be edited by hand", expect.anything());
    expect(reload).toHaveBeenCalledTimes(1);
    // The items are the loop's again, under the loop's one name.
    expect(clips().map((clip) => [clip.get(Source)?.value, clip.has(Loop)])).toEqual([
      ['index.tsx:clip', true], ['index.tsx:clip', true], ['index.tsx:clip', true],
    ]);
  });

  it('is said once for the gesture, which goes on being put back until the file is mounted again', async () => {
    await open(project(COMPUTED));
    const editor = getDocumentEditor(world);
    editor.editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);

    // The drag carries on past the pause the write went out in.
    editor.editProperty(clips()[1]!, 'end', 6.5);
    editor.editProperty(clips()[2]!, 'end', 13);
    await flushProjectEdits(dir);

    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(projectSaveState(dir).status).toBe('saved');
  });
});

describe('an edit to one item of a <For> whose list someone changed before the write', () => {
  it('does not write the items the canvas rendered over the new list', async () => {
    await open(project(FOR));

    getDocumentEditor(world).editProperty(clips()[1]!, 'end', 6);
    // The agent adds a shot while the edit waits for its write.
    const changed = project(FOR, SHOTS.replace('];', '  { src: "d.mp4", start: 12.367, end: 15, sourceIn: 0 },\n];'));
    await writeFile(join(dir, 'index.tsx'), changed);
    await flushProjectEdits(dir);

    expect(await source()).toBe(changed);
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('This edit was not saved', expect.anything());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not either when the list is built elsewhere in the file and changed there', async () => {
    // The talking-head walkthrough's shape: kept ranges, chained into clips at the top of the file.
    const header = (kept: string): string => `const kept = [
${kept}];
let cursor = 0;
const clips = kept.map((range) => {
  const start = cursor;
  cursor += range.sourceOut - range.sourceIn;
  return { ...range, start };
});
`;
    const ranges = ['  { sourceIn: 12.36, sourceOut: 17.08 },\n', '  { sourceIn: 21.5, sourceOut: 26.94 },\n', '  { sourceIn: 31.12, sourceOut: 33.4 },\n'];
    const loop = `<For each={clips}>{(clip) => <video id="clip" src="take.mov" start={clip.start} sourceIn={clip.sourceIn} sourceOut={clip.sourceOut} />}</For>`;
    await open(project(loop, header(ranges.join(''))));

    getDocumentEditor(world).editProperty(clips()[1]!, 'sourceOut', 26);
    // The agent keeps a fourth range while the edit waits for its write.
    const changed = project(loop, header([...ranges, '  { sourceIn: 40.77, sourceOut: 47.3 },\n'].join('')));
    await writeFile(join(dir, 'index.tsx'), changed);
    await flushProjectEdits(dir);

    expect(await source()).toBe(changed);
    expect(mocks.toast).toHaveBeenCalledWith('This edit was not saved', expect.anything());
    expect(projectSaveState(dir).status).toBe('saved');
  });
});
