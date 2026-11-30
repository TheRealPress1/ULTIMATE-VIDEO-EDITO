import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { authoredTree, mount } from '@diffusionstudio/reconciler';
import { Loop, Mapped, Source, createRuntimeWorld, getEntityChildren } from '@diffusionstudio/runtime';
import { getDocumentEditor, isPendingSource } from './editor';
import { isGenerated } from './generated';
import { getEditHistory } from './history';
import { bundle, el } from './project-fixture';
import { canSpellOut, spellOut } from './spell-out';

import type { Mount } from '@diffusionstudio/reconciler';
import type { SourceEdit, WritePlan } from '@desktop/edit-types';
import type { Entity, World } from 'koota';
import type { EntityEdit, Refusal, UnrollEdit } from './editor';
import type { Spec } from './project-fixture';
import type { SpellOutHost } from './spell-out';

afterAll(() => vi.unstubAllGlobals());

// A `.map` renders its callback's element once per item, and every rendering carries that element's one stamp and the
// list's (`__map`, as the compile stamps it). Unlike a `<For>`, the editor does not write such a list out on its own: an
// edit to an item stays refused until the person asks for the list to be spelled out, and then only a file that renders
// what the canvas shows is written. These are what the compile would have rendered, as data.
const MAP = 'index.tsx:4#0123456789abcdef';
const SHOTS = [
  { src: 'a.mp4', start: 0, end: 3 },
  { src: 'b.mp4', start: 3, end: 7 },
  { src: 'c.mp4', start: 7, end: 12 },
];

const scene = (children: Spec[]) => el('Stage', 'stage', {}, [el('Scene', 'scene', { width: 1920, height: 1080, active: true }, children)]);
const listed = (shots: Spec[] = SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: MAP }))) =>
  scene([el('Sequence', 'row', {}, [el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }), ...shots])]);
// What the file says once the list is spelled out, compiled: one element per item.
const spelled = (ids = ['clip', 'clip-2', 'clip-3'], shots = SHOTS) =>
  scene([el('Sequence', 'row', {}, [el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }), ...shots.map((shot, index) => el('Video', ids[index]!, shot))])]);

let world: World;
let mounted: Mount;
let edits: EntityEdit[];
let refusals: Refusal[];

const editor = () => getDocumentEditor(world);
const find = (id: string): Entity => world.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
/** The list's items, in the order it rendered them. */
const clips = (): Entity[] => getEntityChildren(world, find('row')).slice(1);
const sources = (): string[] => clips().map((clip) => clip.get(Source)!.value);

function open(project = listed()): void {
  world = createRuntimeWorld('spell-out');
  mounted = mount(bundle(project), world);
  getEditHistory(world).reset();
  edits = [];
  refusals = [];
  editor().onEdit((edit) => edits.push(edit));
  editor().onRefuse((reason) => refusals.push(reason));
}

function reopen(project: Spec): void {
  mounted.dispose();
  world.destroy();
  open(project);
}

/**
 * A main whose dry run names every copy `clip-<n>` and compiles to `code`, the project as it is to `current`, or
 * answers with `plan` itself.
 */
function host(code = bundle(spelled()), overrides: Partial<SpellOutHost> & { answer?: (edits: SourceEdit[]) => WritePlan; current?: string } = {}) {
  const plan = vi.fn(async (sent: SourceEdit[]): Promise<WritePlan> => {
    if (overrides.answer) return overrides.answer(sent);
    const unroll = sent[0] as Extract<SourceEdit, { kind: 'unroll' }>;
    const ids = Object.fromEntries(unroll.iterations.flatMap((iteration, index) =>
      Object.values(iteration).flatMap(({ pending }) => (pending ? [[pending, `index.tsx:clip-${index + 1}`]] : []))));
    return { result: { skipped: [], ids, unrolled: [unroll.source] }, code, current: overrides.current ?? bundle(listed()) };
  });
  return { reactive: () => false, flush: vi.fn(async () => {}), ...overrides, plan };
}

beforeEach(() => open());

afterEach(() => {
  mounted.dispose();
  world.destroy();
});

describe('the items of a .map', () => {
  it('carry the list\'s stamp, are generated, and refuse a hand edit as before', () => {
    for (const clip of clips()) {
      expect(clip.get(Mapped)?.value).toBe(MAP);
      expect(clip.has(Loop)).toBe(false);
      expect(isGenerated(world, clip)).toBe(true);
    }

    editor().editProperty(clips()[1]!, 'end', 6);

    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
    expect(authoredTree(world, clips()[1]!)!.props.end).toBe(7);
  });

  it('can be spelled out: the canvas says so for any of them, from what it shows alone', () => {
    expect(canSpellOut(world, clips()[2]!)).toEqual({ ok: true, file: 'index.tsx', count: 3 });
    expect(edits).toEqual([]);
  });
});

