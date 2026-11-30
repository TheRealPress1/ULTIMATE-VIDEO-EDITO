/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * How the compile step, the host and the editor agree to name the elements of
 * a project's source. Everything here is data all three sides read; none of
 * them import each other, and nothing here touches a file or a host.
 *
 * It exists so that a change made on the canvas can be written back to the JSX
 * that produced it: the compile step stamps every composition element with
 * where it came from, the host keeps that stamp on the entity it builds, and
 * the editor hands it back when it wants the source changed.
 */

/**
 * Attribute an element may carry to name itself. An id outlives edits that
 * renumber the file, so it — not the element's position — is what an entity
 * holds once its element has one. It is also how elements point at each other
 * within a render: `syncTo` names the id of the clip it aligns against.
 *
 * Yours to write: an id is any string, and `id="hero"` is worth more to read
 * than anything generated. The editor only stamps elements that have none, and
 * renaming one by hand is safe. Stripped at compile time, so it never reaches
 * a host as a prop; what survives is `SOURCE_ATTR`, which carries it.
 */
export const ID_ATTR = "id";

/**
 * Attribute the compile step stamps onto every composition element, carrying
 * `<file relative to the project>:<id, or position in document order>`.
 * It is what lets an entity be traced back to the JSX that produced it.
 */
export const SOURCE_ATTR = "__source";

/**
 * Attribute the compile step stamps onto every composition element that sits
 * in the body of a `<For>` or `<Index>`, carrying the source of that loop and
 * a digest of the file it was compiled from
 * (`<file>:<position of the loop element>#<digest>`).
 * Every iteration renders the same element, so its entities share one
 * `SOURCE_ATTR` and cannot be written to one at a time; the loop stamp is what
 * lets the editor tell that, gather the loop's entities, and have the source
 * unrolled into one element per iteration before it writes — and the digest is
 * what lets the writer see that the file is no longer the one the editor
 * rendered. To everything but the compile and the writer it is a name and
 * nothing else. Only the nearest loop is named: an element in a loop within a
 * loop is that inner loop's business.
 */
export const LOOP_ATTR = "__loop";

/** The Solid control-flow components whose children render once per item. */
export const LOOP_TAGS: readonly string[] = ["For", "Index"];

export const isLoopTag = (tag: string): boolean => LOOP_TAGS.includes(tag);

/**
 * Attribute the compile step stamps onto every composition element written in
 * the callback of a `.map` (`{shots.map((shot) => <video … />)}`). Like a
 * loop's, its entities share one `SOURCE_ATTR`; unlike a loop's, the editor
 * never writes such a list out on its own: an edit to one of them is refused,
 * as to any element the project renders more than once, until the person asks
 * for the list to be spelled out element by element. The stamp is what that
 * request needs, or why it cannot be made: either a loop stamp
 * (`<file>:<position of the body's first element>#<digest>`, see LOOP_ATTR),
 * when the compile found the list one the file can be asked to spell out, or
 * `<file>:<position>!<decline>` (see `MapDecline`) when it did not. Only the
 * nearest `.map` is named.
 */
export const MAP_ATTR = "__map";

/**
 * Why the compile found a `.map` the file cannot be asked to spell out: its
 * items are computed by code rather than written as JSX (`callback`), are
 * partly built by a component or hold HTML (`component`), hold elements or
 * text that depend on the item (`conditional`), are each several elements
 * side by side (`fragment`), sit in or hold another list (`nested`), or the
 * list is not written where it is shown (`placement`: built into a variable,
 * behind a condition).
 */
export type MapDecline = "callback" | "component" | "conditional" | "fragment" | "nested" | "placement";

const MAP_DECLINES: ReadonlySet<string> = new Set<MapDecline>(["callback", "component", "conditional", "fragment", "nested", "placement"]);

/** The stamp of a `.map` the file cannot be asked to spell out (see `MAP_ATTR`). */
export const formatDeclinedMap = (file: string, position: number, decline: MapDecline): string =>
  `${formatSource(file, position)}!${decline}`;

