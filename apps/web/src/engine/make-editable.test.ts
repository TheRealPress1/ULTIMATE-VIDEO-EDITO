import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { authoredTree, mount } from '@diffusionstudio/reconciler';
import { Loop, Mapped, Selected, Source, createRuntimeWorld, getEntityChildren } from '@diffusionstudio/runtime';
import { getDocumentEditor, isPendingSource } from './editor';
import { getEditHistory } from './history';
import { askAgentPrompt, makeEditable, offersMakeEditable, refusalNotice, withPrompt } from './make-editable';
import { bundle, el } from './project-fixture';

import type { Mount } from '@diffusionstudio/reconciler';
import type { SourceEdit, WritePlan } from '@desktop/edit-types';
import type { Entity, World } from 'koota';
import type { EntityEdit, RerollEdit, UnrollEdit } from './editor';
import type { Spec } from './project-fixture';
import type { SpellOutHost } from './spell-out';

afterAll(() => vi.unstubAllGlobals());

// What the person is offered when the editor refuses a hand edit to a clip the project's code renders from a list,
// what "Make clips editable" does, and how one undo takes it back and one redo does it again. The projects are what
// the compile would have rendered, as data; main is a fake that names each copy `clip-<n>`.
const MAP = 'index.tsx:4#0123456789abcdef';
const SHOTS = [
  { src: 'a.mp4', start: 0, end: 3 },
  { src: 'b.mp4', start: 3, end: 7 },
  { src: 'c.mp4', start: 7, end: 12 },
];

const scene = (children: Spec[]) => el('Stage', 'stage', {}, [el('Scene', 'scene', { width: 1920, height: 1080, active: true }, children)]);
const listed = (shots: Spec[] = SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: MAP })), end = 5) =>
  scene([el('Sequence', 'row', {}, [el('Video', 'a', { src: 'a.mp4', start: 0, end }), ...shots])]);
const spelled = (end = 5) =>
  scene([el('Sequence', 'row', {}, [el('Video', 'a', { src: 'a.mp4', start: 0, end }), ...SHOTS.map((shot, index) => el('Video', index ? `clip-${index + 1}` : 'clip', shot))])]);

let world: World;
let mounted: Mount;
let edits: EntityEdit[];
let refused: [string, Entity[]][];

const editor = () => getDocumentEditor(world);
const history = () => getEditHistory(world);
const find = (id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
const clips = (): Entity[] => getEntityChildren(world, find('row')).slice(1);
const sources = (): string[] => clips().map((clip) => clip.get(Source)!.value);
const endOf = (entity: Entity): unknown => authoredTree(world, entity)!.props.end;

/** A main that answers the dry run (with the first clip ending at `end`), and a flush that names the copies the way the writer would. */
function host(overrides: Partial<SpellOutHost> = {}, end = 5): SpellOutHost {
  const plan = vi.fn(async (sent: SourceEdit[]): Promise<WritePlan> => {
    const unroll = sent[0] as Extract<SourceEdit, { kind: 'unroll' }>;
    return { result: { skipped: [], ids: namesFor(unroll), unrolled: [unroll.source] }, code: bundle(spelled(end)), current: bundle(listed(undefined, end)) };
  });
  const flush = vi.fn(async () => {
    const unroll = edits.findLast((edit): edit is UnrollEdit => edit.kind === 'unroll');
    if (unroll) editor().restamp(namesFor(unroll));
  });
  return { reactive: () => false, flush, plan, ...overrides };
}

const namesFor = (unroll: Pick<UnrollEdit, 'iterations'>): Record<string, string> => Object.fromEntries(unroll.iterations.flatMap((iteration, index) =>
  Object.values(iteration).flatMap(({ pending }) => (pending ? [[pending, `index.tsx:clip-${index + 1}`]] : []))));

function open(project = listed()): void {
  world = createRuntimeWorld('make-editable');
  mounted = mount(bundle(project), world);
  history().reset();
  edits = [];
  refused = [];
  editor().onEdit((edit) => edits.push(edit));
  editor().onRefuse((reason, entities) => refused.push([reason, entities]));
}

function reopen(project: Spec): void {
  mounted.dispose();
  world.destroy();
  open(project);
}

beforeEach(() => open());

afterEach(() => {
  mounted.dispose();
  world.destroy();
});

describe('a hand edit to an item of a list', () => {
  it('is refused with the items it was for, and the way out is to make the list editable', () => {
    editor().remove([clips()[2]!, find('a')]);

    expect(refused).toEqual([['generated', [clips()[2]]]]);
    const notice = refusalNotice(world, refused[0]![1]);
    expect(notice).toMatchObject({ tone: 'error', title: "This can't be edited by hand", action: { kind: 'make-editable', label: 'Make editable', entities: [clips()[2]] } });
    expect(notice.description).toContain('Make the 3 clips editable');
    expect(offersMakeEditable(world, [find('a'), clips()[0]!])).toBe(true);
    expect(offersMakeEditable(world, [find('a')])).toBe(false);
  });

  it('is refused with why and a request for the agent, where the list cannot be spelled out', () => {
    reopen(listed(SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: 'index.tsx:4!component' }))));

    const notice = refusalNotice(world, [clips()[1]!]);

    expect(notice.action).toMatchObject({ kind: 'ask-agent', label: 'Ask the agent' });
    expect(notice.description).toContain('built by a component');
    const prompt = (notice.action as { prompt: string }).prompt;
    expect(prompt).toContain('the clips with id "clip" in index.tsx');
    expect(prompt).toContain('built by a component');
    expect(prompt).toContain('one element per clip, each with its own literal id');

    // Rendered twice by no list the compile found: a component used twice.
    reopen(listed(SHOTS.map((shot) => el('Video', 'clip', shot))));
    expect(refusalNotice(world, [clips()[0]!]).action).toMatchObject({ kind: 'ask-agent' });
  });

  it('is refused with a request for the agent for a <For> the editor could not write out', () => {
    clips()[1]!.add(Loop);
    expect(refusalNotice(world, [clips()[1]!]).action).toMatchObject({ kind: 'ask-agent' });
  });
});

