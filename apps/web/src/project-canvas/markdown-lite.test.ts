/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { inlineText, parseInline, parseMarkdownLite } from "./markdown-lite";

const text = (value: string) => ({ type: "text", text: value });

describe("markdown-lite blocks", () => {
  it("reads headings, deeper ones as the third level", () => {
    expect(parseMarkdownLite("# Nike ad\n## Hook\n#### Beat 1 ##")).toEqual([
      { type: "heading", level: 1, content: [text("Nike ad")] },
      { type: "heading", level: 2, content: [text("Hook")] },
      { type: "heading", level: 3, content: [text("Beat 1")] },
    ]);
    // A hash without a space is text.
    expect(parseMarkdownLite("#hashtag")).toEqual([{ type: "paragraph", lines: [[text("#hashtag")]] }]);
  });

  it("joins lines into paragraphs, a blank line between them", () => {
    expect(parseMarkdownLite("Open on the lake.\nSlow push in.\n\nCut to black.")).toEqual([
      { type: "paragraph", lines: [[text("Open on the lake.")], [text("Slow push in.")]] },
      { type: "paragraph", lines: [[text("Cut to black.")]] },
    ]);
  });

  it("reads bullet and numbered lists with their depth and start, and continuation lines", () => {
    expect(parseMarkdownLite("- one\n* two\n  - nested\n    more of it\n3. three\n4) four")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          { depth: 0, content: [text("one")] },
          { depth: 0, content: [text("two")] },
          { depth: 1, content: [text("nested"), text(" "), text("more of it")] },
        ],
      },
      { type: "list", ordered: true, start: 3, items: [{ depth: 0, content: [text("three")] }, { depth: 0, content: [text("four")] }] },
    ]);
  });

  it("reads quotes, rules, fenced code and tables as plain rows", () => {
    expect(parseMarkdownLite("> She said\n> it twice\n---\n```\n**not bold**\n```\n| Shot | Length |\n|---|:--:|\n| Wide | 4s |")).toEqual([
      { type: "quote", lines: [[text("She said")], [text("it twice")]] },
      { type: "rule" },
      { type: "code", text: "**not bold**" },
      { type: "table", rows: [[[text("Shot")], [text("Length")]], [[text("Wide")], [text("4s")]]] },
    ]);
  });

  it("never throws, whatever the text", () => {
    for (const sample of ["", "\n\n", "```", "| a", "> ", "1.", "- ", "#", "***", "*".repeat(5000), "_".repeat(3000) + "a"]) {
      expect(() => parseMarkdownLite(sample)).not.toThrow();
    }
    expect(parseMarkdownLite("")).toEqual([]);
    expect(parseMarkdownLite("\r\nline\r\n")).toEqual([{ type: "paragraph", lines: [[text("line")]] }]);
  });
});

describe("markdown-lite inline", () => {
  it("reads bold, emphasis and code", () => {
    expect(parseInline("a **bold** and *soft* `code` end")).toEqual([
      text("a "),
      { type: "strong", children: [text("bold")] },
      text(" and "),
      { type: "em", children: [text("soft")] },
      text(" "),
      { type: "code", text: "code" },
      text(" end"),
    ]);
    expect(parseInline("__strong__ _em_")).toEqual([{ type: "strong", children: [text("strong")] }, text(" "), { type: "em", children: [text("em")] }]);
    expect(parseInline("*a*")).toEqual([{ type: "em", children: [text("a")] }]);
  });

  it("nests emphasis and bold, and keeps code literal inside", () => {
    expect(parseInline("*a **b** c*")).toEqual([{ type: "em", children: [text("a "), { type: "strong", children: [text("b")] }, text(" c")] }]);
    expect(parseInline("**`*x*`**")).toEqual([{ type: "strong", children: [{ type: "code", text: "*x*" }] }]);
  });

  it("leaves what is not markup as text", () => {
    expect(parseInline("2 * 3 * 4")).toEqual([text("2 * 3 * 4")]);
    expect(parseInline("snake_case_name")).toEqual([text("snake_case_name")]);
    // An underscore inside a word never opens emphasis, even when one after it could close it.
    expect(parseInline("take_02_ final")).toEqual([text("take_02_ final")]);
    expect(parseInline("**unclosed")).toEqual([text("**unclosed")]);
    expect(parseInline("`open")).toEqual([text("`open")]);
    expect(parseInline("\\*not em\\*")).toEqual([text("*not em*")]);
    // Markup a note might hold arrives as text, to be drawn as text.
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([text("<img src=x onerror=alert(1)>")]);
  });

  it("stays quick and shallow on hostile lines", () => {
    const started = Date.now();
    parseInline("*".repeat(20_000));
    parseInline("**a".repeat(5000));
    parseInline(`${"*a ".repeat(3000)}`);
    expect(Date.now() - started).toBeLessThan(1500);
    // Ten levels deep: the levels past the limit stay text.
    const deep = parseInline(`${"*".repeat(1)}${"**x ".repeat(10)}`);
    expect(inlineText(deep)).toContain("x");
  });

  it("gives the text without markup", () => {
    expect(inlineText(parseInline("a **b** *c* `d`"))).toBe("a b c d");
  });
});