describe('a list the canvas will not ask to spell out', () => {
  it('is not one: an element rendered once, or one no .map the compile found renders', () => {
    expect(canSpellOut(world, find('a'))).toMatchObject({ ok: false, reason: 'single' });

    reopen(listed(SHOTS.map((shot) => el('Video', 'clip', shot))));
    expect(canSpellOut(world, clips()[0]!)).toMatchObject({ ok: false, reason: 'unknown' });
  });

  it('is one the compile found it could not spell out, and says why', () => {
    reopen(listed(SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: 'index.tsx:4!component' }))));

    expect(canSpellOut(world, clips()[0]!)).toEqual({
      ok: false,
      reason: 'component',
      message: "Part of each item is built by a component, or holds HTML, which the editor can't write out item by item.",
    });
  });

  it('is shown in two places, a component with the list in it used twice', () => {
    const row = (id: string) => el('Sequence', id, {}, SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: MAP })));
    reopen(scene([row('row'), row('other')]));

    expect(canSpellOut(world, getEntityChildren(world, find('row'))[0]!)).toMatchObject({ ok: false, reason: 'elsewhere' });
  });

  it('has items that are not all made of the same elements', () => {
    reopen(listed([
      el('Group', 'card', { __map: MAP }, [el('Rect', 'badge', { width: 10, __map: MAP })]),
      el('Group', 'card', { __map: MAP }),
    ]));

    expect(canSpellOut(world, clips()[0]!)).toMatchObject({ ok: false, reason: 'uneven' });
  });

  it('reacts to signals, which could render it again over the copies: nothing is touched', async () => {
    const main = host(undefined, { reactive: () => true });

    expect(await spellOut(world, clips()[1]!, main)).toMatchObject({ ok: false, reason: 'reactive' });
    expect(main.plan).not.toHaveBeenCalled();
    expect(edits).toEqual([]);
  });
});

describe('spelling a list out', () => {
  it('asks main for a dry run, holds what it would compile to against the stage, then has each item answer to its own copy', async () => {
    const main = host();

    expect(await spellOut(world, clips()[1]!, main)).toEqual({ ok: true, file: 'index.tsx', count: 3 });

    expect(main.flush).toHaveBeenCalledTimes(2);
    const [planned] = main.plan.mock.calls[0]!;
    const [unroll, ...rest] = edits;
    expect(rest).toEqual([]);
    expect(unroll).toMatchObject({ kind: 'unroll', source: 'index.tsx:clip', loop: MAP, mapped: true });
    // What was planned is what is written, the canvas's own mark apart.
    const { kind, source, loop, iterations } = unroll as UnrollEdit;
    expect(planned).toEqual([{ kind, source, loop, iterations }]);
    expect(iterations.map((iteration) => iteration['index.tsx:clip']!.props)).toEqual(SHOTS);
    const pendings = iterations.map((iteration) => iteration['index.tsx:clip']!.pending);
    expect(pendings[0]).toBeUndefined();
    expect(sources()).toEqual(['index.tsx:clip', pendings[1], pendings[2]]);
    expect(pendings.slice(1).every((pending) => isPendingSource(pending!))).toBe(true);
    expect(clips().some((clip) => clip.has(Mapped))).toBe(false);

    // Once the write names the copies, an edit to one item is an edit to it alone.
    editor().restamp({ [pendings[1]!]: 'index.tsx:clip-2', [pendings[2]!]: 'index.tsx:clip-3' });
    edits = [];
    editor().editProperty(clips()[1]!, 'end', 6);
    expect(edits).toEqual([{ kind: 'prop', source: 'index.tsx:clip-2', name: 'end', value: 6, previous: 7 }]);
    expect(refusals).toEqual([]);
  });

  it('touches nothing when the file would render something else', async () => {
    const main = host(bundle(spelled(undefined, [SHOTS[0]!, { ...SHOTS[1]!, end: 8 }, SHOTS[2]!])));

    const result = await spellOut(world, clips()[1]!, main);

    expect(result).toMatchObject({ ok: false, reason: 'mismatch', detail: expect.stringContaining('index.tsx:clip-2 has another end') });
    expect(main.flush).toHaveBeenCalledTimes(1);
    expect(edits).toEqual([]);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    expect(clips().every((clip) => clip.get(Mapped)?.value === MAP)).toBe(true);
  });

  it('touches nothing when the dry run declines, the file having changed since', async () => {
    const main = host(undefined, { answer: () => ({ result: { skipped: [], declined: { 'index.tsx:clip': 'stale' } } }) });

    expect(await spellOut(world, clips()[0]!, main)).toMatchObject({ ok: false, reason: 'stale' });
    expect(edits).toEqual([]);
    expect(clips().every((clip) => clip.get(Mapped)?.value === MAP)).toBe(true);
  });

  it('touches nothing when the project says something the canvas does not show yet: a list changed in another file', async () => {
    // The list is imported, and an agent added a shot to the file it is in: the write would hold only this file
    // against the stamp, and spell out the three shots the canvas has over the agent's four.
    const added = { src: 'd.mp4', start: 12, end: 15 };
    const main = host(undefined, { current: bundle(listed([...SHOTS, added].map((shot) => el('Video', 'clip', { ...shot, __map: MAP })))) });

    const result = await spellOut(world, clips()[1]!, main);

    expect(result).toMatchObject({ ok: false, reason: 'stale', detail: expect.stringContaining('holds 4 elements, not 5') });
    expect(main.plan).toHaveBeenCalledTimes(1);
    expect(edits).toEqual([]);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    expect(clips().every((clip) => clip.get(Mapped)?.value === MAP)).toBe(true);
  });

  it('touches nothing when the items changed while main planned', async () => {
    const main = host(undefined, {
      answer: (sent) => {
        // An agent's edit, made in place, lands meanwhile.
        editor().applyExternal(() => editor().editProperty(clips()[2]!, 'end', 13));
        const unroll = sent[0] as Extract<SourceEdit, { kind: 'unroll' }>;
        return { result: { skipped: [], ids: {}, unrolled: [unroll.source] }, code: bundle(spelled()), current: bundle(listed()) };
      },
    });

    expect(await spellOut(world, clips()[0]!, main)).toMatchObject({ ok: false, reason: 'stale' });
    expect(edits.filter((edit) => edit.kind === 'unroll')).toEqual([]);
    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
  });

  it('stays spelled out when the write fails, unsaved until saving is retried', async () => {
    const main = host(undefined, { flush: vi.fn(async () => {
      if (edits.length) throw new Error('The disk is full.');
    }) });

    expect(await spellOut(world, clips()[1]!, main)).toEqual({ ok: true, file: 'index.tsx', count: 3, unsaved: true });
    expect(edits.map((edit) => edit.kind)).toEqual(['unroll']);
    expect(clips().some((clip) => clip.has(Mapped))).toBe(false);
    expect(getEditHistory(world).canUndo()).toBe(true);
  });

  it('is taken back by `unsettle` when the write declines after all: the items go back to the list', async () => {
    await spellOut(world, clips()[1]!, host());
    const unroll = edits[0] as UnrollEdit;

    editor().unsettle(unroll);

    expect(sources()).toEqual(['index.tsx:clip', 'index.tsx:clip', 'index.tsx:clip']);
    for (const clip of clips()) {
      expect(clip.get(Mapped)?.value).toBe(MAP);
      expect(clip.has(Loop)).toBe(false);
    }
    expect(canSpellOut(world, clips()[0]!)).toMatchObject({ ok: false, reason: 'declined' });
  });
});