describe('the request for the agent', () => {
  it('says where, and goes after what the message box says already', () => {
    expect(askAgentPrompt('index.tsx:3', 'why')).toContain('the clips at element 3 of index.tsx');
    expect(askAgentPrompt(undefined, 'why')).toContain('these clips');
    expect(withPrompt('', 'Please')).toBe('Please');
    expect(withPrompt('  ', 'Please')).toBe('Please');
    expect(withPrompt('Also trim the intro\n', 'Please')).toBe('Also trim the intro\n\nPlease');
  });
});

describe('Make clips editable', () => {
  it('spells the list out once for any of its items, and selects them, writing the selection the file could not hold', async () => {
    editor().select(clips()[1]!);
    expect(edits).toEqual([]);
    const main = host();

    const notice = await makeEditable(world, [clips()[1]!, clips()[2]!], main);

    expect(notice).toEqual({ tone: 'success', title: 'Made 3 clips editable', description: 'index.tsx now has each clip as an element of its own. Undo puts the list back.' });
    expect(main.plan).toHaveBeenCalledTimes(1);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip-2', 'index.tsx:clip-3']);
    expect(clips().map((clip) => clip.has(Selected))).toEqual([false, true, true]);
    expect(edits.filter((edit) => edit.kind === 'prop')).toEqual([
      { kind: 'prop', source: 'index.tsx:clip-3', name: 'selected', value: true },
      { kind: 'prop', source: 'index.tsx:clip-2', name: 'selected', value: true },
    ]);
    // One step, and the selection is not part of it.
    history().undo();
    expect(history().canUndo()).toBe(false);
  });

  it('says why and offers the agent when the list cannot be spelled out, and nothing when the writer said so', async () => {
    const mismatch = await makeEditable(world, [clips()[0]!], host({ plan: async () => ({ result: { skipped: [], declined: { 'index.tsx:clip': 'unsupported' } } }) }));
    expect(mismatch).toMatchObject({ tone: 'error', title: 'The clips were left as they are', action: { kind: 'ask-agent' } });
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);

    // The write declined after the dry run: the writer gave the items back and has said so.
    const main = host();
    main.flush = vi.fn(async () => {
      const unroll = edits.findLast((edit): edit is UnrollEdit => edit.kind === 'unroll');
      if (unroll) editor().unsettle(unroll);
    });
    expect(await makeEditable(world, [clips()[0]!], main)).toBeUndefined();
    expect(await makeEditable(world, [find('a')], host())).toBeUndefined();
  });

  it('says the clips are editable, and that the file gets them once saving works again, when the write fails', async () => {
    editor().select(clips()[1]!);
    const main = host({
      flush: vi.fn(async () => {
        if (edits.some((edit) => edit.kind === 'unroll')) throw new Error('The disk is full.');
      }),
    });

    const notice = await makeEditable(world, [clips()[1]!], main);

    expect(notice).toEqual({ tone: 'success', title: 'Made 3 clips editable', description: 'index.tsx gets each clip as an element of its own once saving works again. Undo puts the list back.' });
    expect(clips().some((clip) => clip.has(Mapped))).toBe(false);
    expect(clips().map((clip) => clip.has(Selected))).toEqual([false, true, false]);
    expect(history().canUndo()).toBe(true);
  });
});

