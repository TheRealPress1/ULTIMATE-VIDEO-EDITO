import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { createRequire } from 'node:module';
import { transformAsync } from '@babel/core';
import { build, transform } from 'esbuild';
import { applyEdits } from '@desktop/edit';
import { WriteLineage } from '@desktop/loop-stamp';
import { canonicalizeTagsPlugin, inspectPlugin, sourcePlugin } from '@desktop/source';
import { planWrite } from '@desktop/write-plan';
import { mount } from '@diffusionstudio/reconciler';
import { Mapped, Source, createRuntimeWorld } from '@diffusionstudio/runtime';
import { getDocumentEditor } from './editor';
import { applyExternalEdit, captureComposition, recordComposition } from './external-edit';
import { isGenerated } from './generated';
import { canSpellOut, spellOut } from './spell-out';

import type { SourceEdit } from '@desktop/edit-types';
import type { Mount } from '@diffusionstudio/reconciler';
import type { Entity, World } from 'koota';
import type { SpellOutHost, SpellOutReason } from './spell-out';

afterAll(() => vi.unstubAllGlobals());

// A `.map` from the file to the canvas and back, compiled the way the app compiles it (the desktop's babel plugins, then
// esbuild) and mounted on the reactive build of Solid: spelled out through the editor, with main's dry run and the
// desktop's strict patcher on a file in a temporary folder. The file it leaves must render exactly what the canvas showed,
// and a list the compile found it cannot spell out must be refused with that reason, nothing written.

const load = createRequire(import.meta.url);
const preset = (name: string): unknown => {
  const loaded = load(name) as { default?: unknown };
  return loaded.default ?? loaded;
};

const babel = async (source: string, file = 'index.tsx'): Promise<string> => (await transformAsync(source, {
  filename: file,
  babelrc: false,
  configFile: false,
  plugins: [[sourcePlugin, { file }], canonicalizeTagsPlugin, [inspectPlugin, { file }]],
  presets: [
    [preset('babel-preset-solid'), { generate: 'universal', moduleName: '@diffusionstudio/jsx' }],
    [preset('@babel/preset-typescript'), { onlyRemoveTypeImports: true }],
  ],
}))!.code!;

const compile = async (source: string): Promise<string> => (await transform(await babel(source), { format: 'cjs', loader: 'js' })).code;

