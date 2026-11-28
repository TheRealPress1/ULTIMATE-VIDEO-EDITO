/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas's right-click menus. On the empty canvas: New note, New
// section, Paste, Add files. On items (the selection, or the item under
// the pointer when it is not selected): Open or Play, Show in Finder,
// Color, Duplicate, Bring to front, Remove from canvas (the files stay
// where they are). The surface decides the target as the menu opens; the
// menu stays mounted, as the menu component asks.

import { For, Show } from "solid-js";
import { CANVAS_COLORS } from "@diffusionstudio/dapi";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

import type { JSX } from "solid-js";
import type { CanvasColor, CanvasItem, CanvasPoint } from "@diffusionstudio/dapi";

export type MenuTarget = { kind: "canvas"; point: CanvasPoint } | { kind: "items"; items: CanvasItem[] };

export type CanvasMenuActions = {
  newNote(point: CanvasPoint): void;
  newSection(point: CanvasPoint): void;
  paste(point: CanvasPoint): void;
  addFiles(): void;
  fit(): void;
  open(item: CanvasItem): void;
  reveal(item: CanvasItem): void;
  setColor(items: CanvasItem[], color: CanvasColor): void;
  duplicate(items: CanvasItem[]): void;
  bringToFront(items: CanvasItem[]): void;
  remove(items: CanvasItem[]): void;
  /** Opens the agent's chat about the cards (they are selected first); absent where there is no agent. */
  ask?(items: CanvasItem[]): void;
};

const SWATCHES: Record<CanvasColor, string> = {
  default: "#8a8a8a",
  yellow: "#e3b341",
  green: "#48af86",
  blue: "#3f95f5",
  purple: "#8f7cf0",
  pink: "#e06aa8",
  red: "#e5534b",
};

const COLOR_NAMES: Record<CanvasColor, string> = { default: "Grey", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", pink: "Pink", red: "Red" };

/** What Open does for an item, as the menu names it. */
export function openLabel(item: CanvasItem): string {
  switch (item.type) {
    case "note": return "Edit note";
    case "section": return "Rename section";
    case "link": return "Open in browser";
    case "file":
      if (item.kind === "video" || item.kind === "audio") return "Play";
      if (item.kind === "folder") return "Show in Finder";
      return "Open";
  }
}

const revealable = (item: CanvasItem) => (item.type === "file" && item.kind !== "folder" && !item.path.startsWith("blob:")) || (item.type === "link" && !!item.file);
const colorable = (item: CanvasItem) => item.type === "note" || item.type === "section";

export function CanvasContextMenu(props: {
  target: () => MenuTarget | null;
  /** Decides the target from the right-click; preventDefault on it opens no menu (on the toolbar, say). */
  onContextMenu: (event: MouseEvent) => void;
  actions: CanvasMenuActions;
  canPaste: () => boolean;
  /** The menu has closed and let go of the focus. */
  onClosed: () => void;
  children: JSX.Element;
}) {
  const items = () => {
    const target = props.target();
    return target?.kind === "items" ? target.items : [];
  };
  const point = () => {
    const target = props.target();
    return target?.kind === "canvas" ? target.point : { x: 0, y: 0 };
  };
  const single = () => (items().length === 1 ? items()[0] : undefined);
  const count = () => items().length;

  return (
    <ContextMenu>
      <ContextMenuTrigger as="div" class="contents" onContextMenu={props.onContextMenu}>
        {props.children}
      </ContextMenuTrigger>
      <ContextMenuPortal>
        {/* Once closed, the menu hands the focus to what an action asked for (a new note to type in), not back to the canvas. */}
        <ContextMenuContent
          class="w-52 gap-0"
          onCloseAutoFocus={(event: Event) => {
            event.preventDefault();
            props.onClosed();
          }}
        >
          <Show
            when={count() > 0}
            fallback={
              <>
                <ContextMenuItem onSelect={() => props.actions.newNote(point())}>
                  New note<ContextMenuShortcut>N</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => props.actions.newSection(point())}>
                  New section<ContextMenuShortcut>S</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuSeparator class="my-1.5" />
                <ContextMenuItem disabled={!props.canPaste()} onSelect={() => props.actions.paste(point())}>
                  Paste<ContextMenuShortcut>⌘V</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => props.actions.addFiles()}>Add files…</ContextMenuItem>
                <ContextMenuSeparator class="my-1.5" />
                <ContextMenuItem onSelect={() => props.actions.fit()}>
                  Zoom to fit<ContextMenuShortcut>⌘1</ContextMenuShortcut>
                </ContextMenuItem>
              </>
            }
          >
            <Show when={props.actions.ask}>
              {(ask) => (
                <>
                  <ContextMenuItem onSelect={() => ask()(items())}>
                    {count() === 1 ? "Ask the agent about this" : `Ask the agent about these ${count()}`}
                    <ContextMenuShortcut>⌘L</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuSeparator class="my-1.5" />
                </>
              )}
            </Show>
            <Show when={single()}>
              {(item) => (
                <ContextMenuItem onSelect={() => props.actions.open(item())}>
                  {openLabel(item())}
                  <ContextMenuShortcut>↩</ContextMenuShortcut>
                </ContextMenuItem>
              )}
            </Show>
            <Show when={single() && revealable(single()!)}>
              <ContextMenuItem onSelect={() => props.actions.reveal(single()!)}>Show in Finder</ContextMenuItem>
            </Show>
            <Show when={items().some(colorable)}>
              <ContextMenuSub>
                <ContextMenuSubTrigger>Color</ContextMenuSubTrigger>
                <ContextMenuPortal>
                  <ContextMenuSubContent class="w-40 gap-0">
                    <For each={CANVAS_COLORS}>
                      {(color) => (
                        <ContextMenuItem onSelect={() => props.actions.setColor(items().filter(colorable), color)}>
                          <span class="mr-1.5 inline-block size-2.5 rounded-full" style={{ background: SWATCHES[color] }} />
                          {COLOR_NAMES[color]}
                        </ContextMenuItem>
                      )}
                    </For>
                  </ContextMenuSubContent>
                </ContextMenuPortal>
              </ContextMenuSub>
            </Show>
            <Show when={single() || items().some(colorable)}>
              <ContextMenuSeparator class="my-1.5" />
            </Show>
            <ContextMenuItem onSelect={() => props.actions.duplicate(items())}>
              Duplicate<ContextMenuShortcut>⌘D</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => props.actions.bringToFront(items())}>Bring to front</ContextMenuItem>
            <ContextMenuSeparator class="my-1.5" />
            <ContextMenuItem onSelect={() => props.actions.remove(items())}>
              {count() === 1 ? "Remove from canvas" : `Remove ${count()} items from canvas`}
              <ContextMenuShortcut>⌫</ContextMenuShortcut>
            </ContextMenuItem>
          </Show>
        </ContextMenuContent>
      </ContextMenuPortal>
    </ContextMenu>
  );
}
