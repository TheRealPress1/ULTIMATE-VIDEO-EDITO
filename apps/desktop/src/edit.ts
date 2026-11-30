/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */


import { randomInt } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { IndentationText, Project, SyntaxKind } from "ts-morph";

import { ID_ATTR, INSPECT_TAG, formatSource, isCompositionTag, isLoopTag, parseSource } from "@diffusionstudio/jsx";

import { writeFileAtomic } from "./atomic";
import { digestOf, fileDigest } from "./loop-stamp";
import { spellDecline } from "./spell-shape";

import type { PropValue } from "@diffusionstudio/jsx";
import type {
  ArrowFunction,
  CallExpression,
  FunctionExpression,
  JsxAttribute,
  JsxElement,
  JsxFragment,
  JsxOpeningElement,
  JsxSelfClosingElement,
  Node,
  SourceFile,
} from "ts-morph";

export type * from "./edit-types";
import type {
  SourceContext,
  SourceEdit,
  SourceInsert,
  SourceIteration,
  SourceMove,
  SourceRemove,
  SourceReroll,
  SourceUnroll,
  SourceVariable,
  Spelling,
  UnrollDecline,
  WriteResult,
} from "./edit-types";
import type { BodyShape, LoopShape } from "./spell-shape";

/** The opening half of a JSX element — where its attributes live. */
type JsxTag = JsxOpeningElement | JsxSelfClosingElement;

const SOURCE_FILE = /\.[jt]sx?$/;

const absolute = (dir: string, file: string): string => join(dir, ...file.split("/"));

// ---------------------------------------------------------------------------
// The numbering

/**
 * Every JSX element in document order — the same sequence `./source` numbers,
 * so the nth entry here is the element the nth position refers to. Walked
 * rather than collected: `getDescendants` would wrap every token in the file
 * to find the handful that are elements.
 */
function tags(sourceFile: SourceFile): JsxTag[] {
  return tagsIn(sourceFile);
}

/** The JSX elements at and under `node`, in document order. */
function tagsIn(node: Node): JsxTag[] {
  const found: JsxTag[] = [];
  const visit = (candidate: Node): void => {
    if (candidate.isKind(SyntaxKind.JsxSelfClosingElement)) found.push(candidate);
    else if (candidate.isKind(SyntaxKind.JsxElement)) found.push(candidate.getOpeningElement());
  };
  visit(node);
  node.forEachDescendant(visit);
  return found;
}

const tagName = (tag: JsxTag): string => tag.getTagNameNode().getText();

const attributeOf = (tag: JsxTag, name: string): JsxAttribute | undefined =>
  tag.getAttribute(name)?.asKind(SyntaxKind.JsxAttribute);

/**
 * The attribute an element is named by: the last `id` it carries that is a
 * string, which is the one the compile stamps it with (see `sourcePlugin` in
 * `./source`). An `id` written as an expression names nothing — the compile
 * drops it unread — so an element with only one of those has no name yet, and
 * is given one beside it (see `stampFile`) once rather than at every compile.
 */
function idAttributeOf(tag: JsxTag): JsxAttribute | undefined {
  let named: JsxAttribute | undefined;
  for (const attribute of tag.getAttributes()) {
    const candidate = attribute.asKind(SyntaxKind.JsxAttribute);
    if (candidate?.getNameNode().getText() === ID_ATTR && candidate.getInitializer()?.isKind(SyntaxKind.StringLiteral)) {
      named = candidate;
    }
  }
  return named;
}

const idOf = (tag: JsxTag): string | undefined =>
  idAttributeOf(tag)?.getInitializer()?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue();

/**
 * Ids live in text, which can be copied, so two elements can end up claiming
 * one. An ambiguous id resolves to nothing and the write is reported instead.
 */
function findTag(sourceFile: SourceFile, locator: number | string): JsxTag | undefined {
  const all = tags(sourceFile);
  if (typeof locator === "number") {
    const positional = all[locator];
    // Earlier builds could allocate an all-digit stable id. Its source stamp
    // parses like an unnamed element's document position. Recover that id only
    // when the two interpretations cannot select different elements; never
    // guess on an ambiguous address and delete the wrong subtree.
    const named = all.filter((tag) => idOf(tag) === String(locator));
    if (named.length > 1 || (named.length === 1 && positional && positional !== named[0])) return undefined;
    return named[0] ?? positional;
  }

  const matches = all.filter((tag) => idOf(tag) === locator);
  return matches.length === 1 ? matches[0] : undefined;
}

const idsIn = (sourceFile: SourceFile): Set<string> =>
  new Set(tags(sourceFile).flatMap((tag) => idOf(tag) ?? []));

const ID_LENGTH = 6;
const ID_SPACE = 36 ** ID_LENGTH;

/**
 * Ids only need to be unique within their file, so a fresh one is simply
 * drawn until it misses everything already taken.
 */
function idAllocator(taken: Set<string>): () => string {
  return () => {
    while (true) {
      const id = randomInt(ID_SPACE).toString(36).padStart(ID_LENGTH, "0");
      // Source stamps use numeric locators for anonymous JSX positions.
      // Number() also recognizes scientific/hex notation, so reject every
      // spelling parseSource would mistake for such a position.
      if (Number.isInteger(Number(id)) || taken.has(id)) continue;
      taken.add(id);
      return id;
    }
  };
}

/**
 * Names for the copies a loop is spelled out into: the nth copy of `clip` is
 * `clip-n` (from 2, the first keeping the name), or the next number up that
 * nothing in the file has, so the file says which copy came from what; drawn
 * at random only when no such name will do.
 */
function copyNamer(taken: Set<string>, fallback: () => string): (id: string, nth: number) => string {
  return (id, nth) => {
    for (let n = nth; n < nth + 1000; n++) {
      const candidate = `${id}-${n}`;
      // Never a name `parseSource` would read as a position (see `idAllocator`).
      if (taken.has(candidate) || Number.isInteger(Number(candidate))) continue;
      taken.add(candidate);
      return candidate;
    }
    return fallback();
  };
}

// ---------------------------------------------------------------------------
// Values

/**
 * Numbers go to the microsecond, the grain the runtime keeps time at
 * (`CONONICAL_TIME_BASE` in @diffusionstudio/runtime): every frame of every
 * rate it plays comes back from that as the frame it was, so a clip lands in
 * the file where the canvas showed it. `String` leaves off the zeros the
 * rounding leaves behind, so a value that was short reads as it did.
 */
const MICROSECONDS = 1e6;

