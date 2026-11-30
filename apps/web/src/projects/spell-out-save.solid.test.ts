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
import { SpellLedger } from '@desktop/spell-ledger';
import { planWrite } from '@desktop/write-plan';
import { mount } from '@diffusionstudio/reconciler';
import { Mapped, Selected, Source, createRuntimeWorld, getEntityChildren } from '@diffusionstudio/runtime';
import { getDocumentEditor } from '@/engine/editor';
import { captureComposition, recordComposition, stageDifference } from '@/engine/external-edit';
import { getEditHistory } from '@/engine/history';
import { makeEditable } from '@/engine/make-editable';
import { spellOut } from '@/engine/spell-out';
import { razorAt } from '@/engine/split';
import { createEditWriter, flushProjectEdits, projectSaveState } from './edits';

import type { SourceEdit } from '@desktop/edit-types';
import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';
import type { Mock } from 'vitest';
import type { SpellOutHost } from '@/engine/spell-out';

const mocks = vi.hoisted(() => ({ write: vi.fn(), toast: vi.fn() }));
vi.mock('./host', () => ({ writeProject: mocks.write }));
vi.mock('somoto', () => ({ toast: { error: mocks.toast } }));

afterAll(() => vi.unstubAllGlobals());

// Making a `.map` editable, from the canvas to the file and back: compiled the way the app compiles it, mounted on the
// reactive build of Solid, spelled out through the editor with main's dry run, then written by the edit writer and the
// desktop's patcher in strict mode with what the canvas's writes made of the file, as the app runs it. Once spelled out,
// an item is edited and undone like any clip, and one more undo puts the list back; and a list someone changed meanwhile
// is never written over.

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

