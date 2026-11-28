/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas's floating toolbar, bottom centre, in the timeline tool
// strip's look: Select (V), Hand (H), Note (N), Section (S), a link field,
// Add files, Show brief when brief.md has no card yet, Fit, and the zoom.

import { For, Show, createSignal } from "solid-js";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { zoomLabel } from "@/project-canvas/canvas-camera";

import type { JSX } from "solid-js";
import type { CanvasTool, CanvasView } from "@/project-canvas/types";

export type ZoomCommand = "in" | "out" | "reset" | "fit" | "fit-selection";

/** A sticky note, on the icons' 25 px grid. */
const NoteGlyph = () => (
  <svg viewBox="0 0 25 25" fill="none" class="size-[25px]">
    <path d="M6.5 7.5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v7l-4 4h-7a1 1 0 0 1-1-1z" stroke="currentColor" stroke-linejoin="round" />
    <path d="M14.5 18.5v-3a1 1 0 0 1 1-1h3M9.5 10.5h6M9.5 13h3.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

/** A section: an area with its title strip. */
const SectionGlyph = () => (
  <svg viewBox="0 0 25 25" fill="none" class="size-[25px]">
    <rect x="5.5" y="6.5" width="14" height="12" rx="2" stroke="currentColor" stroke-dasharray="2 1.5" />
    <path d="M8.5 9.5h4" stroke="currentColor" stroke-linecap="round" />
  </svg>
);

/** A link: two rings of a chain. */
const LinkGlyph = () => (
  <svg viewBox="0 0 25 25" fill="none" class="size-[25px]">
    <path d="M11.5 13.5a3 3 0 0 0 4.24 0l2.5-2.5a3 3 0 0 0-4.24-4.24l-1 1M13.5 11.5a3 3 0 0 0-4.24 0l-2.5 2.5a3 3 0 0 0 4.24 4.24l1-1" stroke="currentColor" stroke-linecap="round" />
  </svg>
);

const TOOLS: Array<{ tool: CanvasTool; label: string; key: string; icon: () => JSX.Element }> = [
  { tool: "select", label: "Select", key: "V", icon: () => <Icon name="move" /> },
  { tool: "hand", label: "Hand", key: "H", icon: () => <Icon name="hand" /> },
  { tool: "note", label: "Note", key: "N", icon: NoteGlyph },
  { tool: "section", label: "Section", key: "S", icon: SectionGlyph },
];

function ToolButton(props: { label: string; shortcut?: string; active?: boolean; onClick: () => void; children: JSX.Element }) {
  return (
    <Tooltip>
      <TooltipTrigger
        as="button"
        type="button"
        class="cutroom-timeline-tool"
        classList={{ "is-active": !!props.active }}
        aria-label={props.label}
        aria-pressed={props.active === undefined ? undefined : props.active}
        onClick={props.onClick}
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent shortcut={props.shortcut}>{props.label}</TooltipContent>
    </Tooltip>
  );
}

export function CanvasToolbar(props: {
  view: CanvasView;
  onZoom: (command: ZoomCommand) => void;
  /** Adds the files a picker chose (absolute paths). */
  onAddFiles: (files: File[]) => void;
  /** Adds a link card; false when the address is not a safe web address. */
  onAddLink: (url: string) => Promise<boolean>;
  showBrief: boolean;
  onShowBrief: () => void;
  hasSelection: boolean;
}) {
  let picker!: HTMLInputElement;
  const [linkOpen, setLinkOpen] = createSignal(false);
  const [address, setAddress] = createSignal("");
  const [error, setError] = createSignal(false);

  const submitLink = async (event: SubmitEvent) => {
    event.preventDefault();
    const url = address().trim();
    if (!url) return;
    const ok = await props.onAddLink(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    if (!ok) {
      setError(true);
      return;
    }
    setAddress("");
    setError(false);
    setLinkOpen(false);
  };

  return (
    <div class="cutroom-plan-toolbar" data-canvas-chrome role="toolbar" aria-label="Canvas tools">
      <For each={TOOLS}>
        {(entry) => (
          <ToolButton label={entry.label} shortcut={entry.key} active={props.view.tool() === entry.tool} onClick={() => props.view.setTool(entry.tool)}>
            {entry.icon()}
          </ToolButton>
        )}
      </For>
      <div class="cutroom-plan-toolbar-rule" />
      <Popover open={linkOpen()} onOpenChange={(open) => { setLinkOpen(open); setError(false); }} placement="top" gutter={10}>
        <Tooltip>
          <TooltipTrigger<typeof PopoverTrigger>
            as={(triggerProps: object) => (
              <PopoverTrigger {...triggerProps} type="button" class="cutroom-timeline-tool" classList={{ "is-active": linkOpen() }} aria-label="Add a link">
                <LinkGlyph />
              </PopoverTrigger>
            )}
          />
          <TooltipContent>Add a link</TooltipContent>
        </Tooltip>
        <PopoverPortal>
          <PopoverContent class="w-auto rounded-xl p-2">
            <form class="cutroom-plan-link-form" onSubmit={(event) => void submitLink(event)}>
              <input
                type="text"
                inputmode="url"
                placeholder="Paste a web address"
                aria-label="Web address"
                value={address()}
                autofocus
                spellcheck={false}
                onInput={(event) => {
                  setAddress(event.currentTarget.value);
                  setError(false);
                }}
              />
              <Show when={error()} fallback={<p>A YouTube video, a reference, any page. Press Return to add it.</p>}>
                <p class="is-error">That isn't a web address the canvas can open (http or https only).</p>
              </Show>
            </form>
          </PopoverContent>
        </PopoverPortal>
      </Popover>
      <ToolButton label="Add files…" onClick={() => picker.click()}>
        <Icon name="plus-add" />
      </ToolButton>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) props.onAddFiles(files);
        }}
      />
      <Show when={props.showBrief}>
        <button type="button" class="cutroom-plan-toolbar-text" onClick={() => props.onShowBrief()}>
          Show brief
        </button>
      </Show>
      <div class="cutroom-plan-toolbar-rule" />
      <ToolButton label="Zoom to fit" shortcut="⌘1" onClick={() => props.onZoom("fit")}>
        <Icon name="zoom-fit" />
      </ToolButton>
      <DropdownMenu placement="top-end" gutter={10}>
        <DropdownMenuTrigger as="button" type="button" class="cutroom-plan-toolbar-text cutroom-plan-toolbar-zoom" aria-label="Zoom">
          {zoomLabel(props.view.camera().zoom)}
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent class="w-48">
            <DropdownMenuItem onSelect={() => props.onZoom("in")}>
              Zoom in<DropdownMenuShortcut>⌘=</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onZoom("out")}>
              Zoom out<DropdownMenuShortcut>⌘-</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => props.onZoom("reset")}>
              Zoom to 100%<DropdownMenuShortcut>⌘0</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onZoom("fit")}>
              Zoom to fit<DropdownMenuShortcut>⌘1</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!props.hasSelection} onSelect={() => props.onZoom("fit-selection")}>
              Zoom to selection<DropdownMenuShortcut>⌘2</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  );
}
