/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which loops the file can be asked to spell out, element by element, decided
// once for the two parsers that have to agree on it: the compile (`./source`,
// Babel), which stamps a `.map`'s elements with the answer so the editor can
// refuse before it touches anything, and the writer (`./edit`, ts-morph),
// which does the spelling out. Each reads its own tree into the plain shape
// below and asks `spellDecline`: two trees, one answer.

import { isCompositionTag, isLoopTag } from "@diffusionstudio/jsx";

import type { MapDecline } from "@diffusionstudio/jsx";

/** What a loop's callback returns, and what that holds, as far as copying it goes. */
export type BodyShape =
  | { kind: "element"; tag: string; children: BodyShape[] }
  | { kind: "fragment"; children: BodyShape[] }
  /** Text JSX keeps: not the whitespace it drops around a line break. */
  | { kind: "text" }
  /**
   * A `{…}` with something in it (a comment is left out), or a callback that
   * returns something other than JSX: whether JSX is in it, and a list (a
   * `.map`, a `<For>`).
   */
  | { kind: "expression"; jsx: boolean; loop: boolean };

/** A `<For>`/`<Index>` or a `.map`, as far as spelling it out goes. */
export interface LoopShape {
  kind: "for" | "map";
  /** Written as the whole of a `{…}` child of an element, which its copies can take the place of. A `<For>` always is. */
  placed: boolean;
  /** Inside the callback of another loop or `.map`, which renders it once per item of its own. */
  nested: boolean;
  /**
   * What the callback returns: undefined when it is not written out there (a
   * function passed by name), `statements` when its body does more than
   * return.
   */
  returns: BodyShape | "statements" | undefined;
}

/** Solid's components that render one thing or another. */
const CONDITIONAL_TAGS: ReadonlySet<string> = new Set(["Show", "Switch", "Match"]);

const isText = (tag: string): boolean => tag === "text" || tag === "Text";

/**
 * Why the file cannot be asked to spell `loop` out, or undefined when it can:
 * its callback returns JSX the writer can copy once per item, made of
 * composition elements only, each holding what a copy can hold — a `<text>`
 * text, anything else elements. What depends on the item in there is written
 * down as the canvas rendered it, so how the list and the values are computed
 * does not matter; what an item consists of has to be the same for all of
 * them. A `<For>` may render several elements side by side; a `.map`, not yet.
 */
export function spellDecline(loop: LoopShape): MapDecline | undefined {
  if (!loop.placed) return "placement";
  if (loop.nested) return "nested";

  const body = loop.returns;
  if (body === undefined || body === "statements") return "callback";
  if (body.kind === "expression") return body.jsx ? (body.loop ? "nested" : "conditional") : "callback";
  if (body.kind === "text") return "callback";
  if (body.kind === "element") return elementDecline(body);

  if (loop.kind === "map") return "fragment";
  if (!body.children.length) return "callback";
  for (const root of body.children) {
    const decline = elementDecline(root);
    if (decline) return decline;
  }
  return undefined;
}

/** Why a copy of `node` cannot be written, as one of an item's elements. */
function elementDecline(node: BodyShape): MapDecline | undefined {
  if (node.kind === "expression") return node.jsx && node.loop ? "nested" : "conditional";
  if (node.kind === "fragment") return "fragment";
  if (node.kind === "text") return "conditional";

  if (isLoopTag(node.tag)) return "nested";
  if (CONDITIONAL_TAGS.has(node.tag)) return "conditional";
  if (!isCompositionTag(node.tag)) return "component";

  for (const child of node.children) {
    const decline = isText(node.tag) ? saidDecline(child) : elementDecline(child);
    if (decline) return decline;
  }
  return undefined;
}

/** Why a copy of a `<text>` cannot say what `child` says: what it says is read off the canvas, however it is computed; an element in it is not. */
function saidDecline(child: BodyShape): MapDecline | undefined {
  if (child.kind === "text" || (child.kind === "expression" && !child.jsx)) return undefined;
  return child.kind === "expression" && child.loop ? "nested" : "conditional";
}
