/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas's agent: a small button in the canvas's corner that opens the
// project's chat as a floating panel over the board, so the canvas keeps the
// whole width until the user asks for help (the owner: "canvas first, no chat
// box"). The panel also holds the Media tab, for dragging clips from disk onto
// the board. What the agent is told with each message, the empty chat's
// suggestions and the button's label are agent-buddy-data.ts.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { useLocation } from "@solidjs/router";

import { ChatPanel } from "@/agent-chat";
import { HeaderActions } from "@/agent-chat/header-actions";
import { activeChatId, chatState, draft, draftKey, setActiveChat, setDraftText, summaryOf } from "@/agent-chat/store";
import { CutroomMark } from "@/components/cutroom-mark";
import { MediaBrowser } from "@/components/sidebar-left/media-browser";
import { Icon } from "@/components/ui/icon";
import { useProject } from "@/context/project";
import { store } from "@/init";
import { createStoredSignal } from "@/lib/store";

import { buddyLabel, buildTurnContext, chooseSuggestions, isBuddyToggle } from "./agent-buddy-data";

import type { CanvasItem } from "@diffusionstudio/dapi";
import type { CanvasSession, CanvasView } from "@/project-canvas/types";

type BuddyTab = "agent" | "media";

// 400 px to start, 320 to 640, never wider than the canvas leaves room for.
const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 320;
const MAX_WIDTH = 640;

const readWidth = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, value)) : DEFAULT_WIDTH;

// Closed to start: the canvas comes first. Remembered across projects.
const [open, setOpen] = createStoredSignal(store.define<boolean>("projectCanvas.buddyOpen", false, (value) => value === true));
const [tab, setTab] = createStoredSignal(store.define<BuddyTab>("projectCanvas.buddyTab", "agent", (value) => (value === "media" ? "media" : "agent")));
const [width, setWidth] = createStoredSignal(store.define<number>("projectCanvas.buddyWidth", DEFAULT_WIDTH, readWidth));

/** Opens the buddy on its chat and puts the cursor in the message box (the card menu's "Ask the agent"). */
export function openBuddyChat(): void {
  setTab("agent");
  setOpen(true);
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".cutroom-buddy [data-chat-composer]")?.focus());
}

/** Route state that opens the buddy on a new chat when the page comes up (the Chats menu's New conversation). */
export type BuddyRouteState = { askAgent?: boolean } | undefined;