function exact(value: number): number {
  const scaled = Math.round(value * MICROSECONDS);
  // Past what a double can count in microseconds, a value is as exact as it gets.
  return Number.isSafeInteger(scaled) ? scaled / MICROSECONDS : value;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Whether two prop values say the same: as the file would spell them. */
const samePropValue = (a: PropValue, b: PropValue): boolean => literalText(a) === literalText(b);

/** A prop value as the JavaScript that would have produced it. */
function literalText(value: PropValue): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(exact(value));
  if (typeof value === "boolean" || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.map(literalText).join(", ")}]`;

  const entries = Object.entries(value).map(
    ([key, nested]) => `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${literalText(nested)}`,
  );
  return entries.length ? `{ ${entries.join(", ")} }` : "{}";
}

/**
 * What a quoted JSX attribute cannot carry as itself: the quote that would end
 * it, the `&` that would start an entity, and the control characters that have
 * no spelling there — an attribute string is raw text, not JavaScript, so a
 * backslash escapes nothing.
 */
const UNQUOTABLE = /["&\p{Cc}\u2028\u2029]/u;

/**
 * A prop value as it appears after `=` in a JSX attribute. Strings are written
 * the way they are read — `fill="#ff0000"` — and fall back to an expression,
 * where JavaScript's escapes are available again, when they cannot be.
 */
const initializerText = (value: PropValue): string =>
  typeof value === "string" && !UNQUOTABLE.test(value)
    ? `"${value}"`
    : `{${literalText(value)}}`;

/**
 * Writes a prop onto a tag as one would write it: `muted`, not `muted={true}`,
 * and no attribute at all rather than `muted={false}`, since absence is what a
 * boolean prop's false reads as.
 */
function setProp(tag: JsxTag, name: string, value: PropValue): void {
  const attribute = attributeOf(tag, name);

  if (value === true) {
    if (attribute) attribute.removeInitializer();
    else tag.addAttribute({ name });
    return;
  }

  if (value === false) {
    attribute?.remove();
    return;
  }

  if (attribute) attribute.setInitializer(initializerText(value));
  else tag.addAttribute({ name, initializer: initializerText(value) });
}

/**
 * Text content as JSX spells it: bare when JSX would read it back verbatim,
 * otherwise as a string expression (JSX collapses whitespace around line
 * breaks and reads `{`, `}`, `<`, `>`, `&` as syntax).
 */
function jsxText(text: string): string {
  return /^[^\s{}<>&][^\n{}<>&]*[^\s{}<>&]$|^[^\s{}<>&]$/.test(text) ? text : `{${JSON.stringify(text)}}`;
}

/**
 * Replaces what an element says between its tags; a self-closing one is opened
 * up around the new text. Only the text is replaced: the elements it holds
 * besides (its paint, a stroke, a range) stay, and so does everything outside
 * the body, so an element that says something else is otherwise the element
 * it was.
 */
function setText(sourceFile: SourceFile, tag: JsxTag, text: string): void {
  const element = elementOf(tag);
  const content = text ? jsxText(text) : "";

  if (element.isKind(SyntaxKind.JsxSelfClosingElement)) {
    const opening = element.getText().replace(/\s*\/>$/, ">");
    sourceFile.replaceText([element.getStart(), element.getEnd()], `${opening}${content}</${tagName(tag)}>`);
    return;
  }

  const ranges = element.getJsxChildren().filter(isSaid).map(saidRange);
  // Nothing said yet: it is said first, the way an insert spells it.
  if (!ranges.length) {
    if (content) sourceFile.insertText(element.getOpeningElement().getEnd(), content);
    return;
  }

  // The first part says all of it and the rest say nothing. Later parts go
  // first, so the positions of the earlier ones still hold.
  for (const range of ranges.slice(1).reverse()) sourceFile.replaceText(range, "");
  sourceFile.replaceText(ranges[0]!, content);
}

/**
 * Whether a child of an element is part of what it says: text JSX keeps, or
 * an expression with no element in it. A comment (an expression with nothing
 * in it) says nothing.
 */
function isSaid(child: Node): boolean {
  if (child.isKind(SyntaxKind.JsxText)) return !child.containsOnlyTriviaWhiteSpaces();
  const expression = child.asKind(SyntaxKind.JsxExpression)?.getExpression();
  if (!expression) return false;
  return !JSX_KINDS.some((kind) => expression.isKind(kind) || expression.getFirstDescendantByKind(kind));
}

const JSX_KINDS = [SyntaxKind.JsxElement, SyntaxKind.JsxSelfClosingElement, SyntaxKind.JsxFragment] as const;

/**
 * Where a part of what an element says is spelled. For text, that is without
 * the whitespace JSX drops around line breaks: the layout of the body is the
 * file's, not the text's.
 */
function saidRange(child: Node): [number, number] {
  if (!child.isKind(SyntaxKind.JsxText)) return [child.getStart(), child.getEnd()];
  const raw = child.getFullText();
  const leading = /^[ \t]*\n\s*/.exec(raw)?.[0].length ?? 0;
  const trailing = /\s*\n[ \t]*$/.exec(raw)?.[0].length ?? 0;
  return [child.getPos() + leading, child.getEnd() - trailing];
}

// ---------------------------------------------------------------------------
// Layout

/**
 * ts-morph measures indentation in units of its `indentationText` setting and
 * does not learn a file's from the file, so before it is asked about one the
 * setting is matched to what the file's first indented line uses (two spaces
 * when there is none to learn from).
 */
function matchIndentation(sourceFile: SourceFile): void {
  const lead = /^([ \t]+)\S/m.exec(sourceFile.getFullText())?.[1] ?? "";
  const indentationText = lead.startsWith("\t")
    ? IndentationText.Tab
    : lead.length >= 8
      ? IndentationText.EightSpaces
      : lead.length >= 4
        ? IndentationText.FourSpaces
        : IndentationText.TwoSpaces;
  sourceFile.getProject().manipulationSettings.set({ indentationText });
}

/** The whole element a tag opens — the tag itself when it is self-closing. */
const elementOf = (tag: JsxTag): JsxElement | JsxSelfClosingElement =>
  tag.isKind(SyntaxKind.JsxOpeningElement) ? tag.getParentIfKindOrThrow(SyntaxKind.JsxElement) : tag;

// ---------------------------------------------------------------------------
// Loops

type JsxBody = JsxElement | JsxSelfClosingElement | JsxFragment;
type LoopCallback = ArrowFunction | FunctionExpression;

/**
 * What renders an element once per item: a `<For>`/`<Index>` around it, or
 * a `.map` with it in its callback. Its `node` is the element or the call.
 */
type Loop = { kind: "for"; node: JsxElement } | { kind: "map"; node: CallExpression };

const isLoopElement = (node: Node): node is JsxElement =>
  node.isKind(SyntaxKind.JsxElement) && isLoopTag(tagName(node.getOpeningElement()));

/**
 * Past the parentheses around `node`, inward (`outward`: to what holds them).
 * Babel, which `./source` reads the same code with, keeps none of them in
 * its tree, so where they are must not change what the writer finds.
 */
function unparenthesized(node: Node, outward = false): Node | undefined {
  let at: Node | undefined = node;
  while (at?.isKind(SyntaxKind.ParenthesizedExpression)) at = outward ? at.getParent() : at.getExpression();
  return at;
}

/** `xs.map(...)` or `(xs.map)(...)`, not `xs?.map(...)` or `xs["map"](...)`: the calls `./source` recognizes too. */
function isMapCall(node: Node): node is CallExpression {
  const call = node.asKind(SyntaxKind.CallExpression);
  const callee = call && unparenthesized(call.getExpression())?.asKind(SyntaxKind.PropertyAccessExpression);
  return !!call && !!callee && !call.hasQuestionDotToken() && !callee.hasQuestionDotToken() && callee.getName() === "map";
}

/** What a `.map` is written in, parentheses aside: in a placed one, the `{…}` its copies take the place of. */
const holderOf = (call: CallExpression): Node | undefined => unparenthesized(call.getParentOrThrow(), true);

/** The callback of a `.map`, when it is written out in the call. */
function mapCallback(call: CallExpression): LoopCallback | undefined {
  let first: Node | undefined = call.getArguments()[0];
  while (first?.isKind(SyntaxKind.ParenthesizedExpression)) first = first.getExpression();
  return first?.asKind(SyntaxKind.ArrowFunction) ?? first?.asKind(SyntaxKind.FunctionExpression);
}

/**
 * The nearest loop an element is an item of, if any: a `<For>`/`<Index>` it
 * sits in, or a `.map` it is written in the callback of.
 */
function loopOf(element: Node): Loop | undefined {
  let child = element;
  for (const ancestor of element.getAncestors()) {
    if (isLoopElement(ancestor)) return { kind: "for", node: ancestor };
    if (isMapCall(ancestor) && mapCallback(ancestor) && child === ancestor.getArguments()[0]) return { kind: "map", node: ancestor };
    child = ancestor;
  }
  return undefined;
}

/**
 * Whether an element sits in the body of a `<For>`/`<Index>`. It is rendered
 * once per item there, so a write to it — a prop, a child, a move, a cut —
 * would reach every iteration at once; the writer refuses those, and unrolls
 * the loop instead when asked to (see `SourceUnroll`). Not so for a `.map`:
 * an element the canvas shows once (a list of one) is the one element the
 * file has, and has always been written to like any other — the canvas
 * refuses an edit to an element shown more than once before it gets here.
 */
const inLoop = (tag: JsxTag): boolean => elementOf(tag).getAncestors().some(isLoopElement);

const isBlankText = (node: Node): boolean =>
  node.isKind(SyntaxKind.JsxText) && node.containsOnlyTriviaWhiteSpaces();

/** The callback a loop renders its items with, when it is written out there. */
function callbackOf(loop: Loop): LoopCallback | undefined {
  if (loop.kind === "map") return mapCallback(loop.node);
  const children = loop.node.getJsxChildren().filter((child) => !isBlankText(child));
  if (children.length !== 1) return undefined;
  const expression = children[0]!.asKind(SyntaxKind.JsxExpression)?.getExpression();
  return expression?.asKind(SyntaxKind.ArrowFunction) ?? expression?.asKind(SyntaxKind.FunctionExpression);
}

/** What a callback returns, parentheses aside, or `statements` when its body does more than return. */
function returnedBy(callback: LoopCallback): Node | "statements" {
  let returned: Node | undefined = callback.getBody();
  if (returned.isKind(SyntaxKind.Block)) {
    const statements = returned.getStatements();
    returned = statements.length === 1 ? statements[0]!.asKind(SyntaxKind.ReturnStatement)?.getExpression() : undefined;
    if (!returned) return "statements";
  }
  while (returned.isKind(SyntaxKind.ParenthesizedExpression)) returned = returned.getExpression();
  return returned;
}

/** A self-closing `<For />` too: as `./source` counts lists. */
const isLoopTagged = (node: Node): boolean => {
  const tag = node.asKind(SyntaxKind.JsxElement)?.getOpeningElement() ?? node.asKind(SyntaxKind.JsxSelfClosingElement);
  return tag !== undefined && isLoopTag(tagName(tag));
};

/** Whether JSX is in `node`, and a list, as `BodyShape` asks. */
function holds(node: Node): { jsx: boolean; loop: boolean } {
  const isJsx = (candidate: Node): boolean => JSX_KINDS.some((kind) => candidate.isKind(kind));
  const isList = (candidate: Node): boolean => isMapCall(candidate) || isLoopTagged(candidate);
  return {
    jsx: isJsx(node) || node.getFirstDescendant(isJsx) !== undefined,
    loop: isList(node) || node.getFirstDescendant(isList) !== undefined,
  };
}

/** The tag an element is written with, when it is a plain name: what `./source` reads it as. */
const plainTag = (tag: JsxTag): string => {
  const name = tag.getTagNameNode();
  return name.isKind(SyntaxKind.Identifier) ? name.getText() : "";
};

function childShapes(children: Node[]): BodyShape[] {
  return children.flatMap((child): BodyShape[] => {
    if (child.isKind(SyntaxKind.JsxText)) return isBlankText(child) ? [] : [{ kind: "text" }];
    if (child.isKind(SyntaxKind.JsxExpression)) {
      const expression = child.getExpression();
      return expression ? [{ kind: "expression", ...holds(expression) }] : [];
    }
    return [bodyShape(child)];
  });
}

/** `node` as `./spell-shape` reads it. */
function bodyShape(node: Node): BodyShape {
  const element = node.asKind(SyntaxKind.JsxElement);
  if (element) return { kind: "element", tag: plainTag(element.getOpeningElement()), children: childShapes(element.getJsxChildren()) };
  const closed = node.asKind(SyntaxKind.JsxSelfClosingElement);
  if (closed) return { kind: "element", tag: plainTag(closed), children: [] };
  const fragment = node.asKind(SyntaxKind.JsxFragment);
  if (fragment) return { kind: "fragment", children: childShapes(fragment.getJsxChildren()) };
  return { kind: "expression", ...holds(node) };
}

/**
 * A loop as `./spell-shape` reads it; `./source` reads a `.map` the same way
 * with Babel. A `<For>` in a `.map` the canvas saw render `once` is not in a
 * list that renders it more than once; one in another `<For>` always is.
 */
function loopShape(loop: Loop, once = false): LoopShape {
  const holder = loop.kind === "map" ? holderOf(loop.node) : undefined;
  const placed = loop.kind === "for" || (
    holder?.isKind(SyntaxKind.JsxExpression) === true
    && (holder.getParent()?.isKind(SyntaxKind.JsxElement) === true || holder.getParent()?.isKind(SyntaxKind.JsxFragment) === true)
  );
  const callback = callbackOf(loop);
  const returned = callback && returnedBy(callback);
  return {
    kind: loop.kind,
    placed,
    nested: loop.kind === "for" && once ? loop.node.getAncestors().some(isLoopElement) : loopOf(loop.node) !== undefined,
    returns: returned === undefined || returned === "statements" ? returned : bodyShape(returned),
  };
}

/**
 * What a loop renders per item: the JSX its callback returns, when the
 * callback is written out and returns nothing but JSX — what `spellDecline`
 * lets through. Anything else — a reference to a function declared
 * elsewhere, a body with statements of its own — computes its element in a
 * way the source cannot be asked to spell out.
 */
function loopBody(loop: Loop): { callback: LoopCallback; body: JsxBody } | undefined {
  const callback = callbackOf(loop);
  const returned = callback && returnedBy(callback);
  if (!callback || returned === undefined || returned === "statements") return undefined;
  const body =
    returned.asKind(SyntaxKind.JsxElement) ??
    returned.asKind(SyntaxKind.JsxSelfClosingElement) ??
    returned.asKind(SyntaxKind.JsxFragment);
  return body === undefined ? undefined : { callback, body };
}

/**
 * The names a loop's callback binds — the item, the index, whatever it
 * destructured (over-approximated: every identifier in the parameter list).
 * These are what an unrolled copy no longer has a value for.
 */
function boundNames(callback: LoopCallback): Set<string> {
  const names = new Set<string>();
  for (const parameter of callback.getParameters()) {
    const name = parameter.getNameNode();
    if (name.isKind(SyntaxKind.Identifier)) names.add(name.getText());
    for (const identifier of name.getDescendantsOfKind(SyntaxKind.Identifier)) names.add(identifier.getText());
  }
  return names;
}

/**
 * Whether the canvas said an iteration's element came out with no value for
 * the prop `name`, rather than one it could not send (see `SourceIteration`).
 */
const cameOutWithout = (record: SourceIteration[string], name: string): boolean =>
  !(name in record.props) && record.unsent !== undefined && !record.unsent.includes(name);

/** Whether an attribute's value mentions any of `names`. */
function mentions(attribute: JsxAttribute, names: Set<string>): boolean {
  const initializer = attribute.getInitializer();
  if (!initializer) return false;
  if (initializer.isKind(SyntaxKind.Identifier) && names.has(initializer.getText())) return true;
  return initializer.getDescendantsOfKind(SyntaxKind.Identifier).some((identifier) => names.has(identifier.getText()));
}

const isTextTag = (tag: JsxTag): boolean => {
  const name = tagName(tag);
  return name === "text" || name === "Text";
};

/**
 * Puts `child` (element text) under `parent`, in front of `before` (a direct
 * child of it) or last. ts-morph has no operation for either without
 * re-printing the parent's body, so these are text edits at positions it
 * supplies; the child takes the indentation of its new neighbours and
 * everything else in the file keeps its bytes.
 */
function insertChild(sourceFile: SourceFile, parent: JsxTag, child: string, before?: JsxTag): void {
  matchIndentation(sourceFile);
  const element = elementOf(parent);
  const indent = element.getIndentationText();
  const childIndent = element.getChildIndentationText();

  // A self-closing parent is opened up around the child.
  if (element.isKind(SyntaxKind.JsxSelfClosingElement)) {
    const opening = element.getText().replace(/\s*\/>$/, ">");
    sourceFile.replaceText(
      [element.getStart(), element.getEnd()],
      `${opening}\n${childIndent}${child}\n${indent}</${tagName(parent)}>`,
    );
    return;
  }

  if (before) {
    const anchor = elementOf(before);
    if (anchor.isFirstNodeOnLine()) sourceFile.insertText(anchor.getStartLinePos(), `${anchor.getIndentationText()}${child}\n`);
    else sourceFile.insertText(anchor.getStart(), `${child} `);
    return;
  }

  const closing = element.getClosingElement();
  if (closing.isFirstNodeOnLine()) sourceFile.insertText(closing.getStartLinePos(), `${childIndent}${child}\n`);
  else sourceFile.insertText(closing.getStart(), `\n${childIndent}${child}\n${indent}`);
}

/**
 * Takes an element out of the tree, and the line it stood on when it had one
 * to itself, so what is left reads as if it had never been there.
 */
function cutElement(sourceFile: SourceFile, element: JsxElement | JsxSelfClosingElement): void {
  let start = element.getStart();
  let end = element.getEnd();

  if (element.isFirstNodeOnLine()) {
    const rest = sourceFile.getFullText().slice(end);
    const breakAt = rest.indexOf("\n");
    const trailing = breakAt === -1 ? rest : rest.slice(0, breakAt + 1);

    if (!trailing.trim()) {
      start = element.getStartLinePos();
      end += trailing.length;
    }
  }

  sourceFile.removeText(start, end);
}

/**
 * An element's text at a new indentation level. Every line after the first
 * moves by the same amount, so the block keeps the shape its author gave it;
 * a line indented less than the element itself is left where it is.
 */
function reindent(text: string, from: string, to: string): string {
  if (from === to) return text;

  return text
    .split("\n")
    .map((line, index) => (index === 0 || !line.startsWith(from) ? line : `${to}${line.slice(from.length)}`))
    .join("\n");
}

/** Whether an expression is a value rather than a way of computing one. */
function isLiteral(node: Node): boolean {
  if (
    node.isKind(SyntaxKind.StringLiteral) ||
    node.isKind(SyntaxKind.NumericLiteral) ||
    node.isKind(SyntaxKind.TrueKeyword) ||
    node.isKind(SyntaxKind.FalseKeyword) ||
    node.isKind(SyntaxKind.NullKeyword)
  ) {
    return true;
  }

  if (node.isKind(SyntaxKind.PrefixUnaryExpression)) {
    const operator = node.getOperatorToken();
    const signed = operator === SyntaxKind.MinusToken || operator === SyntaxKind.PlusToken;
    return signed && isLiteral(node.getOperand());
  }

  if (node.isKind(SyntaxKind.ArrayLiteralExpression)) {
    return node.getElements().every(isLiteral);
  }

  if (node.isKind(SyntaxKind.ObjectLiteralExpression)) {
    return node.getProperties().every((property) => {
      const assignment = property.asKind(SyntaxKind.PropertyAssignment);
      if (!assignment || assignment.getNameNode().isKind(SyntaxKind.ComputedPropertyName)) return false;

      const initializer = assignment.getInitializer();
      return initializer !== undefined && isLiteral(initializer);
    });
  }

  return false;
}

/**
 * What a run of JSX says, element by element, whatever its layout: each
 * element's tag, its attributes in any order but for its ids and those named
 * in `ignoring`, and what it holds. Two runs that say the same render the same.
 */
function said(nodes: Node[], ignoring: ReadonlySet<string>): string {
  const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
  const one = (node: Node): string => {
    const opening = node.asKind(SyntaxKind.JsxElement)?.getOpeningElement() ?? node.asKind(SyntaxKind.JsxSelfClosingElement);
    if (!opening) return isBlankText(node) ? "" : JSON.stringify(flat(node.getText()));
    const attributes = opening.getAttributes().flatMap((attribute) => {
      const named = attribute.asKind(SyntaxKind.JsxAttribute);
      if (!named) return [flat(attribute.getText())];
      const name = named.getNameNode().getText();
      return name === ID_ATTR || ignoring.has(name) ? [] : [`${name}=${flat(named.getInitializer()?.getText() ?? "")}`];
    });
    const children = node.asKind(SyntaxKind.JsxElement)?.getJsxChildren().map(one).filter(Boolean) ?? [];
    return `<${tagName(opening)} ${attributes.sort().join(" ")}>${children.join("")}</>`;
  };
  return nodes.map(one).join("");
}

// ---------------------------------------------------------------------------
// Files

/** Every project source file, project-relative and `/`-separated. */
export async function sourceFiles(dir: string, prefix = ""): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(prefix ? join(dir, ...prefix.split("/")) : dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await sourceFiles(dir, path)));
    else if (SOURCE_FILE.test(entry.name)) files.push(path);
  }
  return files;
}

/** A file as it was read, alongside the tree edits are made against. */
interface OpenFile {
  sourceFile: SourceFile;
  text: string;
}

/** What a `.map`'s unroll left for putting the list back, before the write knows what it leaves the file as. */
type Spelled = Omit<Spelling, "digest">;

/** What one file's edits came to. */
interface FileWrite {
  skipped: string[];
  ids: Record<string, string>;
  unrolled: string[];
  declined: Record<string, UnrollDecline>;
  rerolled: string[];
  /** What the `.map`s it spelled out were, by the unroll's source. */
  spelled: Map<string, Spelled>;
}

/** How an edit is named in `WriteResult.skipped`: its source, or the variable's `file:name`. */
export const editLabel = (edit: SourceEdit): string =>
  edit.kind === "variable" ? formatSource(edit.file, edit.name) : edit.source;

/** The sources an element edit leans on: the element it is addressed to, and where an insert or a move puts one. */
const addresses = (edit: Exclude<SourceEdit, SourceVariable>): string[] =>
  edit.kind === "insert" || edit.kind === "move"
    ? [edit.source, edit.parent, ...(edit.before === undefined ? [] : [edit.before])]
    : edit.kind === "reroll" ? [edit.source, ...edit.copies] : [edit.source];

/** The sources an unroll's iterations name: the body's elements, and the copies the canvas has named for itself. */
const loopSources = (edit: SourceUnroll): string[] =>
  edit.iterations.flatMap((iteration) =>
    Object.entries(iteration).flatMap(([source, { pending }]) => (pending ? [source, pending] : [source])));

/**
 * The element a source names, resolved through the names this write has
 * already handed out: an insert answers with a real source, and anything
 * addressed by the pending one from then on means the new element.
 */
function locate(
  source: string,
  ids: Record<string, string>,
): { file: string; locator: number | string } | undefined {
  return parseSource(ids[source] ?? source);
}

/**
 * One write against a project's sources. ts-morph parses into a file system of
 * its own: bytes come off disk and go back to it here, and every file a write
 * touches is read once, edited in place, and saved at the end.
 *
 * One instance is one operation — construct it, run it, discard it. That is
 * what keeps a later write from editing a tree parsed before the project
 * changed underneath it.
 */
class SourceWriter {
  // Nothing here asks a question about types, so the standard library is never
  // loaded: parsing it costs more than everything else this class does.
  private readonly project = new Project({
    useInMemoryFileSystem: true,
    skipLoadingLibFiles: true,
  });
  private readonly files = new Map<string, OpenFile>();
  private readonly context: SourceContext;

  public constructor(context: SourceContext) {
    this.context = context;
  }

  /** Reads a file into the project, or does nothing if it cannot be read. */
  private async load(path: string): Promise<void> {
    if (this.files.has(path)) return;

    let text: string;
    try {
      text = await readFile(absolute(this.context.dir, path), "utf8");
    } catch {
      return;
    }

    // Created under the name it has in the project, so the extension still
    // decides the dialect: in `.ts`, `<T>value` is a type assertion rather
    // than an element.
    const sourceFile = this.project.createSourceFile(`/${path}`, text, { overwrite: true });
    this.files.set(path, { sourceFile, text });
  }

  /**
   * Drops every file the parser had to guess at, since re-printing one would
   * hand back source no one wrote — a file mid-edit is not a file to write to.
   *
   * Checked in one pass because ts-morph builds a program to answer for a
   * file, and that program is rebuilt every time another file arrives or one
   * is edited: asking per file would cost a program per file.
   */
  private dropUnparsed(paths: Iterable<string> = this.files.keys()): void {
    const program = this.project.getProgram();
    for (const path of [...paths]) {
      const open = this.files.get(path);
      if (!open) continue;
      if (program.getSyntacticDiagnostics(open.sourceFile).length) this.discard(path);
    }
  }

  /** Drops a file from the write set, leaving what is on disk untouched. */
  private discard(path: string): void {
    const open = this.files.get(path);
    if (!open) return;
    this.files.delete(path);
    this.project.removeSourceFile(open.sourceFile);
  }

  /** Writes back the files an edit actually changed, and only those. */
  private async save(): Promise<void> {
    for (const [path, open] of this.files) {
      const text = open.sourceFile.getFullText();
      if (text === open.text) continue;
      open.text = text;

      // Claimed before the write lands: a watcher must never see this change
      // arrive without knowing whose it was, and what says whose it is are the
      // bytes themselves — so they go with the claim. Written whole, because
      // the same watcher reads the file straight back.
      this.context.onWrite?.(path, text);
      await writeFileAtomic(absolute(this.context.dir, path), text);
    }
  }

  /**
   * Names every composition element in the project, so identity does not have
   * to be earned one write at a time: without an id, an element is only a
   * position, and any edit that adds an element above it moves it. Idempotent —
   * a project where nothing is missing an id is not written to, which is what
   * makes this safe to run before every compile.
   */
  public async stampProject(paths: string[]): Promise<void> {
    for (const path of paths) await this.load(path);
    this.dropUnparsed();

    for (const path of [...this.files.keys()]) this.stampFile(path);

    // Nothing ts-morph will not vouch for reaches the disk.
    this.dropUnparsed();
    await this.save();
  }

  private stampFile(path: string): void {
    const sourceFile = this.files.get(path)!.sourceFile;
    const nextId = idAllocator(idsIn(sourceFile));

    // Every id in one manipulation: each tag says where its own name goes —
    // after the attributes it already has — and the file is reparsed once
    // rather than once per element.
    const changes = tags(sourceFile).flatMap((tag) => {
      if (!isCompositionTag(tagName(tag)) || idOf(tag)) return [];

      const at = (tag.getAttributes().at(-1) ?? tag.getTagNameNode()).getEnd();
      return [{ span: { start: at, length: 0 }, newText: ` ${ID_ATTR}="${nextId()}"` }];
    });

    if (!changes.length) return;

    try {
      sourceFile.applyTextChanges(changes);
    } catch {
      this.discard(path);
    }
  }

  /**
   * Writes prop values back into the JSX that produced them, over whatever
   * was there — a literal or an expression. An element that is written to and
   * has no id gets one, so that the next edit to renumber the file cannot
   * strand it.
   */
  public async applyEdits(edits: SourceEdit[]): Promise<WriteResult> {
    const skipped: string[] = [];
    const ids: Record<string, string> = {};
    const unrolled: string[] = [];
    const declined: Record<string, UnrollDecline> = {};
    const rerolled: { file: string; source: string }[] = [];
    const spelled = new Map<string, Map<string, Spelled>>();

    // Grouped by file: one parse and one write per file, however many elements
    // of it an edit touched. An insert lives in its parent's file, and a
    // pending source in the file of the insert (or the unroll) that made it;
    // edits arrive in the order they were made, so a parent is filed before
    // its children.
    const fileOf = new Map<string, string>();
    const byFile = new Map<string, SourceEdit[]>();
    for (const edit of edits) {
      let file: string | undefined;
      if (edit.kind === "variable") {
        // A variable names its file itself; nothing about it is pending.
        file = edit.file;
      } else {
        const address = edit.kind === "insert" ? edit.parent : edit.source;
        file = parseSource(address)?.file ?? fileOf.get(address);
      }
      if (!file) {
        skipped.push(editLabel(edit));
        continue;
      }
      if (edit.kind === "insert") fileOf.set(edit.source, file);
      if (edit.kind === "unroll") {
        for (const iteration of edit.iterations) {
          for (const { pending } of Object.values(iteration)) {
            if (pending) fileOf.set(pending, file);
          }
        }
      }
      byFile.set(file, [...(byFile.get(file) ?? []), edit]);
    }

    for (const file of byFile.keys()) await this.load(file);
    this.dropUnparsed(byFile.keys());

    for (const [file, entries] of byFile) {
      const sourceFile = this.files.get(file)?.sourceFile;
      const written = sourceFile ? this.editFile(file, sourceFile, entries) : undefined;

      // All or nothing per file: a file whose tree an edit left in a state
      // ts-morph will not vouch for is dropped rather than half written.
      if (!written) {
        this.discard(file);
        skipped.push(...entries.map(editLabel));
        continue;
      }

      skipped.push(...written.skipped);
      Object.assign(ids, written.ids);
      unrolled.push(...written.unrolled);
      Object.assign(declined, written.declined);
      rerolled.push(...written.rerolled.map((source) => ({ file, source })));
      if (written.spelled.size) spelled.set(file, written.spelled);
    }

    const result: WriteResult = {
      skipped,
      ...(Object.keys(ids).length ? { ids } : {}),
      ...(unrolled.length ? { unrolled } : {}),
      ...(Object.keys(declined).length ? { declined } : {}),
      ...(rerolled.length ? { rerolled: rerolled.map(({ source }) => source) } : {}),
    };
    if (this.context.strict && skipped.length) return { skipped, error: `Could not save all changes: ${skipped.join(', ')}` };
    const plan = [...this.files].flatMap(([path, open]) => {
      const after = open.sourceFile.getFullText();
      return after === open.text ? [] : [{ path, before: open.text, after }];
    });
    if (this.context.commit) await this.context.commit(plan, result);
    else await this.save();
    // Noted once the plan is out of this write's hands: one that never lands
    // leaves a text behind that no file holds, which vouches for nothing.
    for (const { path, before, after } of plan) this.context.lineage?.note(absolute(this.context.dir, path), before, after);
    for (const { file, source } of rerolled) this.context.spellings?.forget(absolute(this.context.dir, file), source);
    for (const [file, spellings] of spelled) {
      const after = this.files.get(file)?.sourceFile.getFullText();
      if (after === undefined) continue;
      for (const [source, spelling] of spellings) {
        this.context.spellings?.note(absolute(this.context.dir, file), source, { ...spelling, digest: fileDigest(after) });
      }
    }
    return result;
  }

  /**
   * One file's worth of edits, applied to the tree: the ids it handed out and
   * the sources it would not write, or undefined if the file is to be left
   * alone entirely.
   */
  private editFile(file: string, sourceFile: SourceFile, entries: SourceEdit[]): FileWrite | undefined {
    const taken = idsIn(sourceFile);
    const nextId = idAllocator(taken);
    const nameCopy = copyNamer(taken, nextId);
    const skipped: string[] = [];
    const ids: Record<string, string> = {};
    const unrolled: string[] = [];
    const declined: Record<string, UnrollDecline> = {};
    const rerolled: string[] = [];
    const spelled = new Map<string, Spelled>();
    // The ids of everything the removes so far took out of the tree.
    const cut = new Set<string>();
    // What the loops declined so far rendered, by the sources the canvas knows
    // it by. An edit to one of them would be an edit to the loop, which the
    // file still has (see `inLoop`): it goes with the loop instead of failing
    // the write, and so does anything that would have been made under one.
    const declinedSources = new Set<string>();

    try {
      for (const edit of entries) {
        if (edit.kind === "variable") {
          if (!this.setVariable(sourceFile, edit)) skipped.push(`${editLabel(edit)} (variable)`);
          continue;
        }

        if (addresses(edit).some((source) => declinedSources.has(source))) {
          if (edit.kind === "insert") declinedSources.add(edit.source);
          continue;
        }

        if (edit.kind === "insert") {
          if (!this.insertElement(file, sourceFile, edit, ids, nextId)) skipped.push(edit.source);
          continue;
        }

        if (edit.kind === "move") {
          if (!this.moveElement(file, sourceFile, edit, ids, nextId)) skipped.push(edit.source);
          continue;
        }

        if (edit.kind === "remove") {
          if (!this.removeElement(file, sourceFile, edit, ids, cut)) skipped.push(edit.source);
          continue;
        }

        if (edit.kind === "unroll") {
          const outcome = this.unrollLoop(file, sourceFile, edit, ids, nameCopy);
          if (typeof outcome === "object") {
            unrolled.push(edit.source);
            if (outcome.spelled) spelled.set(edit.source, outcome.spelled);
          } else {
            declined[edit.source] = outcome;
            for (const source of loopSources(edit)) declinedSources.add(source);
          }
          continue;
        }

        if (edit.kind === "reroll") {
          if (this.rerollList(file, sourceFile, edit, ids)) rerolled.push(edit.source);
          continue;
        }

        const locator = locate(edit.source, ids)?.locator;
        if (locator === undefined) {
          skipped.push(edit.source);
          continue;
        }

        let wrote = false;

        for (const [name, value] of Object.entries(edit.props)) {
          // Re-resolved per prop: editing one attribute forgets its siblings.
          const tag = findTag(sourceFile, locator);
          if (!tag) {
            skipped.push(edit.source);
            break;
          }

          // One element of a loop cannot take a value the others do not:
          // the loop has to be unrolled first (and would have been, in this
          // same write, had the canvas been able to spell it out).
          if (inLoop(tag)) {
            skipped.push(`${edit.source} (loop)`);
            break;
          }

          // Whatever the source held for it: the user wins. An expression
          // there (`x={MARGIN}`) is replaced by the value like a literal is —
          // the canvas already shows the edit, and an export and the next open
          // render the file, so a prop left as it was would move back.
          setProp(tag, name, value);
          wrote = true;
        }

        // What the element says, after its props: same rules as a prop, and
        // only a `<text>` has anything to say.
        if (edit.text !== undefined) {
          const tag = findTag(sourceFile, locator);
          if (!tag) skipped.push(edit.source);
          else if (inLoop(tag)) skipped.push(`${edit.source} (loop)`);
          else if (!isTextTag(tag)) skipped.push(`${edit.source} (text)`);
          else {
            setText(sourceFile, tag, edit.text);
            wrote = true;
          }
        }

        // Named only once something was written: failing to write to an
        // element is no reason to touch the file.
        const tag = wrote ? findTag(sourceFile, locator) : undefined;
        if (!tag || idOf(tag)) continue;

        const id = nextId();
        tag.addAttribute({ name: ID_ATTR, initializer: `"${id}"` });
        ids[edit.source] = formatSource(file, id);
      }
    } catch {
      return undefined;
    }

    // The tree an edit leaves behind answers for itself before it is printed.
    this.dropUnparsed([file]);
    return this.files.has(file) ? { skipped, ids, unrolled, declined, rerolled, spelled } : undefined;
  }

  /**
   * Overwrites the initializer of an `@inspect`-annotated top-level const.
   * False when no top-level const of that name carries the annotation, or when
   * its initializer is not a literal anymore: the annotation promises the
   * inspector a value, and an expression there is no longer one.
   */
  private setVariable(sourceFile: SourceFile, edit: SourceVariable): boolean {
    for (const statement of sourceFile.getVariableStatements()) {
      const declaration = statement.getDeclarations().find((candidate) => candidate.getName() === edit.name);
      if (!declaration) continue;
      // The same leniency the compile step reads with: any leading comment
      // carrying the tag at the start of a line (past the comment markers).
      const annotated = statement.getLeadingCommentRanges().some((range) =>
        new RegExp(`(?:^|\\n)[\\s/*]*@${INSPECT_TAG}\\b`).test(range.getText()),
      );
      if (!annotated) continue;

      const initializer = declaration.getInitializer();
      if (!initializer || !isLiteral(initializer)) return false;
      declaration.setInitializer(literalText(edit.value));
      return true;
    }
    return false;
  }

  /**
   * Adds one element to the tree, named on the spot: the canvas is already
   * showing it and will address it by that name with its next edit, so it
   * cannot wait for a write to earn one. False when the parent (or the anchor)
   * is not an element this file can be asked to hold a child under.
   */
  private insertElement(
    file: string,
    sourceFile: SourceFile,
    edit: SourceInsert,
    ids: Record<string, string>,
    nextId: () => string,
  ): boolean {
    if (!isCompositionTag(edit.tag)) return false;

    const parentLocator = locate(edit.parent, ids)?.locator;
    const parent = parentLocator === undefined ? undefined : findTag(sourceFile, parentLocator);
    // A child of a looped element would be a child of every iteration's.
    if (!parent || inLoop(parent)) return false;

    let before: JsxTag | undefined;
    if (edit.before !== undefined) {
      const anchorLocator = locate(edit.before, ids)?.locator;
      before = anchorLocator === undefined ? undefined : findTag(sourceFile, anchorLocator);
      // "In front of" only means something for a child of the same parent.
      if (!before || elementOf(before).getParent() !== elementOf(parent)) return false;
    }

    // Placed bare and named, then given its props the way any element is:
    // one attribute at a time, re-found by name after each (editing one
    // attribute forgets its siblings).
    const id = nextId();
    const opening = `<${edit.tag} ${ID_ATTR}="${id}"`;
    const child = edit.text === undefined ? `${opening} />` : `${opening}>${jsxText(edit.text)}</${edit.tag}>`;
    insertChild(sourceFile, parent, child, before);
    for (const [name, value] of Object.entries(edit.props)) {
      setProp(findTag(sourceFile, id)!, name, value);
    }
    ids[edit.source] = formatSource(file, id);
    return true;
  }

  /**
   * Moves one element to another parent: its text is cut from where it stands
   * and put back under the new one. False when either end is not an element of
   * this file, or when the move is one no tree can hold (an element into
   * itself or into its own subtree).
   *
   * Everything is addressed by id first, since cutting the text renumbers the
   * positions the sources of an unnamed element would otherwise rely on.
   */
  private moveElement(
    file: string,
    sourceFile: SourceFile,
    edit: SourceMove,
    ids: Record<string, string>,
    nextId: () => string,
  ): boolean {
    const named = (source: string): string | undefined => {
      const address = locate(source, ids);
      // Ids are allocated per file, so one from elsewhere could name an
      // element here that has nothing to do with it.
      const locator = address?.file === file ? address.locator : undefined;
      const tag = locator === undefined ? undefined : findTag(sourceFile, locator);
      // Nothing in a loop moves, or is moved into: it is every iteration's.
      if (!tag || inLoop(tag)) return undefined;
      const id = idOf(tag);
      if (id) return id;

      const minted = nextId();
      tag.addAttribute({ name: ID_ATTR, initializer: `"${minted}"` });
      // The write answers with it: the canvas addresses this element by
      // position until it hears otherwise, and the move invalidates that.
      ids[source] = formatSource(file, minted);
      return minted;
    };

    // Named before anything is cut, and each stamp re-parses, so the tags are
    // re-found from the ids afterwards rather than held across the edits.
    const id = named(edit.source);
    const parentId = named(edit.parent);
    if (!id || !parentId || id === parentId) return false;
    const beforeId = edit.before === undefined ? undefined : named(edit.before);
    if (edit.before !== undefined && !beforeId) return false;

    const element = elementOf(findTag(sourceFile, id)!);
    const parentElement = elementOf(findTag(sourceFile, parentId)!);
    if (parentElement.getAncestors().includes(element)) return false;

    if (beforeId !== undefined) {
      const anchor = elementOf(findTag(sourceFile, beforeId)!);
      if (anchor.getParent() !== parentElement) return false;
    }

    // Before any indentation is measured: ts-morph counts it in units of a
    // setting it does not learn from the file on its own.
    matchIndentation(sourceFile);
    const text = element.getText();
    const indent = element.getIndentationText();
    cutElement(sourceFile, element);

    const parent = findTag(sourceFile, parentId);
    const before = beforeId === undefined ? undefined : findTag(sourceFile, beforeId);
    // Neither can have gone with the cut (a destination inside what is being
    // moved was refused above), and the element is out of the tree by now, so
    // this is the file dropping out of the write rather than a skipped edit.
    if (!parent || (beforeId !== undefined && !before)) throw new Error("the element's new parent is gone");

    insertChild(sourceFile, parent, reindent(text, indent, elementOf(parent).getChildIndentationText()), before);
    return true;
  }

  /**
   * Cuts one element, subtree and all, out of the tree. False when the source
   * does not name an element of this file. An element that an earlier remove
   * in this same write took along with one above it is not that: it is gone,
   * which is all the edit asks. The canvas can have taken it out from under
   * that one before both were removed (the undo of a split removes the
   * sequence round the halves, and then the tail), while the file, which was
   * not told of the move, still has it inside. `cut` holds the ids the removes
   * so far took out, which is what tells such an element from one the file
   * never had.
   */
  private removeElement(
    file: string,
    sourceFile: SourceFile,
    edit: SourceRemove,
    ids: Record<string, string>,
    cut: Set<string>,
  ): boolean {
    const address = locate(edit.source, ids);
    const locator = address?.file === file ? address.locator : undefined;
    const tag = locator === undefined ? undefined : findTag(sourceFile, locator);
    if (!tag) return typeof locator === "string" && cut.has(locator);
    // Cutting a looped element would cut it from every iteration.
    if (inLoop(tag)) return false;

    matchIndentation(sourceFile);
    const element = elementOf(tag);
    // Read before the cut: afterwards there is nothing left to name them from.
    for (const inner of tagsIn(element)) {
      const id = idOf(inner);
      if (id) cut.add(id);
    }
    cutElement(sourceFile, element);
    return true;
  }

  /**
   * Replaces the loop around one element — a `<For>`/`<Index>`, or the
   * `{xs.map(...)}` it is written in — with its iterations written out. The
   * body (the JSX the loop's callback returns) is copied once per iteration,
   * keeping the author's layout; then each copy's elements take the props that
   * iteration rendered, spelled as literals, and lose the spreads those props
   * came from. An attribute that does not lean on the item and came out the
   * same for every item stays as it was written (`x={MARGIN}`, an `@inspect`
   * variable, which goes on driving every copy), and so does a text that does
   * not. A copy goes without an attribute its iteration came out undefined
   * for (an optional field). The first copy keeps the body's ids; the others
   * are named after them (`clip-2`, `clip-3`), and answered for in `ids`.
   * Of a `.map`, what it took the place of and what it wrote there come back
   * (`spelled`), for an undo to put the list back by (see `rerollList`).
   *
   * Returns why it would not, and leaves the tree as it was, when the loop is
   * not the one the canvas rendered any more (`stale`): the element is gone or
   * out of its loop, or someone other than the canvas has written to the file
   * since it was compiled, anywhere in it (see `SourceUnroll.loop`). Also when
   * it is not one the source can be asked to spell out (`unsupported`): what
   * `spellDecline` turns down — a loop within a loop, a callback that computes
   * rather than returns JSX, a body with anything but composition elements in
   * it (a component's props are its own, and control flow renders on its own
   * terms) — an element of the body with no name, an attribute that leans on
   * the item and that the canvas has no value for (code, which it cannot
   * send), or an iteration the canvas knows less about than the body asks.
   */
  private unrollLoop(
    file: string,
    sourceFile: SourceFile,
    edit: SourceUnroll,
    ids: Record<string, string>,
    nameCopy: (id: string, nth: number) => string,
  ): UnrollDecline | { spelled?: Spelled } {
    const locator = locate(edit.source, ids)?.locator;
    const tag = locator === undefined ? undefined : findTag(sourceFile, locator);
    const loop = tag === undefined ? undefined : loopOf(elementOf(tag));
    if (!tag || !loop) return "stale";
    // Held against the file as this write found it, not as the edits before
    // this one in it left it. A stamp that carries no digest (one an older
    // build made) says nothing the file can be held against, and spelling out
    // from it could be just as stale: it is declined too.
    const digest = digestOf(edit.loop);
    if (digest === undefined) return "stale";
    const found = this.files.get(file)!.text;
    const lineage = this.context.lineage;
    if (!(lineage ? lineage.descends(absolute(this.context.dir, file), found, digest) : fileDigest(found) === digest)) return "stale";

    // The same answer the compile gave the canvas (see `./spell-shape`).
    if (spellDecline(loopShape(loop, edit.once === true))) return "unsupported";
    const shape = loopBody(loop);
    if (!shape) return "unsupported";
    const bound = boundNames(shape.callback);

    // What the canvas said, by id: every key must name an element of this file.
    const iterations: Map<string, SourceIteration[string]>[] = [];
    for (const iteration of edit.iterations) {
      const byId = new Map<string, SourceIteration[string]>();
      for (const [source, record] of Object.entries(iteration)) {
        const address = parseSource(source);
        if (address?.file !== file || typeof address.locator !== "string") return "unsupported";
        byId.set(address.locator, record);
      }
      iterations.push(byId);
    }
    if (!iterations.length) return "unsupported";

    // The body's top-level elements: the copies are their text. What else a
    // body may hold, `spellDecline` has turned down already.
    const roots = (shape.body.isKind(SyntaxKind.JsxFragment) ? shape.body.getJsxChildren() : [shape.body])
      .filter((child) => !isBlankText(child))
      .flatMap((child) => child.asKind(SyntaxKind.JsxElement) ?? child.asKind(SyntaxKind.JsxSelfClosingElement) ?? []);
    if (!roots.length) return "unsupported";

    // Checked before anything is touched: every element of the body is a named
    // element every iteration accounts for, and keeps no attribute that would
    // be left pointing at the item. Noted on the way: what each says the same
    // for every item without leaning on it, which its copies keep as written,
    // and what came out undefined for some items, which their copies go
    // without.
    const bodyTags = roots.flatMap(tagsIn);
    const bodyIds: string[] = [];
    const kept = new Map<string, Set<string>>();
    const optional = new Map<string, Set<string>>();
    const keptText = new Set<string>();
    for (const bodyTag of bodyTags) {
      const id = idOf(bodyTag);
      if (!isCompositionTag(tagName(bodyTag)) || !id || bodyIds.includes(id)) return "unsupported";
      if (!iterations.every((iteration) => iteration.has(id))) return "unsupported";
      bodyIds.push(id);
      const records = iterations.map((iteration) => iteration.get(id)!);

      // A spread can say any of the props again, so behind one nothing is
      // known to say what it was written to.
      const spread = bodyTag.getAttributes().some((attribute) => attribute.isKind(SyntaxKind.JsxSpreadAttribute));
      const same = new Set<string>();
      const absent = new Set<string>();
      for (const attribute of bodyTag.getAttributes()) {
        if (!attribute.isKind(SyntaxKind.JsxAttribute)) continue;
        const name = attribute.getNameNode().getText();
        if (name === ID_ATTR) continue;
        const leans = mentions(attribute, bound);
        if (records.every((record) => name in record.props)) {
          if (!spread && !leans && records.every((record) => samePropValue(record.props[name]!, records[0]!.props[name]!))) same.add(name);
          continue;
        }
        // Undefined for some items (`sourceIn={shot.sourceIn}`, a field some
        // shots leave out), or for all: as written it would lean on an item no
        // copy has, so it goes, and the copies say what the others rendered.
        // What leans on nothing and came out undefined for every item stays.
        if (records.every((record) => name in record.props || cameOutWithout(record, name))) {
          if (leans || records.some((record) => name in record.props)) absent.add(name);
          continue;
        }
        if (leans) return "unsupported";
      }
      kept.set(id, same);
      optional.set(id, absent);

      const element = elementOf(bodyTag);
      if (
        isTextTag(bodyTag) && element.isKind(SyntaxKind.JsxElement)
        && !element.getJsxChildren().some((child) => child.getDescendantsOfKind(SyntaxKind.Identifier).some((name) => bound.has(name.getText())))
        && records.every((record) => (record.text ?? "") === (records[0]!.text ?? ""))
      ) keptText.add(id);
    }

    // Before any indentation is measured: ts-morph counts it in units of a
    // setting it does not learn from the file on its own.
    matchIndentation(sourceFile);
    // What the copies take the place of: the loop element, or the `{…}` the `.map` is written in.
    const replaced = loop.kind === "for" ? loop.node : holderOf(loop.node)!;
    const indent = replaced.getIndentationText();
    const original = replaced.getText();
    // Read before the copies replace them: the first copy's first element and the last copy's last are the run they make.
    const rootIds = roots.map((root) => idOf(tagsIn(root)[0]!)!);

    // Each copy: the roots' text at the loop's indentation, with the ids of
    // every copy but the first swapped for its own — by span, so the copies
    // read exactly as the body does otherwise.
    const minted: Map<string, string>[] = iterations.map(() => new Map());
    const copies = iterations.map((iteration, index) =>
      roots
        .map((root) => {
          let text = root.getText();
          if (index > 0) {
            const swaps = tagsIn(root)
              .map((bodyTag) => {
                const id = idOf(bodyTag)!;
                const initializer = idAttributeOf(bodyTag)!.getInitializer()!;
                const fresh = nameCopy(id, index + 1);
                minted[index]!.set(id, fresh);
                const pending = iteration.get(id)!.pending;
                if (pending) ids[pending] = formatSource(file, fresh);
                return { start: initializer.getStart() - root.getStart(), end: initializer.getEnd() - root.getStart(), fresh };
              })
              .sort((a, b) => b.start - a.start);
            for (const swap of swaps) text = `${text.slice(0, swap.start)}"${swap.fresh}"${text.slice(swap.end)}`;
          }
          return reindent(text, root.getIndentationText(), indent);
        })
        .join(`\n${indent}`),
    );
    sourceFile.replaceText([replaced.getStart(), replaced.getEnd()], copies.join(`\n${indent}`));

    // Now every copy's elements answer to a name of their own: give each what
    // its iteration rendered, one attribute at a time and re-found after each
    // (editing one attribute forgets its siblings).
    for (const [index, iteration] of iterations.entries()) {
      for (const bodyId of bodyIds) {
        const id = minted[index]!.get(bodyId) ?? bodyId;
        const record = iteration.get(bodyId)!;
        const found = (): JsxTag => {
          const copy = findTag(sourceFile, id);
          if (!copy) throw new Error(`the copy of ${bodyId} for iteration ${index} is gone`);
          return copy;
        };

        // The spreads are what the recorded props stand in for. An id other
        // than the one the copy is named by goes too: it names nothing (the
        // compile reads only that one), and written as an expression it leans
        // on the item, which no copy has any more.
        const stray = () => {
          const copy = found();
          const named = idAttributeOf(copy);
          return copy.getAttributes().find((attribute) =>
            attribute.isKind(SyntaxKind.JsxSpreadAttribute) ||
            (attribute !== named && attribute.getNameNode().getText() === ID_ATTR));
        };
        for (let attribute = stray(); attribute; attribute = stray()) attribute.remove();
        for (const [name, value] of Object.entries(record.props)) {
          if (!kept.get(bodyId)!.has(name)) setProp(found(), name, value);
        }
        for (const name of optional.get(bodyId)!) {
          if (name in record.props) continue;
          const named = () => found().getAttributes().find((attribute) =>
            attribute.isKind(SyntaxKind.JsxAttribute) && attribute.getNameNode().getText() === name);
          for (let attribute = named(); attribute; attribute = named()) attribute.remove();
        }

        const element = elementOf(found());
        if (element.isKind(SyntaxKind.JsxElement) && isTextTag(element.getOpeningElement()) && !keptText.has(bodyId)) {
          const content = record.text ? jsxText(record.text) : "";
          sourceFile.replaceText([element.getOpeningElement().getEnd(), element.getClosingElement().getStart()], content);
        }
      }
    }

    if (loop.kind !== "map") return {};
    const first = findTag(sourceFile, rootIds[0]!);
    const last = findTag(sourceFile, minted.at(-1)!.get(rootIds.at(-1)!) ?? rootIds.at(-1)!);
    if (!first || !last) throw new Error("the copies are gone");
    const written = sourceFile.getFullText().slice(elementOf(first).getStart(), elementOf(last).getEnd());
    return { spelled: { text: original, indent, written } };
  }

  /**
   * Puts back a `.map` a write of the canvas's spelled out (see `unrollLoop`):
   * the copies, from the first one's start to the last one's end, give way to
   * the `{…}` they took the place of, at the indentation they are at now.
   *
   * False, with the tree left as it was, unless the writer has what that write
   * spelled out (see `SourceSpellings`), the file is the one it left or what
   * the canvas's writes made of it since (anyone else's change, anywhere in the
   * file, could be one the list was written from: an agent filling in the
   * data the copies were made from, or emptying it out), and the copies are
   * what it wrote: side by side in one element, nothing between them, and
   * saying the same, element by element, but for their ids (an undo can put a
   * copy back under a new one) and the attributes `views` names.
   */
  private rerollList(file: string, sourceFile: SourceFile, edit: SourceReroll, ids: Record<string, string>): boolean {
    const path = absolute(this.context.dir, file);
    const spelling = this.context.spellings?.get(path, edit.source);
    if (!spelling) return false;
    const found = this.files.get(file)!.text;
    const lineage = this.context.lineage;
    if (!(lineage ? lineage.descends(path, found, spelling.digest) : fileDigest(found) === spelling.digest)) return false;

    const copies: (JsxElement | JsxSelfClosingElement)[] = [];
    for (const source of edit.copies) {
      const address = locate(source, ids);
      const tag = address?.file === file && typeof address.locator === "string" ? findTag(sourceFile, address.locator) : undefined;
      if (!tag || loopOf(elementOf(tag))) return false;
      copies.push(elementOf(tag));
    }
    const parent = copies[0]?.getParent();
    const siblings = (parent?.asKind(SyntaxKind.JsxElement) ?? parent?.asKind(SyntaxKind.JsxFragment))?.getJsxChildren().filter((child) => !isBlankText(child));
    const at = siblings?.indexOf(copies[0]!) ?? -1;
    if (at === -1 || copies.some((copy, index) => siblings![at + index] !== copy)) return false;

    const views = new Set(edit.views);
    if (said(copies, views) !== said(this.parsedRun(spelling.written), views)) return false;

    matchIndentation(sourceFile);
    const indent = copies[0]!.getIndentationText();
    sourceFile.replaceText([copies[0]!.getStart(), copies.at(-1)!.getEnd()], reindent(spelling.text, spelling.indent, indent));
    return true;
  }

  /** The elements a run of JSX text holds, side by side: read in a file of its own, outside the project's. */
  private parsedRun(text: string): Node[] {
    const scratch = this.project.createSourceFile("/.reroll/run.tsx", `<>${text}</>;`, { overwrite: true });
    const fragment = scratch.getFirstDescendantByKind(SyntaxKind.JsxFragment);
    return fragment?.getJsxChildren().filter((child) => !isBlankText(child)) ?? [];
  }
}

/** Stamps every source file of the project. Writes nothing to a fully named project. */
export async function stampProject(context: SourceContext): Promise<void> {
  await new SourceWriter(context).stampProject(await sourceFiles(context.dir));
}

/** Writes values the editor arrived at back into the JSX that produced them. */
export function applyEdits(context: SourceContext, edits: SourceEdit[]): Promise<WriteResult> {
  return new SourceWriter(context).applyEdits(edits);
}
