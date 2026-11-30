import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  for (const name of ['DOMMatrix', 'HTMLImageElement', 'HTMLCanvasElement', 'HTMLElement', 'Element', 'Text', 'Path2D', 'OffscreenCanvas', 'ResizeObserver']) vi.stubGlobal(name, class {});
  vi.stubGlobal('document', { fonts: { addEventListener() {} }, createTextNode: (text: string) => Object.assign(new Text(), { data: text, textContent: text, remove() {} }) });
});
import { createRequire } from 'node:module';
import { transformAsync } from '@babel/core';
import { build } from 'esbuild';
import { canonicalizeTagsPlugin, inspectPlugin, sourcePlugin } from '@desktop/source';
import { authoredElement, mount } from '@diffusionstudio/reconciler';
import { createRuntimeWorld, Source, Stage } from '@diffusionstudio/runtime';
import { generatedElements } from './generated-elements';

import type { Mount } from '@diffusionstudio/reconciler';
import type { World } from 'koota';

afterAll(() => vi.unstubAllGlobals());

// The docs agents learn from write every clip as its own element, so each one the person reaches for can be edited
// by hand: the example, the walkthrough's hand-made A-roll and the brand kit's product tour, compiled the way the app
// compiles a project and mounted, render nothing more than once.

const docs = join(__dirname, '..', '..', '..', '..', 'docs');
const load = createRequire(import.meta.url);
const preset = (name: string): unknown => {
  const loaded = load(name) as { default?: unknown };
  return loaded.default ?? loaded;
};

/** The project whose entry is `index.tsx` in `dir`, every file of it compiled with the desktop's babel plugins, bundled as main bundles it. */
const compile = async (dir: string): Promise<string> => (await build({
  entryPoints: [join(dir, 'index.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  external: ['solid-js', 'solid-js/*', '@diffusionstudio/jsx'],
  plugins: [{
    name: 'project',
    setup(plugins) {
      plugins.onLoad({ filter: /\.tsx?$/ }, async ({ path }) => {
        const file = relative(dir, path);
        const code = (await transformAsync(await readFile(path, 'utf8'), {
          filename: path,
          babelrc: false,
          configFile: false,
          plugins: [[sourcePlugin, { file }], canonicalizeTagsPlugin, [inspectPlugin, { file }]],
          presets: [
            [preset('babel-preset-solid'), { generate: 'universal', moduleName: '@diffusionstudio/jsx' }],
            [preset('@babel/preset-typescript'), { onlyRemoveTypeImports: true }],
          ],
        }))!.code!;
        return { contents: code, loader: 'js' };
      });
    },
  }],
})).outputFiles[0]!.text;

const folders: string[] = [];
const open: { world: World; mounted: Mount }[] = [];
afterEach(async () => {
  for (const { world, mounted } of open.splice(0)) { mounted.dispose(); world.destroy(); }
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

/** Whether the code renders a list where it could write elements: the shape the editor refuses or writes out on its own. */
const lists = (code: string): boolean => /<For\b|\.map\(/.test(code);

/** A project folder holding `files`, mounted: what renders more than once in it, and how many clips and titles it has. */
async function mounted(files: Record<string, string>) {
  // Real, as the paths esbuild hands the loader are: the stamps name files relative to it.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'docs-editable-')));
  folders.push(dir);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  const world = createRuntimeWorld('docs-editable');
  open.push({ world, mounted: mount(await compile(dir), world) });
  const clips = world.query(Source).filter((entity) => ['video', 'text'].includes(authoredElement(entity)?.tag ?? '')).length;
  return { generated: generatedElements(world, world.query(Stage)[0]!), clips };
}

/** The first `tsx` block after `heading` in a docs page. */
const snippet = (page: string, heading: string): string => {
  const at = page.indexOf('```tsx', page.indexOf(heading));
  return page.slice(at + '```tsx'.length, page.indexOf('```', at + 1));
};

describe('the docs agents learn from', () => {
  it('can tell a list from clips written out: a .map of clips renders one element three times', async () => {
    const { generated } = await mounted({ 'index.tsx': `const SHOTS = [{ src: "a.mp4", start: 0, end: 3 }, { src: "b.mp4", start: 3, end: 6 }, { src: "c.mp4", start: 6, end: 9 }];
export default function Reel() {
  return <stage><scene id="reel" width={1080} height={1920} active><sequence>{SHOTS.map((shot) => <video id="clip" src={shot.src} start={shot.start} end={shot.end} />)}</sequence></scene></stage>;
}` });
    expect(generated).toEqual([expect.objectContaining({ source: 'index.tsx:clip', copies: 3, by: 'map' })]);
    expect(lists('{SHOTS.map((shot) => <video />)}')).toBe(true);
    expect(lists('<For each={SHOTS}>{(shot) => <video />}</For>')).toBe(true);
  });

  it('write the basics example\'s clips and titles one element each', async () => {
    const example = await readFile(join(docs, 'examples', '01-basics.tsx'), 'utf8');
    const { generated, clips } = await mounted({ 'index.tsx': example });
    expect(generated).toEqual([]);
    expect(lists(example)).toBe(false);
    expect(clips).toBe(4);
  });

  it('write the talking-head walkthrough\'s A-roll one element per kept range', async () => {
    const page = await readFile(join(docs, 'guides', 'walkthroughs', 'talking-head.md'), 'utf8');
    const code = snippet(page, '## 4. Or lay out the A-roll by hand');
    const { generated, clips } = await mounted({ 'index.tsx': code });
    expect(generated).toEqual([]);
    // A <For> of inline clips is written out on the first edit, but an agent copying it would build its next one from data too.
    expect(lists(code)).toBe(false);
    expect(clips).toBe(4);
  });

  it('write the brand kit\'s product tour one element per clip', async () => {
    const kit = join(docs, 'brand', 'assets');
    // Its inputs filled in, as a project that copies it would.
    const tour = (await readFile(join(kit, 'compositions', 'product-tour.tsx'), 'utf8')).replace(/: "",/g, ': "x.mp4",');
    const { generated, clips } = await mounted({
      'index.tsx': 'import ProductTour from "./compositions/product-tour";\nexport default function Project() {\n  return <stage><ProductTour /></stage>;\n}\n',
      'compositions/product-tour.tsx': tour,
      ...Object.fromEntries(await Promise.all(['lower-third.tsx', 'media-grid.tsx', 'tokens.ts'].map(async (name) => [`components/${name}`, await readFile(join(kit, 'components', name), 'utf8')]))),
    });
    expect(generated).toEqual([]);
    expect(lists(tour)).toBe(false);
    // Eight clips, and the lower third's two lines.
    expect(clips).toBe(10);
  });
});
