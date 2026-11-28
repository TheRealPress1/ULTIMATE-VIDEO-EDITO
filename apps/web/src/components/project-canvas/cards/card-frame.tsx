/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The box every card but a section sits in: placed in canvas units, ringed,
// selected and glowing as the surface says, tagged when an agent made it,
// and with corner handles while it is the only item selected. The surface
// finds the card under a press by `data-canvas-item`, and a handle by
// `data-resize`.

import { For, Show } from "solid-js";

import { useCardEnv } from "./card-context";

import type { JSX } from "solid-js";
import type { CanvasItem } from "@diffusionstudio/dapi";
import type { Corner } from "@/project-canvas/canvas-selection-data";

const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

/** The four resize handles, at the corners of the box they are in. */
export function ResizeHandles() {
  return <For each={CORNERS}>{(corner) => <span class="cutroom-plan-handle" data-resize={corner} />}</For>;
}

export function AgentTag() {
  return <span class="cutroom-plan-agent-tag" title="Made by the agent">Agent</span>;
}

/** `height` overrides the item's while it is set: a note growing as it is typed in, saved when typing ends. */
export function CardFrame(props: { item: CanvasItem; children: JSX.Element; label?: string; height?: number }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const color = () => ("color" in props.item ? props.item.color : undefined);
  return (
    <div
      class="cutroom-plan-card"
      classList={{ "is-selected": env.view.isSelected(id()), "is-glowing": env.glowing(id()) }}
      data-canvas-item={id()}
      data-color={color() && color() !== "default" ? color() : undefined}
      role="group"
      aria-label={props.label}
      style={{ transform: `translate(${props.item.x}px, ${props.item.y}px)`, width: `${props.item.w}px`, height: `${props.height ?? props.item.h}px` }}
    >
      <div class="cutroom-plan-card-body">{props.children}</div>
      <Show when={props.item.by === "agent"}>
        <AgentTag />
      </Show>
      <Show when={env.isSingle(id()) && env.view.editing() !== id()}>
        <ResizeHandles />
      </Show>
    </div>
  );
}
