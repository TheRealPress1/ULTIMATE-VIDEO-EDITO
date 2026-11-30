import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { authoredTree, getRuntimeDocument, mount } from '@diffusionstudio/reconciler';
import { Loop, Source, createRuntimeWorld, getEntityChildren } from '@diffusionstudio/runtime';
import { getDocumentEditor, isPendingSource } from './editor';
import { isGenerated } from './generated';
import { getEditHistory } from './history';
import { bundle, el } from './project-fixture';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';
import type { EntityEdit, Refusal, UnrollEdit } from './editor';

afterAll(() => vi.unstubAllGlobals());

// A `<For>` renders its body once per item, and every rendering carries the body's one stamp and the loop's
// (`__loop`, as the compile stamps it). The canvas spells the loop out before the first edit reaches an item: it
// reports what each item rendered, so the file can be written out item by item, and from then on every item is
// addressed as its own element. These are what the compile would have rendered, as data.
const LOOP = 'index.tsx:4#0123456789abcdef';
const SHOTS = [
  { src: 'a.mp4', start: 0, end: 3 },
  { src: 'b.mp4', start: 3, end: 7 },
  { src: 'c.mp4', start: 7, end: 12 },
];

const looped = (shots = SHOTS.map((shot) => el('Video', 'clip', { ...shot, __loop: LOOP }))) => el('Stage', 'stage', {}, [
  el('Scene', 'scene', { width: 1920, height: 1080, active: true }, [
    el('Sequence', 'row', {}, [el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }), ...shots]),
  ]),
]);

let world: World;
let mounted: Mount;
let edits: EntityEdit[];
let refusals: Refusal[];

const editor = () => getDocumentEditor(world);
const row = (): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === 'index.tsx:row')!;
/** The loop's entities, in the order it rendered them. */
const clips = (): Entity[] => getEntityChildren(world, row()).slice(1);
const sources = (): string[] => clips().map((clip) => clip.get(Source)!.value);
const end = (entity: Entity) => authoredTree(world, entity)!.props.end;

function open(project = looped()): void {
  world = createRuntimeWorld('loop-settle');
  mounted = mount(bundle(project), world);
  getEditHistory(world).reset();
  edits = [];
  refusals = [];
  editor().onEdit((edit) => edits.push(edit));
  editor().onRefuse((reason) => refusals.push(reason));
}

beforeEach(() => open());

afterEach(() => {
  mounted.dispose();
  world.destroy();
});

describe('a loop on the canvas', () => {
  it('is every item of one element in the file, and not generated: the editor spells it out', () => {
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    for (const clip of clips()) {
      expect(clip.get(Loop)?.value).toBe(LOOP);
      expect(isGenerated(world, clip)).toBe(false);
    }
  });

  it('is not written to when an item is only selected', () => {
    editor().select(clips()[1]!);

    expect(edits).toEqual([]);
    expect(clips().every((clip) => clip.has(Loop))).toBe(true);
  });
});

describe('the first edit to one item of a loop', () => {
  it('reports what every item rendered, then the edit, addressed to that item\'s own copy', () => {
    editor().editProperty(clips()[1]!, 'end', 6);

    const [unroll, edit, ...rest] = edits;
    expect(rest).toEqual([]);
    expect(unroll).toMatchObject({ kind: 'unroll', source: 'index.tsx:clip', loop: LOOP });
    const { iterations } = unroll as UnrollEdit;
    // The item that was edited is recorded as it is now: the file gets its copy with the new value, and the edit again.
    expect(iterations.map((iteration) => iteration['index.tsx:clip']!.props)).toEqual([
      { src: 'a.mp4', start: 0, end: 3 },
      { src: 'b.mp4', start: 3, end: 6 },
      { src: 'c.mp4', start: 7, end: 12 },
    ]);
    const pendings = iterations.map((iteration) => iteration['index.tsx:clip']!.pending);
    expect(pendings[0]).toBeUndefined();
    expect(pendings.slice(1).every((pending) => pending !== undefined && isPendingSource(pending))).toBe(true);
    expect(new Set(pendings).size).toBe(3);

    // The first item keeps the body's name, the others answer to theirs, and none is the loop's any more.
    expect(sources()).toEqual(['index.tsx:clip', pendings[1], pendings[2]]);
    expect(clips().some((clip) => clip.has(Loop))).toBe(false);
    expect(edit).toEqual({ kind: 'prop', source: pendings[1], name: 'end', value: 6, previous: 7 });
  });

  it('is the only one to spell the loop out', () => {
    editor().editProperty(clips()[1]!, 'end', 6);
    edits = [];

    editor().editProperty(clips()[2]!, 'end', 13);

    expect(edits).toEqual([{ kind: 'prop', source: sources()[2], name: 'end', value: 13, previous: 12 }]);
  });

  it('is taken back by `unsettle` when the write declines: the items go back to the loop, and the next edit asks again', () => {
    editor().editProperty(clips()[1]!, 'end', 6);
    const unroll = edits[0] as UnrollEdit;

    editor().unsettle(unroll);

    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    for (const clip of clips()) expect(clip.get(Loop)?.value).toBe(LOOP);
    edits = [];
    editor().editProperty(clips()[2]!, 'end', 13);
    expect(edits.map((edit) => edit.kind)).toEqual(['unroll', 'prop']);
  });
});

describe('an edit to an item of a loop the canvas cannot spell out', () => {
  // One item renders a title the others do not (a `<Show>` in the body), so the items are not copies of one body.
  const uneven = () => looped([
    el('Video', 'clip', { ...SHOTS[0], __loop: LOOP }),
    el('Text', 'label', { start: 0, end: 3, __loop: LOOP }, [], 'Intro'),
    el('Video', 'clip', { ...SHOTS[1], __loop: LOOP }),
    el('Video', 'clip', { ...SHOTS[2], __loop: LOOP }),
  ]);

  it('is refused before the document changes, as an edit to a generated element is', () => {
    mounted.dispose();
    world.destroy();
    open(uneven());
    const [clip] = clips();
    const set = vi.spyOn(getRuntimeDocument(world), 'setProperty');

    editor().editProperty(clip!, 'end', 6);

    expect(set).not.toHaveBeenCalled();
    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
    expect(end(clip!)).toBe(3);
    expect(clip!.get(Loop)?.value).toBe(LOOP);
  });

  it('is put back when the caller already made it, the way a timeline drag reports one', () => {
    mounted.dispose();
    world.destroy();
    open(uneven());
    const [clip] = clips();
    getRuntimeDocument(world).setProperty(getRuntimeDocument(world).node(clip!), 'end', 6);

    editor().reportEdit(clip!, 'end', 6, 3);

    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
    expect(end(clip!)).toBe(3);
  });

  it('is refused for a loop within a loop, whose items are the outer loop\'s too', () => {
    mounted.dispose();
    world.destroy();
    const inner = 'index.tsx:9#fedcba9876543210';
    open(looped(SHOTS.map((shot) => el('Group', 'lane', { __loop: LOOP }, [el('Video', 'clip', { ...shot, __loop: inner })]))));
    const clip = getEntityChildren(world, clips()[1]!)[0]!;

    editor().editProperty(clip, 'end', 6);

    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
  });
});
