/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A video card: its poster (main's Quick Look still, cached), name and
// duration, a moment's range on a badge, a scrub line on hover (a click
// plays from there), inline play in place, and the large viewer on a
// double-click. A clip Chromium cannot decode (ProRes RAW, BRAW, R3D…)
// offers QuickTime instead; a missing or cloud-only file says so and is
// never read.

import { Show, createMemo, createSignal } from "solid-js";
import { toast } from "somoto";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { Icon } from "@/components/ui/icon";
import { mainBridge } from "@/lib/ipc";
import { clock, displayName, playRange, rangeLabel } from "@/project-canvas/canvas-card-data";

import { createFileStatus, createPreview, createProbe, unavailableLabel, useCardEnv } from "./card-context";
import { InlinePlayer } from "./inline-player";

import type { CanvasFileItem } from "@diffusionstudio/dapi";
import type { PlayerState } from "./inline-player";

/** Opens a card's file in its own app (QuickTime for a clip), through main's allowlist. */
export async function openInApp(path: string): Promise<void> {
  try {
    const result = await mainBridge.call(MAIN_CHANNELS.CANVAS_OPEN_FILE, { path });
    if (result.action === "revealed") toast("Shown in Finder", { description: "This kind of file is not opened from the canvas." });
  } catch (error) {
    toast.error("Could not open the file", { description: error instanceof Error ? error.message : String(error) });
  }
}

export function VideoCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const path = createMemo(() => env.resolve(props.item.path));
  const may = () => env.access.mayTouch(id(), path());
  const status = createFileStatus(env, id, path);
  const unavailable = () => unavailableLabel(status());
  const visible = () => env.onScreen(props.item);
  const poster = createPreview(env, () => (may() && visible() && !unavailable() ? { path: path() } : null), () => props.item.w * env.settledZoom());
  const details = createProbe(env, path, () => may() && visible() && !unavailable());
  const active = () => env.view.playing()?.id === id() && env.viewing() !== id();
  const [state, setState] = createSignal<PlayerState>({ time: 0, playing: false });
  const [failed, setFailed] = createSignal<"unreadable" | "undecodable" | null>(null);
  const [hover, setHover] = createSignal<number | null>(null);

  const duration = () => details()?.duration ?? state().duration;
  const range = () => playRange(props.item, duration());
  const progress = () => {
    const { start, end } = range();
    return active() && Number.isFinite(end) && end > start ? Math.min(1, Math.max(0, (state().time - start) / (end - start))) : 0;
  };
  const meta = () => {
    if (active()) return clock(state().time);
    const { start, end } = range();
    return Number.isFinite(end) ? clock(end - start) : "";
  };

  const play = (time?: number) => {
    setFailed(null);
    const player = env.players.get(id());
    if (active() && player) {
      if (time === undefined) player.toggle();
      else player.seek(time);
      return;
    }
    env.view.setPlaying({ id: id(), time: time ?? range().start });
  };

  const timeAt = (event: MouseEvent) => {
    const bar = event.currentTarget as HTMLElement;
    const box = bar.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(1, box.width)));
    const { start, end } = range();
    return Number.isFinite(end) ? start + fraction * (end - start) : null;
  };

  return (
    <div class="cutroom-plan-media">
      <Show
        when={poster()}
        fallback={
          <div class="cutroom-plan-poster-blank">
            <Icon name="video" />
            <Show when={!may() && !unavailable()}>
              <span>Click to show the preview</span>
            </Show>
          </div>
        }
      >
        {(url) => (
          <img
            src={url()}
            alt=""
            draggable={false}
            onLoad={(event) => env.takeAspect(id(), event.currentTarget.naturalWidth / Math.max(1, event.currentTarget.naturalHeight))}
          />
        )}
      </Show>

      <Show when={active() && !unavailable() && !failed()}>
        <div class="cutroom-plan-media" style={{ background: "transparent" }}>
          <InlinePlayer item={props.item} path={path()} kind="video" onState={setState} onFailed={setFailed} />
        </div>
      </Show>

      <Show when={rangeLabel(props.item)}>{(label) => <span class="cutroom-plan-badge">{label()}</span>}</Show>
      <Show when={unavailable()}>{(label) => <span class="cutroom-plan-state" classList={{ "is-missing": label() === "Missing" }}>{label()}</span>}</Show>

      <div class="cutroom-plan-caption">
        <span class="cutroom-plan-caption-name">{displayName(props.item)}</span>
        <span class="cutroom-plan-caption-meta">{meta()}</span>
      </div>

      <Show when={!unavailable()}>
        <button
          type="button"
          class="cutroom-plan-play"
          classList={{ "is-shown": active() && !state().playing }}
          data-canvas-interactive
          aria-label={active() && state().playing ? "Pause" : "Play"}
          onClick={() => play()}
        >
          <Icon name={active() && state().playing ? "pause" : "play"} />
        </button>
        <div
          class="cutroom-plan-scrub"
          classList={{ "is-shown": active() }}
          data-canvas-interactive
          onPointerMove={(event) => setHover(timeAt(event))}
          onPointerLeave={() => setHover(null)}
          onClick={(event) => {
            const time = timeAt(event);
            if (time !== null) play(time);
          }}
        >
          <div class="cutroom-plan-scrub-fill" style={{ width: `${progress() * 100}%` }} />
          <Show when={hover() !== null && Number.isFinite(range().end)}>
            {(() => {
              const left = () => `${((hover()! - range().start) / Math.max(0.001, range().end - range().start)) * 100}%`;
              return (
                <>
                  <div class="cutroom-plan-scrub-hover" style={{ left: left() }} />
                  <span class="cutroom-plan-scrub-time" style={{ left: left() }}>{clock(hover()!)}</span>
                </>
              );
            })()}
          </Show>
        </div>
      </Show>

      <Show when={failed()}>
        {(reason) => (
          <div class="cutroom-plan-failed">
            <span>{reason() === "undecodable" ? "This clip doesn't play here." : "This clip couldn't be read."}</span>
            <button type="button" data-canvas-interactive onClick={() => void openInApp(path())}>
              <Icon name="external-link" class="size-4" />
              Open in QuickTime
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}