/** The project in the folder bundled the way main bundles it: every file of it compiled, a planned write's `texts` over the disk's. */
const bundleFolder = async (texts: ReadonlyMap<string, string> = new Map()): Promise<string> => {
  const root = await realpath(dir);
  const result = await build({
    entryPoints: [join(root, 'index.tsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    external: ['solid-js', 'solid-js/*', '@diffusionstudio/jsx'],
    logLevel: 'silent',
    plugins: [{
      name: 'project',
      setup(project) {
        project.onLoad({ filter: /\.tsx?$/ }, async ({ path }) => {
          const file = relative(root, path);
          return { contents: await babel(texts.get(file) ?? await readFile(path, 'utf8'), file), loader: 'js' };
        });
      },
    }],
  });
  return result.outputFiles[0]!.text;
};

const SHOTS = `const SHOTS = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7, sourceIn: 20.004 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`;

const project = (body: string, header = SHOTS): string => `import { For, Show } from "solid-js";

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

let dir: string;
let world: World;
let mounted: Mount;
let lineage: WriteLineage;
let written: SourceEdit[][];

/** `value` with its numbers to the microsecond, as the writer spells them. */
const exact = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (_, inner: unknown) => (typeof inner === 'number' ? Math.round(inner * 1e6) / 1e6 : inner));
const source = (): Promise<string> => readFile(join(dir, 'index.tsx'), 'utf8');
const items = (id: string): Entity[] => world.query(Source).filter((entity) => entity.get(Source)?.value === `index.tsx:${id}`);

const open = async (text: string): Promise<void> => {
  await writeFile(join(dir, 'index.tsx'), text);
  mounted = mount(await compile(text), world);
};

/**
 * What the editor page hands the spell-out: the mount's reactivity, main's dry run (compiled by `bundled`), and a flush
 * that writes what the editor asked for with the desktop's patcher, as the edit writer would.
 */
const host = (
  bundled = async (texts: ReadonlyMap<string, string>) => compile(texts.get('index.tsx') ?? await source()),
): SpellOutHost & { plan: ReturnType<typeof vi.fn> } => {
  const queue: SourceEdit[] = [];
  getDocumentEditor(world).onWrite((edit) => {
    if (edit.kind === 'unroll') queue.push({ kind: edit.kind, source: edit.source, loop: edit.loop, iterations: edit.iterations });
  });
  return {
    reactive: () => mounted.reactive() || mounted.inspect.length > 0,
    flush: async () => {
      const edits = queue.splice(0);
      if (!edits.length) return;
      written.push(edits);
      const result = await applyEdits({ dir, strict: true, lineage }, edits);
      if (result.error) throw new Error(result.error);
      getDocumentEditor(world).restamp(result.ids ?? {});
    },
    plan: vi.fn((edits: SourceEdit[]) => planWrite({ dir, lineage }, edits, async (texts) => ({ ok: true, code: await bundled(texts) }))),
  };
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'spell-out-'));
  lineage = new WriteLineage();
  written = [];
  world = createRuntimeWorld('spell-out');
});

afterEach(async () => {
  mounted?.dispose();
  world.destroy();
  await rm(dir, { recursive: true, force: true });
});

describe('a .map spelled out', () => {
  it.each([
    [
      'over a list written at the top of the file',
      `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} />)}`,
      SHOTS,
      'clip',
    ],
    [
      'with children, index arithmetic and template literals, over a list written in the call',
      `{[1, 2, 3].map((n, i) => (
            <group id="clip" name={\`Shot \${n}\`} start={i * 3} end={i * 3 + 3}>
              <rect id="card" width={10 * n} height={10} fill="#0b1630" />
            </group>
          ))}`,
      '',
      'clip',
    ],
    [
      'reading values that do not depend on the item',
      `{SHOTS.map((shot) => (
            <group id="clip" x={MARGIN} start={shot.start} end={shot.end}>
              <text id="label" fontSize={SIZE}>{TITLE}</text>
            </group>
          ))}`,
      `${SHOTS}const MARGIN = 40;\nconst SIZE = 48;\nconst TITLE = "Cut";\n`,
      'clip',
    ],
    [
      'from a block that returns the element',
      `{SHOTS.map((shot) => {
            return <video id="clip" src={shot.src} start={shot.start} end={shot.end} />;
          })}`,
      SHOTS,
      'clip',
    ],
    [
      'over ranges chained into clips elsewhere in the file',
      `{clips.map((clip) => <video id="clip" src="take.mov" start={clip.start} sourceIn={clip.sourceIn} sourceOut={clip.sourceOut} />)}`,
      `const kept = [
  { sourceIn: 12.36, sourceOut: 17.08 },
  { sourceIn: 21.5, sourceOut: 26.94 },
  { sourceIn: 31.12, sourceOut: 33.4 },
];
let cursor = 0;
const clips = kept.map((range) => {
  const start = cursor;
  cursor += range.sourceOut - range.sourceIn;
  return { ...range, start };
});
`,
      'clip',
    ],
    [
      'written in parentheses',
      `{(SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} />))}`,
      SHOTS,
      'clip',
    ],
    [
      'over items that leave a field out',
      `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} sourceIn={shot.sourceIn} muted={shot.muted} />)}`,
      `const SHOTS: { src: string; start: number; end: number; sourceIn?: number; muted?: boolean }[] = [
  { src: "a.mp4", start: 0, end: 3, sourceIn: 0 },
  { src: "b.mp4", start: 3, end: 7 },
  { src: "c.mp4", start: 7, end: 12.367, sourceIn: 1.5 },
];
`,
      'clip',
    ],
    [
      'of titles computed from the item',
      `{["one", "two", "three"].map((word, i) => <text id="clip" start={i} end={i + 1}>{word.toUpperCase()}</text>)}`,
      '',
      'clip',
    ],
  ])('%s is written out item by item, and the file renders what the canvas showed', async (_, list, header, id) => {
    await open(project(list!, header!));
    const before = captureComposition(world);
    const [, second] = items(id!);
    expect(canSpellOut(world, second!)).toEqual({ ok: true, file: 'index.tsx', count: 3 });

    expect(await spellOut(world, second!, host())).toEqual({ ok: true, file: 'index.tsx', count: 3 });

    const text = await source();
    expect(text.slice(text.indexOf('<sequence'))).not.toContain('.map(');
    expect(written).toHaveLength(1);
    // The stage is what it was, under the copies' names; and it is what the file says, to the microsecond the file
    // keeps (the canvas holds what the list computed, 4.719999999999999 for 4.72).
    const after = captureComposition(world);
    expect(JSON.stringify(after).replaceAll(/index\.tsx:(\w+)-[23]\b/g, 'index.tsx:$1')).toBe(JSON.stringify(before));
    expect(exact(after)).toEqual(exact(recordComposition(await compile(text))));
    // Every item is an element of its own now.
    for (const entity of world.query(Source)) expect(isGenerated(world, entity) || entity.has(Mapped)).toBe(false);
    expect(items(`${id}-2`)).toHaveLength(1);
  });
});

describe('a .map the compile found it cannot spell out', () => {
  it.each<[string, string, string, SpellOutReason]>([
    ['a component in each item', `{SHOTS.map((shot) => <group id="clip"><Badge src={shot.src} /></group>)}`, `${SHOTS}const Badge = (props: { src: string }) => <rect id="badge" name={props.src} width={10} />;\n`, 'component'],
    ['a list in each item', `{[SHOTS, SHOTS].map((row) => <group id="lane">{row.map((shot) => <video id="clip" src={shot.src} />)}</group>)}`, SHOTS, 'nested'],
    ['an element only some items have', `{SHOTS.map((shot, i) => <group id="clip">{i === 0 && <rect id="badge" width={10} height={10} />}</group>)}`, SHOTS, 'conditional'],
    ['several elements per item', `{SHOTS.map((shot) => <><video id="clip" src={shot.src} /><rect id="badge" width={10} /></>)}`, SHOTS, 'fragment'],
    ['a callback with statements of its own', `{SHOTS.map((shot) => { const end = shot.end; return <video id="clip" src={shot.src} end={end} />; })}`, SHOTS, 'callback'],
    ['a list kept behind a condition', `{SHOTS.length > 0 && SHOTS.map((shot) => <video id="clip" src={shot.src} />)}`, SHOTS, 'placement'],
  ])('is refused for %s with the reason, and nothing is written', async (_, list, header, reason) => {
    const text = project(list!, header!);
    await open(text);
    const [first] = items('clip');
    const main = host();

    expect(canSpellOut(world, first!)).toMatchObject({ ok: false, reason });
    expect(await spellOut(world, first!, main)).toMatchObject({ ok: false, reason });

    expect(main.plan).not.toHaveBeenCalled();
    expect(await source()).toBe(text);
    expect(items('clip').every((entity) => entity.has(Mapped))).toBe(true);
  });
});

describe('a .map whose items something else in the file counts', () => {
  it('is not written out, since the file would then render something else', async () => {
    // Each item is counted as it renders; the total is shown after the list. Written out, nothing counts them.
    const header = `${SHOTS}const used: string[] = [];
const use = (src: string) => (used.push(src), src);
`;
    const text = project(`{SHOTS.map((shot) => <video id="clip" src={use(shot.src)} start={shot.start} end={shot.end} />)}
          <text id="count">{\`\${used.length} clips\`}</text>`, header);
    await open(text);
    const main = host();

    const result = await spellOut(world, items('clip')[0]!, main);

    expect(result).toMatchObject({ ok: false, reason: 'mismatch', detail: expect.stringContaining('index.tsx:count says something else') });
    expect(main.plan).toHaveBeenCalledTimes(1);
    expect(written).toEqual([]);
    expect(await source()).toBe(text);
    expect(items('clip')).toHaveLength(3);
  });
});

describe('a .map over a list imported from another file', () => {
  const index = project(`{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} />)}`, 'import { SHOTS } from "./shots";\n');
  const shots = (extra = ''): string => `export ${SHOTS.replace('];', `${extra}];`)}`;

  const openFolder = async (): Promise<void> => {
    await writeFile(join(dir, 'shots.ts'), shots());
    await writeFile(join(dir, 'index.tsx'), index);
    mounted = mount(await bundleFolder(), world);
  };

  it('is written out item by item, and the file renders what the canvas showed', async () => {
    await openFolder();
    const before = captureComposition(world);

    expect(await spellOut(world, items('clip')[1]!, host(bundleFolder))).toEqual({ ok: true, file: 'index.tsx', count: 3 });

    expect(await source()).toContain('<video id="clip-3" src="c.mp4" start={7} end={12.367} />');
    expect(JSON.stringify(captureComposition(world)).replaceAll(/index\.tsx:(\w+)-[23]\b/g, 'index.tsx:$1')).toBe(JSON.stringify(before));
    expect(exact(captureComposition(world))).toEqual(exact(recordComposition(await bundleFolder())));
  });

  it('is not written out over a shot an agent added there that the canvas does not show yet', async () => {
    await openFolder();
    // The file the list is written in is the one the canvas compiled: only the project as a whole says otherwise.
    await writeFile(join(dir, 'shots.ts'), shots('  { src: "d.mp4", start: 12.367, end: 15, sourceIn: 0 },\n'));
    const main = host(bundleFolder);

    const result = await spellOut(world, items('clip')[1]!, main);

    expect(result).toMatchObject({ ok: false, reason: 'stale' });
    expect(main.plan).toHaveBeenCalledTimes(1);
    expect(written).toEqual([]);
    expect(await source()).toBe(index);
    expect(items('clip')).toHaveLength(3);
    expect(items('clip').every((entity) => entity.has(Mapped))).toBe(true);
  });
});

describe('a .map an agent edited in place', () => {
  it('takes the stamps of the file it was edited into, and is spelled out over that file', async () => {
    const list = `{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} />)}`;
    await open(project(list));
    const next = project(list).replace('>Hello<', '>Hello again<');
    await writeFile(join(dir, 'index.tsx'), next);

    expect(applyExternalEdit(world, mounted, await compile(next))).toMatchObject({ applied: true });
    const stamp = items('clip')[0]!.get(Mapped)!.value;
    expect(items('clip').every((entity) => entity.get(Mapped)?.value === stamp)).toBe(true);

    expect(await spellOut(world, items('clip')[1]!, host())).toMatchObject({ ok: true, count: 3 });
    expect(await source()).toContain('>Hello again<');
    expect(await source()).toContain('<video id="clip-3" src="c.mp4" start={7} end={12.367} />');
  });
});
