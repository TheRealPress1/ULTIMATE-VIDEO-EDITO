/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A note: tinted, its markdown-lite drawn, edited in place. Double-click or
// Enter starts typing in a textarea that grows the card as the text does;
// Esc or a click elsewhere ends it as one step (text and height together).

import { Show, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";

import { useCardEnv } from "./card-context";
import { CardFrame } from "./card-frame";
import { MarkdownLite } from "./markdown";

import type { CanvasNote } from "@diffusionstudio/dapi";

export function NoteCard(props: { item: CanvasNote }) {
  const env = useCardEnv();
  const editing = () => env.view.editing() === props.item.id;
  let body: HTMLDivElement | undefined;
  const [clipped, setClipped] = createSignal(false);
  // While typing the card grows on screen only; the height is saved with the text when typing ends.
  const [typingHeight, setTypingHeight] = createSignal<number>();

  // A note longer than its card fades out at the bottom rather than ending mid-line.
  createEffect(() => {
    void props.item.text;
    void props.item.h;
    if (!editing() && body) setClipped(body.scrollHeight > body.clientHeight + 1);
  });

  return (
    <CardFrame item={props.item} label="Note" height={editing() ? typingHeight() : undefined}>
      <Show
        when={editing()}
        fallback={
          <div ref={body} class="cutroom-plan-note" classList={{ "is-empty": !props.item.text.trim(), "is-clipped": clipped() }}>
            <MarkdownLite text={props.item.text} />
          </div>
        }
      >
        <NoteEditor item={props.item} onHeight={setTypingHeight} />
      </Show>
    </CardFrame>
  );
}

function NoteEditor(props: { item: CanvasNote; onHeight: (height: number) => void }) {
  const env = useCardEnv();
  let input!: HTMLTextAreaElement;
  let done = false;
  let height = props.item.h;

  // Measured in canvas units: layout sizes inside the scaled world are untransformed.
  const grow = () => {
    input.style.height = "0px";
    const needed = Math.ceil(input.scrollHeight);
    input.style.height = "";
    height = Math.max(props.item.h, needed);
    props.onHeight(height);
  };

  const finish = () => {
    if (done) return;
    done = true;
    env.finishNote(props.item.id, input.value, height);
  };

  onMount(() => {
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    grow();
  });
  // Typing ended from elsewhere (another note, the page leaving) still keeps what was typed.
  onCleanup(finish);

  return (
    <textarea
      ref={input}
      class="cutroom-plan-note-input"
      // What it starts with: an agent's change meanwhile must not overwrite the typing.
      value={untrack(() => props.item.text)}
      spellcheck
      aria-label="Note text"
      placeholder="Write a note…"
      onInput={grow}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
          event.preventDefault();
          finish();
        }
      }}
      onDblClick={(event) => event.stopPropagation()}
    />
  );
}
