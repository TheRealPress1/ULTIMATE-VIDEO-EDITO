/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The little Markdown that notes and the Brief card show: headings (#, ##,
// ###), bullet and numbered lists, quotes, rules, fenced code, tables as
// plain rows, and inside a line **bold**, *emphasis* and `code`. A script an
// agent writes into brief.md reads as a script, and a note typed by hand
// reads as typed. Anything else is text, as written.
//
// This only splits text into tokens; the cards draw them as DOM nodes with
// text content, never as HTML, so nothing in a note or a brief can become
// markup, a link or a script.

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string };

export type ListItem = { depth: number; content: Inline[] };

export type Block =
  | { type: "heading"; level: 1 | 2 | 3; content: Inline[] }
  | { type: "paragraph"; lines: Inline[][] }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "quote"; lines: Inline[][] }
  | { type: "table"; rows: Inline[][][] }
  | { type: "code"; text: string }
  | { type: "rule" };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;

/** How deep a list nests on screen; deeper items line up with the last level. */
const LIST_DEPTH_MAX = 3;

/** Splits `text` into blocks, line by line. Never throws; any text comes back as something. */
export function parseMarkdownLite(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let open: Block | null = null;
  const close = () => {
    if (open) blocks.push(open);
    open = null;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];

    const fence = FENCE.exec(line);
    if (fence) {
      close();
      const body: string[] = [];
      while (++index < lines.length && !lines[index].trimStart().startsWith(fence[1])) body.push(lines[index]);
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      close();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      blocks.push({ type: "heading", level: Math.min(3, heading[1].length) as 1 | 2 | 3, content: parseInline(heading[2]) });
      continue;
    }
    if (RULE.test(line)) {
      close();
      blocks.push({ type: "rule" });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !!numbered;
      const indent = (bullet ?? numbered)![1].replace(/\t/g, "  ").length;
      const content = parseInline(bullet ? bullet[2] : numbered![3]);
      const current = open as Block | null;
      if (current?.type !== "list" || current.ordered !== ordered) {
        close();
        open = { type: "list", ordered, start: numbered ? Number(numbered[2]) : 1, items: [] };
      }
      (open as Extract<Block, { type: "list" }>).items.push({ depth: Math.min(LIST_DEPTH_MAX, Math.floor(indent / 2)), content });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      if ((open as Block | null)?.type !== "quote") {
        close();
        open = { type: "quote", lines: [] };
      }
      (open as Extract<Block, { type: "quote" }>).lines.push(parseInline(quote[1]));
      continue;
    }
    if (TABLE_ROW.test(line)) {
      if ((open as Block | null)?.type !== "table") {
        close();
        open = { type: "table", rows: [] };
      }
      if (!TABLE_RULE.test(line)) (open as Extract<Block, { type: "table" }>).rows.push(tableCells(line));
      continue;
    }
    // An indented line under a list item goes on with it.
    const current = open as Block | null;
    if (current?.type === "list" && /^\s{2,}\S/.test(line)) {
      const last = current.items[current.items.length - 1];
      last.content = [...last.content, { type: "text", text: " " }, ...parseInline(line.trim())];
      continue;
    }
    if (current?.type !== "paragraph") {
      close();
      open = { type: "paragraph", lines: [] };
    }
    (open as Extract<Block, { type: "paragraph" }>).lines.push(parseInline(line.trim()));
  }
  close();
  return blocks;
}

function tableCells(line: string): Inline[][] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => parseInline(cell.trim()));
}

/** How far ahead a closing ** or * is looked for: a line of a thousand stars stays quick. */
const CLOSE_WINDOW = 1000;

/** How deep bold and emphasis nest inside each other before the rest is text. */
const INLINE_DEPTH_MAX = 4;

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * Where a run of `size` `char`s closes, searching from `from`: a run of
 * exactly that kind (a single star never closes on a double one, which is
 * bold's) with no space before it, and for `_` none of a word's letters
 * after it, so snake_case stays text. -1 when it never closes.
 */
function findClose(text: string, char: string, size: 1 | 2, from: number): number {
  const limit = Math.min(text.length, from + CLOSE_WINDOW);
  for (let index = from; index < limit; index++) {
    const current = text[index];
    if (current === "\\") {
      index++;
      continue;
    }
    if (current === "`") {
      // A code span hides what it holds.
      const end = text.indexOf("`", index + 1);
      if (end > index) index = end;
      continue;
    }
    if (current !== char) continue;
    let run = 1;
    while (text[index + run] === char) run++;
    const fits = size === 1 ? run === 1 : run >= 2;
    if (fits && !isSpace(text[index - 1]) && !(char === "_" && isWord(text[index + run]))) return index;
    index += run - 1;
  }
  return -1;
}

/** Splits one line into text, **bold**, *emphasis* and `code`. */
export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ type: "text", text: buffer });
    buffer = "";
  };

  for (let index = 0; index < text.length; ) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length && /[\\`*_#>|[\]()+\-.!~]/.test(text[index + 1])) {
      buffer += text[index + 1];
      index += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", index + 1);
      if (end > index + 1) {
        flush();
        out.push({ type: "code", text: text.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }
    if ((char === "*" || char === "_") && depth < INLINE_DEPTH_MAX && !(char === "_" && isWord(text[index - 1]))) {
      const size = text[index + 1] === char ? 2 : 1;
      const start = index + size;
      const end = isSpace(text[start]) ? -1 : findClose(text, char, size, start);
      if (end > start) {
        flush();
        const children = parseInline(text.slice(start, end), depth + 1);
        out.push(size === 2 ? { type: "strong", children } : { type: "em", children });
        index = end + size;
        continue;
      }
    }
    buffer += char;
    index++;
  }
  flush();
  return out;
}

/** The text without its markup, for a title or a search. */
export function inlineText(inline: readonly Inline[]): string {
  return inline.map((part) => (part.type === "text" || part.type === "code" ? part.text : inlineText(part.children))).join("");
}
