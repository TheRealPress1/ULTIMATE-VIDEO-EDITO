/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A section: a tinted area drawn behind the cards with its title on a
// strip at the top. Only the strip (and the handles) takes presses, so a
// marquee or a double-click for a note can start anywhere inside it; the
// strip drags the section and what it holds, and a double-click on it
// renames it in place. The title keeps a readable size when zoomed out.

import { Show, onCleanup, onMount, untrack } from "solid-js";

import { useCardEnv } from "./card-context";
import { AgentTag, ResizeHandles } from "./card-frame";

import type { CanvasSection } from "@diffusionstudio/dapi";

export function SectionCard(props: { item: CanvasSection }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const renaming = () => env.view.editing() === id();
  const color = () => (props.item.color && props.item.color !== "default" ? props.item.color : undefined);
  return (
    <div
      class="cutroom-plan-section"
      classList={{ "is-selected": env.view.isSelected(id()), "is-glowing": env.glowing(id()) }}
      data-canvas-item={id()}
      data-color={color()}
      role="group"
      aria-label={`Section ${props.item.title}`}
      style={{ transform: `translate(${props.item.x}px, ${props.item.y}px)`, width: `${props.item.w}px`, height: `${props.item.h}px` }}
    >
      <div class="cutroom-plan-section-title" data-section-title>
        <i />
        <Show when={renaming()} fallback={<span>{props.item.title || "Untitled section"}</span>}>
          <TitleEditor item={props.item} />
        </Show>
      </div>
      <Show when={props.item.by === "agent"}>
        <AgentTag />
      </Show>
      <Show when={env.isSingle(id()) && !renaming()}>
        <ResizeHandles />
      </Show>
    </div>
  );
}

function TitleEditor(props: { item: CanvasSection }) {
  const env = useCardEnv();
  let input!: HTMLInputElement;
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    if (keep && title !== props.item.title) env.session.update(props.item.id, { title }, "Rename section");
    if (env.view.editing() === props.item.id) env.view.setEditing(null);
  };
  onMount(() => {
    input.focus({ preventScroll: true });
    input.select();
  });
  onCleanup(() => finish(true));
  return (
    <input
      ref={input}
      value={untrack(() => props.item.title)}
      aria-label="Section title"
      spellcheck={false}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      }}
      onDblClick={(event) => event.stopPropagation()}
    />
  );
}
