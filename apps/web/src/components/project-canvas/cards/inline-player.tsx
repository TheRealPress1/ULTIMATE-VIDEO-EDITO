/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A card playing inline: the file read through the desktop's file handle
// into a blob URL (it streams and seeks without a copy), a <video> or
// <audio> on it for as long as the card is the one playing, and only its
// moment played (in to out). The page keeps one of these at a time (the
// view's `playing`), so the canvas never holds more than one decoder.

import { createSignal, onCleanup, onMount } from "solid-js";

import { ElectronFileHandle } from "@/lib/electron-file-handle";
import { playRange } from "@/project-canvas/canvas-card-data";

import { useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";

/** How often the playing time is told to the view (for the agent's context), at most. */
const TIME_REPORT_MS = 250;

export type PlayerState = { time: number; playing: boolean; duration?: number };

export function InlinePlayer(props: {
  item: CanvasFileItem;
  path: string;
  kind: "video" | "audio";
  onState: (state: PlayerState) => void;
  onFailed: (reason: "unreadable" | "undecodable") => void;
}) {
  const env = useCardEnv();
  const id = props.item.id;
  const [src, setSrc] = createSignal<string>();
  let element: HTMLMediaElement | undefined;
  let url: string | undefined;
  let alive = true;
  let reported = 0;

  const range = () => playRange(props.item, element && Number.isFinite(element.duration) ? element.duration : undefined);
  const report = (force = false) => {
    if (!element) return;
    props.onState({ time: element.currentTime, playing: !element.paused, duration: Number.isFinite(element.duration) ? element.duration : undefined });
    const now = performance.now();
    if (force || now - reported > TIME_REPORT_MS) {
      reported = now;
      if (env.view.playing()?.id === id) env.view.setPlaying({ id, time: element.currentTime });
    }
  };

  const play = () => {
    if (!element) return;
    const { start, end } = range();
    if (element.currentTime < start - 0.05 || element.currentTime >= end - 0.02) element.currentTime = start;
    element.play().catch(() => {});
  };

  onMount(() => {
    new ElectronFileHandle(props.path)
      .getFile()
      .then((file) => {
        if (!alive) return;
        url = URL.createObjectURL(file);
        setSrc(url);
      })
      .catch(() => alive && props.onFailed("unreadable"));

    env.players.set(id, {
      toggle: () => {
        if (!element) return;
        if (element.paused) play();
        else element.pause();
      },
      seek: (time) => {
        if (!element) return;
        const { start, end } = range();
        element.currentTime = Math.min(Math.max(time, start), end);
        report(true);
        if (element.paused) play();
      },
    });
  });

  onCleanup(() => {
    alive = false;
    if (env.players.get(id)) env.players.delete(id);
    element?.pause();
    if (url) URL.revokeObjectURL(url);
  });

  const attach = (node: HTMLMediaElement) => {
    element = node;
  };

  const events = {
    onLoadedMetadata: () => {
      if (!element) return;
      const asked = env.view.playing()?.id === id ? env.view.playing()!.time : range().start;
      const { start, end } = range();
      element.currentTime = Math.min(Math.max(asked, start), end);
      play();
    },
    onTimeUpdate: () => {
      if (!element) return;
      // The moment's out point ends it, as the file's end would.
      if (element.currentTime >= range().end - 0.02 && !element.paused) {
        element.pause();
        element.currentTime = range().start;
      }
      report();
    },
    onPlay: () => report(true),
    onPause: () => report(true),
    onError: () => alive && props.onFailed("undecodable"),
  };

  return props.kind === "video" ? (
    <video ref={attach} src={src()} playsinline preload="auto" {...events} />
  ) : (
    <audio ref={attach} src={src()} preload="auto" {...events} />
  );
}