describe('a <For> with a .map in it, or in one', () => {
  it('is refused before anything changes: what one rendering of it holds is one item\'s of the other list', () => {
    const LOOP = 'index.tsx:3#0123456789abcdef';
    reopen(listed(SHOTS.map((shot) => el('Video', 'clip', { ...shot, __loop: LOOP, __map: 'index.tsx:4!nested' }))));

    editor().editProperty(clips()[1]!, 'end', 6);

    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
    expect(clips().every((clip) => clip.get(Loop)?.value === LOOP)).toBe(true);
  });

  it('is spelled out where it is when the .map around it rendered one item, and refused when it rendered more', () => {
    const LOOP = 'index.tsx:3#0123456789abcdef';
    const NESTED = 'index.tsx:2!nested';
    const lane = () => el('Group', 'lane', { __map: NESTED }, SHOTS.map((shot) => el('Video', 'clip', { ...shot, __loop: LOOP, __map: NESTED })));
    const inLane = (): Entity[] => getEntityChildren(world, find('lane'));
    reopen(scene([el('Sequence', 'row', {}, [lane()])]));

    editor().editProperty(inLane()[1]!, 'end', 6);

    expect(refusals).toEqual([]);
    expect(edits.map((edit) => edit.kind)).toEqual(['unroll', 'prop']);
    expect(edits[0]).toMatchObject({ kind: 'unroll', source: 'index.tsx:clip', loop: LOOP, once: true });
    expect(edits[1]).toMatchObject({ kind: 'prop', name: 'end', value: 6, previous: 7 });

    // Two lanes: the file's one loop is both of theirs.
    reopen(scene([el('Sequence', 'row', {}, [lane(), lane()])]));

    editor().editProperty(inLane()[1]!, 'end', 6);

    expect(edits).toEqual([]);
    expect(refusals).toEqual(['generated']);
    expect(inLane().every((clip) => clip.get(Loop)?.value === LOOP)).toBe(true);
  });
});
