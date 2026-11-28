/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Markdown-lite (project-canvas/markdown-lite.ts) drawn as DOM: every piece
// of text goes in as text content, never as HTML, so a note or a brief can
// hold anything without it becoming markup.

import { For, Match, Switch, createMemo } from "solid-js";
import { Dynamic } from "solid-js/web";

import { parseMarkdownLite } from "@/project-canvas/markdown-lite";

import type { Block, Inline } from "@/project-canvas/markdown-lite";

function Inlines(props: { parts: readonly Inline[] }) {
  return (
    <For each={props.parts}>
      {(part) => (
        <Switch>
          <Match when={part.type === "text" && part}>{(text) => text().text}</Match>
          <Match when={part.type === "code" && part}>{(code) => <code>{code().text}</code>}</Match>
          <Match when={part.type === "strong" && part}>{(strong) => <strong><Inlines parts={strong().children} /></strong>}</Match>
          <Match when={part.type === "em" && part}>{(em) => <em><Inlines parts={em().children} /></em>}</Match>
        </Switch>
      )}
    </For>
  );
}

/** Lines of one block, with breaks between them as typed. */
function Lines(props: { lines: readonly Inline[][] }) {
  return (
    <For each={props.lines}>
      {(line, index) => (
        <>
          {index() > 0 && <br />}
          <Inlines parts={line} />
        </>
      )}
    </For>
  );
}

function BlockView(props: { block: Block }) {
  return (
    <Switch>
      <Match when={props.block.type === "heading" && props.block}>
        {(heading) => (
          <Dynamic component={`h${heading().level}`}>
            <Inlines parts={heading().content} />
          </Dynamic>
        )}
      </Match>
      <Match when={props.block.type === "paragraph" && props.block}>{(paragraph) => <p><Lines lines={paragraph().lines} /></p>}</Match>
      <Match when={props.block.type === "quote" && props.block}>{(quote) => <blockquote><Lines lines={quote().lines} /></blockquote>}</Match>
      <Match when={props.block.type === "list" && props.block}>
        {(list) => (
          <Dynamic component={list().ordered ? "ol" : "ul"} start={list().ordered ? list().start : undefined}>
            <For each={list().items}>
              {(item) => (
                <li data-depth={item.depth || undefined}>
                  <Inlines parts={item.content} />
                </li>
              )}
            </For>
          </Dynamic>
        )}
      </Match>
      <Match when={props.block.type === "table" && props.block}>
        {(table) => (
          <table>
            <tbody>
              <For each={table().rows}>
                {(row) => (
                  <tr>
                    <For each={row}>{(cell) => <td><Inlines parts={cell} /></td>}</For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        )}
      </Match>
      <Match when={props.block.type === "code" && props.block}>{(code) => <pre>{code().text}</pre>}</Match>
      <Match when={props.block.type === "rule"}>
        <hr />
      </Match>
    </Switch>
  );
}

export function MarkdownLite(props: { text: string; class?: string }) {
  const blocks = createMemo(() => parseMarkdownLite(props.text));
  return (
    <div class={`cutroom-plan-md ${props.class ?? ""}`}>
      <For each={blocks()}>{(block) => <BlockView block={block} />}</For>
    </div>
  );
}
