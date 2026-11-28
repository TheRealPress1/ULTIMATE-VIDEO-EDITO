/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An audio card: a tile with a play button, the name, the length (or a
// moment's range) and a progress line; it plays inline, its moment only.

import { Show, createMemo, createSignal } from "solid-js";

import { Icon } from "@/components/ui/icon";
import { clock, displayName, playRange, rangeLabel } from "@/project-canvas/canvas-card-data";

import { createFileStatus, createProbe, unavailableLabel, useCardEnv } from "./card-context";
import { InlinePlayer } from "./inline-player";
import { openInApp } from "./video-card";

import type { CanvasFileItem } from "@diffusionstudio/dapi";
import type { PlayerState } from "./inline-player";

export function AudioCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const path = createMemo(() => env.resolve(props.item.path));
  const may = () => env.access.mayTouch(id(), path());
  const status = createFileStatus(env, id, path);
  const unavailable = () => unavailableLabel(status());
  const details = createProbe(env, path, () => may() && env.onScreen(props.item) && !unavailable());
  const active = () => env.view.playing()?.id === id() && env.viewing() !== id();
  const [state, setState] = createSignal<PlayerState>({ time: 0, playing: false });
  const [failed, setFailed] = createSignal(false);

  const range = () => playRange(props.item, details()?.duration ?? state().duration);
  const progress = () => {
    const { start, end } = range();
    return active() && Number.isFinite(end) && end > start ? Math.min(1, Math.max(0, (state().time - start) / (end - start))) : 0;
  };
  const meta = () => {
    const label = rangeLabel(props.item);
    if (active()) return clock(state().time);
    if (label) return label;
    const { start, end } = range();
    return Number.isFinite(end) ? clock(end - start) : "Audio";
  };

  const toggle = () => {
    setFailed(false);
    const player = env.players.get(id());
    if (active() && player) player.toggle();
    else env.view.setPlaying({ id: id(), time: range().start });
  };

  return (
    <div class="cutroom-plan-audio">
      <button
        type="button"
        class="cutroom-plan-audio-play"
        data-canvas-interactive
        disabled={!!unavailable()}
        aria-label={active() && state().playing ? "Pause" : "Play"}
        onClick={toggle}
      >
        <Icon name={active() && state().playing ? "pause" : "play"} />
      </button>
      <div class="cutroom-plan-audio-text">
        <div class="cutroom-plan-tile-name" style={{ "-webkit-line-clamp": "1" }}>{displayName(props.item)}</div>
        <div class="cutroom-plan-tile-meta">
          {unavailable() ?? (failed() ? "Doesn't play here" : meta())}
          <Show when={failed()}>
            {" · "}
            <button type="button" data-canvas-interactive class="underline" onClick={() => void openInApp(path())}>
              Open
            </button>
          </Show>
        </div>
        <div class="cutroom-plan-audio-line"><div style={{ width: `${progress() * 100}%` }} /></div>
      </div>
      <Show when={active() && !unavailable() && !failed()}>
        <InlinePlayer item={props.item} path={path()} kind="audio" onState={setState} onFailed={() => setFailed(true)} />
      </Show>
    </div>
  );
}
