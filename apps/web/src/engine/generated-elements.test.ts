import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { authoredElement, mount } from '@diffusionstudio/reconciler';
import { Loop, Source, createRuntimeWorld, getEntityTree } from '@diffusionstudio/runtime';
import { getDocumentEditor } from './editor';
import { generatedElements as findGenerated, generatedWarning } from './generated-elements';
import { setSpellOutHost } from './make-editable';
import { bundle, el } from './project-fixture';

import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';
import type { Spec } from './project-fixture';

afterAll(() => vi.unstubAllGlobals());

// What `check` tells an agent of the elements a project's code renders more than once: one finding per element the
// copies are of, how many copies there are, and whether Make clips editable could write them out. The projects are
// what the compile would have rendered, as data.
const MAP = 'index.tsx:4#0123456789abcdef';
const SHOTS = [
  { src: 'a.mp4', start: 0, end: 3 },
  { src: 'b.mp4', start: 3, end: 7 },
  { src: 'c.mp4', start: 7, end: 12 },
];

const stage = (scenes: Spec[]) => el('Stage', 'stage', {}, scenes);
const scene = (id: string, children: Spec[]) => el('Scene', id, { width: 1920, height: 1080, active: id === 'scene' }, children);
// Three clips a `.map` renders in a row after a clip of its own, each with a fade, under `stamp`.
const listed = (stamp = MAP, row: Record<string, unknown> = {}) => stage([scene('scene', [
  el('Sequence', 'row', row, [
    el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }),
    ...SHOTS.map((shot) => el('Video', 'clip', { ...shot, __map: stamp }, [el('Animation', 'fade', { type: 'fade', duration: 0.5, __map: stamp })])),
  ]),
])]);
// Three shots a component renders, each a group of two rects, with no list the compile found.
const shots = () => stage([scene('scene', [
  el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }),
  ...[0, 1, 2].map((index) => el('Group', 'shot', { start: index * 3, end: index * 3 + 3 }, [
    el('Rect', 'shotcard', { width: 100, height: 100, fill: '#0b1630' }),
    el('Rect', 'shotaccent', { x: 9, y: 76, width: 12, height: 12, fill: '#db0a40' }),
  ])),
])]);

let world: World | undefined;
let mounted: Mount | undefined;

function open(project: Spec): World {
  world = createRuntimeWorld('generated-elements');
  mounted = mount(bundle(project), world);
  return world;
}

const find = (id: string): Entity => world!.query(Source).find((entity) => entity.get(Source)?.value === `index.tsx:${id}`)!;
const all = (id: string): Entity[] => world!.query(Source).filter((entity) => entity.get(Source)?.value === `index.tsx:${id}`);

/**
 * What `generatedElements` finds under `root`, held against the editor's own guard: an element is in a finding (it is
 * the copies', or inside one) exactly when the editor would refuse a hand edit to it as generated, lock aside.
 */
function generatedElements(world: World, root: Entity) {
  const found = findGenerated(world, root);
  const source = (entity: Entity) => entity.get(Source)!.value;
  const covered = new Set(world.query(Source)
    .filter((entity) => found.some((finding) => finding.source === source(entity)))
    .flatMap((copy) => getEntityTree(world, copy).map(source)));
  const under = getEntityTree(world, root).filter((entity) => authoredElement(entity));
  const refused = under.filter((entity) => getDocumentEditor(world).blocked(entity, 'locked') === 'generated').map(source);
  expect([...new Set(refused)].sort()).toEqual([...new Set(under.map(source).filter((name) => covered.has(name)))].sort());
  return found;
}

afterEach(() => {
  mounted?.dispose();
  world?.destroy();
  world = mounted = undefined;
});

