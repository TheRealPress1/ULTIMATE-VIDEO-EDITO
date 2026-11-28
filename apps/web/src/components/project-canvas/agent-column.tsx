/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas page's left column, laid out as the editor's: the chat at the
// same width and place, with the Media tab under it (collapsible), so the
// same conversation stays on the same side and clips can be dragged from
// the Media tab onto the canvas. What the agent is told about the canvas
// with each message, and what an empty chat suggests, is agent-column-data.ts.

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";

import { ChatPanel } from "@/agent-chat";
import { activeChatId, chatState, draft, draftKey, setDraftText } from "@/agent-chat/store";
import { MediaBrowser } from "@/components/sidebar-left/media-browser";
import { Icon } from "@/components/ui/icon";
import { MIN_PROJECT_PANEL_HEIGHT, useLayout } from "@/context/layout";
import { useProject } from "@/context/project";
import { store } from "@/init";
import { createStoredSignal } from "@/lib/store";

import { buildTurnContext, chooseSuggestions } from "./agent-column-data";

import type { CanvasItem } from "@diffusionstudio/dapi";
import type { CanvasSession, CanvasView } from "@/project-canvas/types";

// The editor's left column: 360 px to start, 280 to 560, never squeezing the page under 600.
const DEFAULT_WIDTH = 360;
const MIN_WIDTH = 280;
const MAX_WIDTH = 560;
/** The Media header, all the panel keeps while it is collapsed. */
const MEDIA_HEADER_HEIGHT = 36;

const readWidth = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, value)) : DEFAULT_WIDTH;

const [agentWidth, setAgentWidth] = createStoredSignal(store.define<number>("projectCanvas.agentWidth", DEFAULT_WIDTH, readWidth));
// Closed to start: an open Media tab reads the folder it last showed, and
// the Canvas reads no folder the user has not asked for.
const [mediaOpen, setMediaOpen] = createStoredSignal(store.define<boolean>("projectCanvas.mediaOpen", false, (value) => value === true));

export function AgentColumn(props: { session: CanvasSession; view: CanvasView }) {
  const project = useProject();
  const { projectPanelHeight, setProjectPanelHeight } = useLayout();
  const [resizingWidth, setResizingWidth] = createSignal(false);
  const [resizingMedia, setResizingMedia] = createSignal(false);
  // Mounted on first open and kept, so the folder and selection survive a collapse.
  const [mediaMounted, setMediaMounted] = createSignal(mediaOpen());
  let column: HTMLElement | undefined;

  const selected = createMemo<CanvasItem[]>(() => {
    const items: CanvasItem[] = [];
    for (const id of props.view.selection()) {
      const item = props.session.item(id);
      if (item) items.push(item);
    }
    return items;
  });

  const playing = () => {
    const current = props.view.playing();
    const item = current ? props.session.item(current.id) : undefined;
    return current && item ? { item, time: current.time } : null;
  };

  const turnContext = () =>
    buildTurnContext({
      projectName: project.name(),
      projectDir: project.dir(),
      items: props.session.canvas().items,
      selected: selected(),
      playing: playing(),
    });

  // Suggestions belong to a fresh chat with nothing typed or on its way.
  const newDraft = () => draftKey(project.id(), null);
  const showSuggestions = () =>
    activeChatId(project.id()) === null && !chatState.sending[newDraft()] && draft(newDraft()).text.trim() === "" && draft(newDraft()).attachments.length === 0;
  const suggestions = createMemo(() => chooseSuggestions(props.session.canvas().items, selected()));

  const suggest = (prompt: string) => {
    setDraftText(newDraft(), prompt);
    const composer = column?.querySelector<HTMLTextAreaElement>("[data-chat-composer]");
    if (!composer) return;
    composer.focus();
    composer.setSelectionRange(prompt.length, prompt.length);
  };

  let stopResize: (() => void) | undefined;
  onCleanup(() => stopResize?.());
  const drag = (event: PointerEvent, onMove: (next: PointerEvent) => void, setResizing: (value: boolean) => void) => {
    event.preventDefault();
    stopResize?.();
    setResizing(true);
    const stop = () => {
      setResizing(false);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
      stopResize = undefined;
    };
    stopResize = stop;
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
  };

  const handleWidthResize = (event: PointerEvent) => {
    const start = event.clientX;
    const width = agentWidth();
    drag(event, (next) => {
      const maximum = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 600));
      setAgentWidth(Math.round(Math.max(MIN_WIDTH, Math.min(maximum, width + next.clientX - start))));
    }, setResizingWidth);
  };

  // The divider over the Media tab: dragging it up gives the tab more of the column.
  const handleMediaResize = (event: PointerEvent) => {
    const start = event.clientY;
    const height = projectPanelHeight();
    drag(event, (next) => {
      const maximum = Math.max(MIN_PROJECT_PANEL_HEIGHT, (column?.clientHeight ?? 0) - 220);
      setProjectPanelHeight(Math.round(Math.max(MIN_PROJECT_PANEL_HEIGHT, Math.min(maximum, height - (next.clientY - start)))));
    }, setResizingMedia);
  };

  const toggleMedia = () => {
    if (!mediaOpen()) setMediaMounted(true);
    setMediaOpen(!mediaOpen());
  };

  return (
    <>
      <section ref={column} class="cutroom-conversation cutroom-canvas-agent" aria-label="Project conversation" style={{ width: `${agentWidth()}px` }}>
        <div class="cutroom-panel cutroom-panel-agent">
          <ChatPanel turnContext={turnContext} />
          <Show when={showSuggestions()}>
            <div class="cutroom-canvas-suggestions">
              <p>Ask about this canvas</p>
              <For each={suggestions()}>
                {(suggestion) => (
                  <button type="button" onClick={() => suggest(suggestion.prompt)}>
                    {suggestion.label}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <Show when={mediaOpen()}>
          <div
            role="separator"
            aria-label="Resize media panel"
            aria-orientation="horizontal"
            class="cutroom-row-resizer"
            classList={{ "is-resizing": resizingMedia() }}
            onPointerDown={handleMediaResize}
          />
        </Show>
        <div
          class="cutroom-panel cutroom-panel-project cutroom-canvas-media"
          style={{ height: `${mediaOpen() ? projectPanelHeight() : MEDIA_HEADER_HEIGHT}px` }}
        >
          <button type="button" class="cutroom-canvas-media-head" aria-expanded={mediaOpen()} onClick={toggleMedia}>
            <span>Media</span>
            <Icon name={mediaOpen() ? "chevron-down" : "chevron-right"} class="size-3" />
          </button>
          <Show when={mediaMounted()}>
            <div class="cutroom-canvas-media-body" classList={{ "is-hidden": !mediaOpen() }}>
              <MediaBrowser />
            </div>
          </Show>
        </div>
      </section>
      <div
        role="separator"
        aria-label="Resize conversation"
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={agentWidth()}
        tabIndex={0}
        class="cutroom-column-resizer"
        classList={{ "is-resizing": resizingWidth() }}
        onPointerDown={handleWidthResize}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          setAgentWidth(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, agentWidth() + (event.key === "ArrowRight" ? 16 : -16))));
        }}
      />
    </>
  );
}