/** Why a `.map` stamp says its list cannot be spelled out, or undefined for one that says it can. */
export function mapDecline(stamp: string): MapDecline | undefined {
  const decline = /:\d+!([a-z]+)$/.exec(stamp)?.[1];
  return decline !== undefined && MAP_DECLINES.has(decline) ? (decline as MapDecline) : undefined;
}

/**
 * What a prop can be worth in a source file: JSON, essentially. It is the
 * vocabulary an edit is expressed in — the value as a project would have
 * written it, not as a host happens to store it, so a color travels as
 * "#161616" rather than as the number the runtime packs it into.
 */
export type PropValue = number | string | boolean | null | PropValue[] | { [key: string]: PropValue };

/**
 * Whether a value is one a source file could spell — a `PropValue`. An
 * instance of a class (a `Date`, say) is not, however plain its fields:
 * spelled as an object literal it would read back as something else.
 */
export function isPropValue(value: unknown): value is PropValue {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
      return true;
    case "object": {
      if (Array.isArray(value)) return value.every(isPropValue);
      const prototype = Object.getPrototypeOf(value);
      return (prototype === Object.prototype || prototype === null) && Object.values(value as object).every(isPropValue);
    }
    default:
      return false;
  }
}

/**
 * The composition elements — the tags that become entities. Everything else a
 * project renders is either a user component or DOM content under
 * `<htmlPaint>`, neither of which a stamp would mean anything for.
 *
 * Kept in step with the `IntrinsicElements` of "./jsx-runtime" by hand: that
 * one declares types for a compiler, this one is read at runtime.
 */
export const COMPOSITION_TAGS = [
  "stage",
  "scene",
  "group",
  "rect",
  "ellipse",
  "polygon",
  "path",
  "video",
  "image",
  "audio",
  "text",
  "textRange",
  "sequence",
  "captions",
  "adjustmentLayer",
  "solidPaint",
  "linearGradientPaint",
  "radialGradientPaint",
  "angularGradientPaint",
  "imagePaint",
  "videoPaint",
  "colorStop",
  "stroke",
  "shadow",
  "effect",
  "clipPath",
  "mask",
  "animation",
  "keyframeTrack",
  "keyframe",
  "marker",
  "htmlPaint",
  "html",
  "shaderPaint",
  "surfacePaint",
  "surface",
] as const;

export type CompositionTag = (typeof COMPOSITION_TAGS)[number];

const TAGS: ReadonlySet<string> = new Set(COMPOSITION_TAGS);

/**
 * Whether a tag names a composition element, in either spelling: the camelCase
 * intrinsics a project is authored in, and the PascalCase components the
 * compile step canonicalizes them into (see @diffusionstudio/reconciler's
 * "elements"). Both are the same element, so both are stamped.
 */
export function isCompositionTag(tag: string): boolean {
  return TAGS.has(tag) || TAGS.has(tag.charAt(0).toLowerCase() + tag.slice(1));
}

/**
 * A source id is `file:locator`, where a numeric locator is the element's
 * position in document order and anything else is its id. The file is where the
 * element was last seen: an id that moved to another file reads as gone rather
 * than as some other element, which is the safe way to be wrong.
 */
export function parseSource(id: string): { file: string; locator: number | string } | undefined {
  const at = id.lastIndexOf(":");
  if (at < 0) return undefined;

  const suffix = id.slice(at + 1);
  if (!suffix) return undefined;

  const index = Number(suffix);
  // Anonymous positions are emitted as canonical nonnegative decimal
  // integers. Leading-zero, exponent and hex spellings are stable authored
  // ids, even when Number() happens to accept them.
  const positional = Number.isSafeInteger(index) && index >= 0 && String(index) === suffix;
  return { file: id.slice(0, at), locator: positional ? index : suffix };
}

/** The inverse of `parseSource`. */
export const formatSource = (file: string, locator: number | string): string => `${file}:${locator}`;