const project = (body: string, header = SHOTS): string => `${header}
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

const MAP = `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />)}`;
const spelled = (second = 'end={7}') => project([
  `<video id="clip" src="a.mp4" start={0} end={3} sourceIn={0} />`,
  `<video id="clip-2" src="b.mp4" start={3} ${second} sourceIn={20.004} />`,
  `<video id="clip-3" src="c.mp4" start={7} end={12.367} sourceIn={1.5} />`,
].join('\n          '));

let dir: string;
let world: World;
let mounted: Mount | undefined;
let writer: ReturnType<typeof createEditWriter>;
let reload: Mock<() => void>;
let lineage: WriteLineage;
let spellings: SpellLedger;

const source = (): Promise<string> => readFile(join(dir, 'index.tsx'), 'utf8');
const editor = () => getDocumentEditor(world);
const find = (id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
/** The list's items, in the order it rendered them. */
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

/** What the editor page hands the spell-out, as the app wires it; `meanwhile` runs once main has planned. */
const host = (meanwhile?: () => Promise<void>): SpellOutHost & { plan: Mock<SpellOutHost['plan']> } => ({
  reactive: () => mounted!.reactive(),
  flush: () => flushProjectEdits(dir),
  plan: vi.fn(async (edits: SourceEdit[]) => {
    const plan = await planWrite({ dir, lineage, spellings }, edits, async (texts) => ({ ok: true, code: await compile(texts.get('index.tsx') ?? await source()) }));
    await meanwhile?.();
    return plan;
  }),
});

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => { storage.set(name, value); },
    removeItem: (name: string) => { storage.delete(name); },
  });
  dir = await mkdtemp(join(tmpdir(), 'spell-out-save-'));
  lineage = new WriteLineage();
  spellings = new SpellLedger();
  mocks.write.mockReset().mockImplementation((folder: string, edits) => applyEdits({ dir: folder, strict: true, lineage, spellings }, edits));
  mocks.toast.mockReset();
  world = createRuntimeWorld('spell-out-save');
});

afterEach(async () => {
  await writer.flush().catch(() => {});
  writer.dispose();
  mounted?.dispose();
  world.destroy();
  await rm(dir, { recursive: true, force: true });
});

describe('a .map made editable', () => {
  it('is saved item by item, and then one item is edited and undone in the file like any clip', async () => {
    await open(project(MAP));
    const editor = getDocumentEditor(world);
    editor.editProperty(clips()[1]!, 'end', 6);
    expect(mocks.write).not.toHaveBeenCalled();

    expect(await spellOut(world, clips()[1]!, host())).toEqual({ ok: true, file: 'index.tsx', count: 3 });

    expect(await source()).toBe(spelled());
    expect(clips().map((clip) => clip.get(Source)?.value)).toEqual(['index.tsx:clip', 'index.tsx:clip-2', 'index.tsx:clip-3']);
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();

    // The drag that was refused before lands on that item alone.
    editor.editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);
    expect(await source()).toBe(spelled('end={6}'));
    expect(captureComposition(world)).toEqual(recordComposition(await compile(await source())));

    getEditHistory(world).undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(spelled());

    // So does a cut: the Razor splits the one item, and the file follows.
    const tails = razorAt(world, clips()[2]!, 9 * 30);
    await flushProjectEdits(dir);
    expect(tails).toHaveLength(1);
    expect((await source()).match(/<video /g)).toHaveLength(4);
    expect(projectSaveState(dir).status).toBe('saved');
    expect(captureComposition(world)).toEqual(recordComposition(await compile(await source())));
  });
});

describe('a .map made editable, undone', () => {
  /** The items as the canvas names them, and whether they are the list's. */
  const named = () => clips().map((clip) => [clip.get(Source)?.value, clip.has(Mapped)]);
  const LIST = [['index.tsx:clip', true], ['index.tsx:clip', true], ['index.tsx:clip', true]];
  const OWN = [['index.tsx:clip', false], ['index.tsx:clip-2', false], ['index.tsx:clip-3', false]];

  it('is one step: undone, the file has the list back byte for byte; redone, it is spelled out again', async () => {
    await open(project(MAP));
    const editor = getDocumentEditor(world);
    const history = getEditHistory(world);
    await spellOut(world, clips()[1]!, host());
    editor.editProperty(clips()[1]!, 'end', 6);
    await flushProjectEdits(dir);
    expect(await source()).toBe(spelled('end={6}'));

    // The trim, then the spell-out.
    history.undo();
    history.undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project(MAP));
    expect(named()).toEqual(LIST);
    expect(stageDifference(world, await compile(await source()), new Map())).toBeUndefined();
    // Its items are the list's again: a hand edit is refused, and nothing is written.
    const writes = mocks.write.mock.calls.length;
    editor.editProperty(clips()[1]!, 'end', 5);
    await flushProjectEdits(dir);
    expect(mocks.write.mock.calls.length).toBe(writes);

    // And back: the spell-out, then the trim, on the copy it was made to.
    history.redo();
    history.redo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(spelled('end={6}'));
    expect(named()).toEqual(OWN);
    expect(captureComposition(world)).toEqual(recordComposition(await compile(await source())));

    history.undo();
    history.undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project(MAP));
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('is undone over the selection Make editable left on the clip, which the file had to say', async () => {
    await open(project(MAP));
    editor().select(clips()[1]!);

    const notice = await makeEditable(world, [clips()[1]!], host());

    expect(notice).toMatchObject({ tone: 'success', title: 'Made 3 clips editable' });
    await flushProjectEdits(dir);
    expect(await source()).toContain('<video id="clip-2" src="b.mp4" start={3} end={7} sourceIn={20.004} selected />');
    expect(clips()[1]!.has(Selected)).toBe(true);

    getEditHistory(world).undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project(MAP));
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each([[0, 'written'], [0, 'not yet written'], [1, 'written']] as const)(
    'is undone after copy %i was deleted and brought back under a new id (%s)',
    async (at, written) => {
      await open(project(MAP));
      const history = getEditHistory(world);
      await spellOut(world, clips()[at]!, host());
      editor().remove(clips()[at]!);
      await flushProjectEdits(dir);
      expect(clips()).toHaveLength(2);

      history.undo();
      if (written === 'written') {
        await flushProjectEdits(dir);
        // Back under a name of its own, which the list's id is not.
        expect(clips()[at]!.get(Source)?.value).not.toMatch(/^index\.tsx:clip(-\d)?$/);
      }
      history.undo();
      await flushProjectEdits(dir);

      expect(await source()).toBe(project(MAP));
      expect(named()).toEqual(LIST);

      // Redone, the spell-out names the first copy after the list again, and the delete finds it by that name.
      history.redo();
      history.redo();
      await flushProjectEdits(dir);
      expect(clips()).toHaveLength(2);
      expect(captureComposition(world)).toEqual(recordComposition(await compile(await source())));
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    },
  );

  it('keeps the first copy under the name the file has for it when an undo and its redo meet before the write', async () => {
    await open(project(MAP));
    const history = getEditHistory(world);
    await spellOut(world, clips()[0]!, host());
    editor().remove(clips()[0]!);
    await flushProjectEdits(dir);
    history.undo();
    await flushProjectEdits(dir);
    const back = clips()[0]!.get(Source)!.value;
    const writes = mocks.write.mock.calls.length;

    history.undo();
    history.redo();
    await flushProjectEdits(dir);
    expect(mocks.write.mock.calls.length).toBe(writes);
    expect(clips()[0]!.get(Source)?.value).toBe(back);

    // What is said of that copy now reaches it in the file, and so does the delete redone.
    editor().editProperty(clips()[0]!, 'end', 2);
    await flushProjectEdits(dir);
    expect(await source()).toContain('src="a.mp4" start={0} end={2}');
    history.undo();
    history.redo();
    await flushProjectEdits(dir);
    expect(captureComposition(world)).toEqual(recordComposition(await compile(await source())));
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes nothing when an undo and its redo, or a redo and its undo, come before the write', async () => {
    await open(project(MAP));
    const history = getEditHistory(world);
    await spellOut(world, clips()[1]!, host());
    const writes = mocks.write.mock.calls.length;

    history.undo();
    history.redo();
    await flushProjectEdits(dir);
    expect(mocks.write.mock.calls.length).toBe(writes);
    expect(await source()).toBe(spelled());
    expect(named()).toEqual(OWN);

    // Back to the list, and then a redo taken back before its write.
    history.undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project(MAP));
    history.redo();
    editor().editProperty(clips()[2]!, 'end', 11);
    editor().editProperty(clips()[0]!, 'end', 2);
    history.undo();
    history.undo();
    history.undo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project(MAP));
    expect(named()).toEqual(LIST);
    expect(mocks.toast).not.toHaveBeenCalled();

    // Still a step to redo, and the trims after it.
    history.redo();
    history.redo();
    history.redo();
    await flushProjectEdits(dir);
    expect(await source()).toBe(project([
      `<video id="clip" src="a.mp4" start={0} end={2} sourceIn={0} />`,
      `<video id="clip-2" src="b.mp4" start={3} end={7} sourceIn={20.004} />`,
      `<video id="clip-3" src="c.mp4" start={7} end={11} sourceIn={1.5} />`,
    ].join('\n          ')));
  });

  it('leaves the copies in a file someone else changed since, says so, and puts the file back up', async () => {
    await open(project(MAP));
    await spellOut(world, clips()[1]!, host());
    const changed = spelled().replace('>Hello</text>', '>Hello there</text>');
    await writeFile(join(dir, 'index.tsx'), changed);

    getEditHistory(world).undo();
    await flushProjectEdits(dir);

    expect(await source()).toBe(changed);
    expect(projectSaveState(dir).status).toBe('saved');
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('The list was not put back', expect.anything());
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a .map whose list someone changed', () => {
  it('is not written over when the change lands between the dry run and the write', async () => {
    await open(project(MAP));
    const changed = project(MAP, SHOTS.replace('];', '  { src: "d.mp4", start: 12.367, end: 15, sourceIn: 0 },\n];'));

    const result = await spellOut(world, clips()[1]!, host(() => writeFile(join(dir, 'index.tsx'), changed)));

    expect(result).toMatchObject({ ok: false, reason: 'stale', announced: true });
    expect(await source()).toBe(changed);
    expect(projectSaveState(dir).status).toBe('saved');
    expect(localStorage.getItem(journalKey())).toBeNull();
    // Said once by the writer, and the page is asked to put the file back up.
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('This edit was not saved', expect.anything());
    expect(reload).toHaveBeenCalledTimes(1);
    // The items are the list's again, under its one name.
    expect(clips().map((clip) => [clip.get(Source)?.value, clip.has(Mapped)])).toEqual([
      ['index.tsx:clip', true], ['index.tsx:clip', true], ['index.tsx:clip', true],
    ]);
  });

  it('is not written to at all when the change landed before the dry run', async () => {
    await open(project(MAP));
    const changed = project(MAP, SHOTS.replace('"b.mp4"', '"e.mp4"'));
    await writeFile(join(dir, 'index.tsx'), changed);

    const result = await spellOut(world, clips()[1]!, host());

    expect(result).toMatchObject({ ok: false, reason: 'stale' });
    expect(result).not.toHaveProperty('announced');
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(await source()).toBe(changed);
    expect(clips().every((clip) => clip.has(Mapped))).toBe(true);
    expect(projectSaveState(dir).status).toBe('saved');
  });
});