describe('the elements a part of the project renders more than once', () => {
  it('reports a list once, by its items, with how many there are and that Make clips editable can write it out', () => {
    open(listed());

    const found = generatedElements(world!, find('scene'));

    expect(found).toEqual([{ source: 'index.tsx:clip', copies: 3, by: 'map' }]);
    expect(generatedWarning(found[0]!)).toBe('Rendered 3 times from one element in the code (a `.map`), so the editor refuses hand edits to each copy: an edit to one would change them all. Write each copy as its own element with a literal id. The person can also do that with Make clips editable on one of them.');
    // Checked from the row, or from one of its items, it is the same list.
    expect(generatedElements(world!, find('row'))).toEqual(found);
    expect(generatedElements(world!, find('clip'))).toEqual(found);
    // A clip of its own beside it has nothing to report.
    expect(generatedElements(world!, find('a'))).toEqual([]);
  });

  it('says Make clips editable cannot write a list out in a project that reacts to signals, where it refuses at once', () => {
    open(listed());
    const host = (reactive: boolean) => ({ reactive: () => reactive, flush: async () => {}, plan: async () => { throw new Error('not planned'); } });

    // The page that mounted it says it does not react: the command can write the list out.
    setSpellOutHost(world!, host(false));
    expect(generatedElements(world!, find('scene'))).toEqual([{ source: 'index.tsx:clip', copies: 3, by: 'map' }]);

    setSpellOutHost(world!, host(true));
    const [found] = generatedElements(world!, find('scene'));
    expect(found).toMatchObject({ by: 'map', unspellable: expect.stringContaining('reacts to signals') });
    expect(generatedWarning(found!)).toMatch(/literal id\. Make clips editable can't do it here\. The project reacts to signals/);
    expect(generatedWarning(found!)).not.toContain('The person can also do that');
  });

  it('says why Make clips editable cannot write a list out, when it cannot', () => {
    open(listed('index.tsx:4!component'));

    const [found] = generatedElements(world!, find('scene'));

    expect(found).toMatchObject({ source: 'index.tsx:clip', copies: 3, by: 'map', unspellable: expect.stringContaining('built by a component') });
    expect(generatedWarning(found!)).toMatch(/literal id\. Make clips editable can't do it here\. Part of each item is built by a component/);
  });

  it('reports what a component renders three times by the top of each copy, not by every element in it', () => {
    open(shots());

    const found = generatedElements(world!, find('scene'));

    expect(found).toEqual([{ source: 'index.tsx:shot', copies: 3, by: 'other', unspellable: expect.stringContaining('component') }]);
    expect(generatedWarning(found[0]!)).toContain('(a component used more than once, or a list the editor can\'t find)');
  });

  it('counts the copies in other scenes too, and reports nothing for a scene that has none of them', () => {
    const card = () => el('Text', 'card', { x: 100, y: 100, start: 0, end: 3 }, [], 'Chapter');
    open(stage([
      scene('scene', [el('Video', 'a', { src: 'a.mp4', start: 0, end: 5 }), card()]),
      scene('other', [card()]),
      scene('plain', [el('Video', 'b', { src: 'b.mp4', start: 0, end: 5 })]),
    ]));

    expect(generatedElements(world!, find('scene'))).toEqual([expect.objectContaining({ source: 'index.tsx:card', copies: 2 })]);
    expect(generatedElements(world!, find('plain'))).toEqual([]);
  });

  it('reports a list on a locked track: unlocked, its clips would still be refused', () => {
    open(listed(MAP, { locked: true }));

    expect(generatedElements(world!, find('scene'))).toEqual([expect.objectContaining({ source: 'index.tsx:clip', copies: 3 })]);
  });

  it('leaves out a <For> the editor writes out on the first edit, and reports one it cannot', () => {
    open(shots());
    // Every element of each iteration carries the loop's stamp: the editor can tell one iteration from the next.
    for (const entity of [...all('shot'), ...all('shotcard'), ...all('shotaccent')]) entity.add(Loop({ value: 'index.tsx:loop' }));
    expect(generatedElements(world!, find('scene'))).toEqual([]);

    // Something in the body it cannot place (a component's elements, say): it is every iteration's element.
    for (const entity of all('shotaccent')) entity.remove(Loop);
    const found = generatedElements(world!, find('scene'));
    expect(found).toEqual([{ source: 'index.tsx:shot', copies: 3, by: 'loop', unspellable: expect.any(String) }]);
    // Not offered for a `<For>`: the agent is not to send the person to it.
    expect(generatedWarning(found[0]!)).toBe("Rendered 3 times from one element in the code (a `<For>` the editor can't write out), so the editor refuses hand edits to each copy: an edit to one would change them all. Write each copy as its own element with a literal id. Make clips editable can't do it here. It writes out a `.map`, not a `<For>`.");
  });

  it('reports nothing in a project that renders each of its elements once', () => {
    open(stage([scene('scene', [
      el('Sequence', 'seq', { name: 'A-roll' }, [
        el('Video', 'v1', { src: 'a.mp4', start: 0, end: 5 }),
        el('Video', 'v2', { src: 'c.mp4', start: 5, end: 12 }, [el('Animation', 'fade', { type: 'fade', duration: 0.5 })]),
      ]),
      el('Text', 'title', { x: 100, y: 200, start: 1, end: 4, fontSize: 80 }, [], 'Hello'),
      el('Audio', 'aud', { src: 'm.mp3', start: 0, end: 30 }),
      el('Captions', 'cap', { src: 'words.json', start: 0, end: 10 }),
    ])]));

    expect(generatedElements(world!, find('stage'))).toEqual([]);
  });
});