describe('Make clips editable over two lists', () => {
  // The second list's items are built by a component, which the compile says it cannot spell out.
  const captions = () => el('Sequence', 'row2', {}, SHOTS.map((shot) => el('Video', 'caption', { ...shot, __map: 'index.tsx:9!component' })));
  const both = (stage: Spec): Spec => {
    const scene = stage.children![0]!;
    return { ...stage, children: [{ ...scene, children: [...scene.children!, captions()] }] };
  };
  const main = () => host({
    plan: async (sent) => {
      const unroll = sent[0] as Extract<SourceEdit, { kind: 'unroll' }>;
      return { result: { skipped: [], ids: namesFor(unroll), unrolled: [unroll.source] }, code: bundle(both(spelled())), current: bundle(both(listed())) };
    },
  });

  it.each(['last', 'first'] as const)('makes the one it can editable and says why not the other, which comes %s', async (order) => {
    reopen(both(listed()));
    const caption = getEntityChildren(world, find('row2'))[0]!;
    const entities = order === 'last' ? [clips()[1]!, caption] : [caption, clips()[1]!];

    const notice = await makeEditable(world, entities, main());

    expect(notice).toMatchObject({ tone: 'error', title: 'Made 3 clips editable, not the rest', action: { kind: 'ask-agent', label: 'Ask the agent' } });
    expect(notice!.description).toBe("index.tsx now has each of them as an element of its own. The rest were left as they are: Part of each item is built by a component, or holds HTML, which the editor can't write out item by item.");
    expect((notice!.action as { prompt: string }).prompt).toContain('the clips with id "caption" in index.tsx');
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip-2', 'index.tsx:clip-3']);
    // The clip that became editable is selected; the one that did not is not.
    expect(clips().map((clip) => clip.has(Selected))).toEqual([false, true, false]);
    expect(caption.has(Selected)).toBe(false);
    expect(history().canUndo()).toBe(true);
  });
});

describe('a list made editable, in the history', () => {
  it('is one step, undone by giving the items back to the list and the file the list', async () => {
    await makeEditable(world, [clips()[1]!], host());
    edits = [];

    history().undo();

    const [reroll, ...rest] = edits;
    expect(rest).toEqual([]);
    expect(reroll).toEqual({
      kind: 'reroll', source: 'index.tsx:clip', loop: MAP,
      items: [[{ list: 'index.tsx:clip', own: 'index.tsx:clip' }], [{ list: 'index.tsx:clip', own: 'index.tsx:clip-2' }], [{ list: 'index.tsx:clip', own: 'index.tsx:clip-3' }]],
    } satisfies RerollEdit);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    expect(clips().every((clip) => clip.get(Mapped)?.value === MAP)).toBe(true);
    // Refused again, as before.
    editor().editProperty(clips()[1]!, 'end', 6);
    expect(edits).toHaveLength(1);
    expect(refused.at(-1)![0]).toBe('generated');
  });

  it('is redone from what the items render then, and what came after it follows each item to its name', async () => {
    await makeEditable(world, [clips()[1]!], host());
    history().beginGesture('timeline');
    editor().editProperty(clips()[1]!, 'end', 6);
    history().endGesture('timeline');
    history().undo();
    history().undo();
    edits = [];

    history().redo();

    const [unroll, ...rest] = edits;
    expect(rest).toEqual([]);
    expect(unroll).toMatchObject({ kind: 'unroll', source: 'index.tsx:clip', loop: MAP, mapped: true });
    const { iterations } = unroll as UnrollEdit;
    expect(iterations.map((iteration) => iteration['index.tsx:clip']!.props)).toEqual(SHOTS);
    const pendings = iterations.map((iteration) => iteration['index.tsx:clip']!.pending);
    expect(pendings[0]).toBeUndefined();
    expect(pendings.slice(1).every((pending) => isPendingSource(pending!))).toBe(true);
    expect(sources()).toEqual(['index.tsx:clip', pendings[1], pendings[2]]);
    expect(clips().some((clip) => clip.has(Mapped))).toBe(false);

    // The trim after it lands on the copy, under the name the canvas knows it by until the write answers.
    history().redo();
    expect(edits[1]).toEqual({ kind: 'prop', source: pendings[1], name: 'end', value: 6, previous: 7 });
    editor().restamp(namesFor(unroll as UnrollEdit));
    history().undo();
    expect(edits[2]).toEqual({ kind: 'prop', source: 'index.tsx:clip-2', name: 'end', value: 7, previous: 6 });
  });

  it('is a step of its own while a hold of the pointer is open', async () => {
    history().beginGesture('timeline');
    editor().editProperty(find('a'), 'end', 4);
    expect(await makeEditable(world, [clips()[1]!], host({}, 4))).toMatchObject({ tone: 'success' });
    editor().editProperty(find('a'), 'end', 3);
    history().endGesture('timeline');

    history().undo();
    expect(endOf(find('a'))).toBe(5);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip-2', 'index.tsx:clip-3']);
    history().undo();
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
  });

  it('is not put back, and not spelled out again, when its items are not what they were', async () => {
    await makeEditable(world, [clips()[1]!], host());
    // A copy gone without the history knowing (an agent's edit, made in place).
    editor().applyExternal(() => history().untracked(() => editor().remove(clips()[2]!)));
    edits = [];

    history().undo();

    expect(edits).toEqual([]);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip-2']);
  });
});