export function AgentBuddy(props: { session: CanvasSession; view: CanvasView }) {
  const project = useProject();
  const location = useLocation<BuddyRouteState>();
  // Each side is mounted the first time it is shown and then kept, so a
  // transcript's scroll, a Media folder and a half-typed message survive closing.
  const [chatMounted, setChatMounted] = createSignal(open() && tab() === "agent");
  const [mediaMounted, setMediaMounted] = createSignal(open() && tab() === "media");
  const [unread, setUnread] = createSignal(false);
  const [resizing, setResizing] = createSignal(false);
  let panel: HTMLElement | undefined;

  createEffect(() => {
    if (!open()) return;
    if (tab() === "agent") setChatMounted(true);
    else setMediaMounted(true);
    setUnread(false);
  });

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

  // What the chat is doing, for the button while the panel is closed.
  const status = () => summaryOf(project.id(), activeChatId(project.id()))?.status ?? "idle";
  createEffect(on(status, (now, before) => {
    // A reply (or a question) that arrived while the panel was closed.
    if (before === "running" && now !== "running" && !(open() && tab() === "agent")) setUnread(true);
  }));

  // Suggestions belong to a fresh chat with nothing typed or on its way.
  const newDraft = () => draftKey(project.id(), null);
  const showSuggestions = () =>
    activeChatId(project.id()) === null && !chatState.sending[newDraft()] && draft(newDraft()).text.trim() === "" && draft(newDraft()).attachments.length === 0;
  const suggestions = createMemo(() => chooseSuggestions(props.session.canvas().items, selected()));

  const composer = () => panel?.querySelector<HTMLTextAreaElement>("[data-chat-composer]") ?? null;
  const suggest = (prompt: string) => {
    setDraftText(newDraft(), prompt);
    const field = composer();
    if (!field) return;
    field.focus();
    field.setSelectionRange(prompt.length, prompt.length);
  };

  const show = (next: BuddyTab) => {
    setTab(next);
    setOpen(true);
    if (next === "agent") requestAnimationFrame(() => composer()?.focus());
  };

  createEffect(() => {
    if (location.state?.askAgent) show("agent");
  });

  // ⌘L opens the chat and puts the cursor in it, and closes it from there.
  // Escape closes the panel from anywhere in it, the message box included
  // (which has no Escape of its own; what was typed stays as the draft), but
  // not from other text fields, such as a question's answer.
  const onKeyDown = (event: KeyboardEvent) => {
    if (isBuddyToggle(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (open() && tab() === "agent" && panel?.contains(document.activeElement)) setOpen(false);
      else show("agent");
      return;
    }
    if (event.key !== "Escape" || !open() || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (!target || !panel?.contains(target)) return;
    const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable;
    if (field && !target.matches("[data-chat-composer]")) return;
    event.preventDefault();
    setOpen(false);
  };
  window.addEventListener("keydown", onKeyDown, true);
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));

  // The panel's left edge widens it into the canvas.
  let stopResize: (() => void) | undefined;
  onCleanup(() => stopResize?.());
  const handleResize = (event: PointerEvent) => {
    event.preventDefault();
    stopResize?.();
    setResizing(true);
    const start = event.clientX;
    const from = width();
    const move = (next: PointerEvent) => {
      // The wrapper spans the canvas (less its margins), so it is the room there is.
      const room = panel?.parentElement?.clientWidth ?? window.innerWidth;
      setWidth(Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, room, from + start - next.clientX))));
    };
    const stop = () => {
      setResizing(false);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
      stopResize = undefined;
    };
    stopResize = stop;
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
  };

  const label = () => buddyLabel(selected().length);

  return (
    <div class="cutroom-buddy" data-canvas-chrome>
      <Show when={!open()}>
        <button
          type="button"
          class="cutroom-buddy-launcher"
          classList={{ "is-running": status() === "running", "is-waiting": status() === "waiting", "has-unread": unread() }}
          title="Ask the agent about this canvas (⌘L)"
          aria-label={label()}
          onClick={() => show("agent")}
        >
          <CutroomMark class="cutroom-buddy-mark" />
          <span>{label()}</span>
          <i class="cutroom-buddy-dot" aria-hidden="true" />
        </button>
      </Show>
      <section
        ref={panel}
        class="cutroom-buddy-panel"
        classList={{ "is-open": open(), "is-resizing": resizing() }}
        style={{ width: `${width()}px` }}
        aria-label="Agent"
        aria-hidden={!open()}
      >
        <div role="separator" aria-label="Resize the agent panel" aria-orientation="vertical" class="cutroom-buddy-resizer" onPointerDown={handleResize} />
        <header class="cutroom-buddy-head">
          <div role="tablist" aria-label="Agent panel">
            <button type="button" role="tab" aria-selected={tab() === "agent"} classList={{ "is-active": tab() === "agent" }} onClick={() => show("agent")}>
              Agent
            </button>
            <button type="button" role="tab" aria-selected={tab() === "media"} classList={{ "is-active": tab() === "media" }} onClick={() => show("media")}>
              Media
            </button>
          </div>
          {/* The chat's own header strip is hidden in here (shell.css); its history and new-chat buttons move up. */}
          <Show when={tab() === "agent"}>
            <HeaderActions
              projectId={project.id()}
              chatId={activeChatId(project.id())}
              onNewChat={() => setActiveChat(project.id(), null)}
              onOpenChat={(id) => setActiveChat(project.id(), id)}
            />
          </Show>
          <button type="button" class="cutroom-buddy-close" aria-label="Close the agent panel" title="Close (Esc)" onClick={() => setOpen(false)}>
            <Icon name="close-remove-small" class="size-4" />
          </button>
        </header>
        <Show when={chatMounted()}>
          <div class="cutroom-conversation cutroom-buddy-body" classList={{ "is-hidden": tab() !== "agent" }}>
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
          </div>
        </Show>
        <Show when={mediaMounted()}>
          <div class="cutroom-buddy-body cutroom-canvas-media-body" classList={{ "is-hidden": tab() !== "media" }}>
            <MediaBrowser />
          </div>
        </Show>
      </section>
    </div>
  );
}
