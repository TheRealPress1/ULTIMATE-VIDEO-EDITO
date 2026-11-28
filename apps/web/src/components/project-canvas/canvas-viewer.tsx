/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The large viewer: a video or audio card's file on black over the canvas,
// with an editor's transport. J/K/L shuttle, ←/→ step a frame, Space plays,
// I and O mark, and "Add moment" puts a card for the marked range (a
// subclip) beside the one it came from. Esc closes. The surface hands it
// the keys while it is open, through `register`, so the page keeps one key
// listener.

import { Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";

import { Icon } from "@/components/ui/icon";
import { ElectronFileHandle } from "@/lib/electron-file-handle";
import { displayName, momentItem, normalizeMarks, rangeLabel, timecode } from "@/project-canvas/canvas-card-data";
import { nextShuttleRate, viewerKeyAction } from "@/project-canvas/canvas-input-data";

import { createProbe, useCardEnv } from "./cards/card-context";
import { openInApp } from "./cards/video-card";

import type { CanvasFileItem } from "@diffusionstudio/dapi";
import type { Marks } from "@/project-canvas/canvas-card-data";
import type { ViewerKeyAction } from "@/project-canvas/canvas-input-data";

export type ViewerHandle = { key(event: KeyboardEvent): boolean };

/** How often the viewer's time is told to the view (the agent's context), at most. */
const TIME_REPORT_MS = 250;

export function CanvasViewer(props: { id: string; time?: number; onClose: () => void; register: (handle: ViewerHandle | null) => void }) {
  const env = useCardEnv();
  // One viewer per opening: what it shows is fixed when it opens.
  const id = untrack(() => props.id);
  const startAt = untrack(() => props.time);
  const item = createMemo(() => {
    const found = env.session.item(id);
    return found?.type === "file" ? (found as CanvasFileItem) : undefined;
  });
  const path = createMemo(() => env.resolve(item()?.path ?? ""));
  const isAudio = () => item()?.kind === "audio";
  const details = createProbe(env, path, () => true);
  const fps = () => details()?.frameRate ?? 30;

  const [src, setSrc] = createSignal<string>();
  const [failed, setFailed] = createSignal<"unreadable" | "undecodable" | null>(null);
  const [time, setTime] = createSignal(0);
  const [duration, setDuration] = createSignal<number>();
  const [rate, setRate] = createSignal(0);
  const [marks, setMarks] = createSignal<Marks>(untrack(() => ({ in: item()?.in, out: item()?.out })));
  const [added, setAdded] = createSignal(false);
  let element: HTMLMediaElement | undefined;
  let url: string | undefined;
  let alive = true;
  let frame: number | undefined;
  let reversing: number | undefined;
  let reported = 0;
  let addedTimer: ReturnType<typeof setTimeout> | undefined;

  // The card left the canvas (removed, undone): nothing to show.
  createEffect(() => {
    if (!item()) props.onClose();
  });

  const report = () => {
    const now = performance.now();
    if (now - reported < TIME_REPORT_MS) return;
    reported = now;
    env.view.setPlaying({ id, time: element?.currentTime ?? 0 });
  };

  // The time display follows every frame while playing, not timeupdate's four a second.
  const tick = () => {
    frame = undefined;
    if (!element) return;
    setTime(element.currentTime);
    report();
    if (!element.paused || reversing !== undefined) frame = requestAnimationFrame(tick);
  };
  const follow = () => {
    if (frame === undefined) frame = requestAnimationFrame(tick);
  };

  const stopReverse = () => {
    if (reversing !== undefined) cancelAnimationFrame(reversing);
    reversing = undefined;
  };

  /** Plays backwards at `speed` (a negative rate): the element cannot, so the viewer steps it. */
  const playReverse = (speed: number) => {
    stopReverse();
    element?.pause();
    let last = performance.now();
    const step = (now: number) => {
      if (!element) return;
      const next = Math.max(0, element.currentTime + ((now - last) / 1000) * speed);
      last = now;
      element.currentTime = next;
      if (next <= 0) {
        stopReverse();
        setRate(0);
        return;
      }
      reversing = requestAnimationFrame(step);
    };
    reversing = requestAnimationFrame(step);
    follow();
  };

  const seek = (seconds: number) => {
    if (!element) return;
    const end = duration() ?? element.duration;
    element.currentTime = Math.min(Math.max(0, seconds), Number.isFinite(end) ? end : seconds);
    setTime(element.currentTime);
  };

  const stop = () => {
    stopReverse();
    setRate(0);
    element?.pause();
  };

  const shuttle = (direction: 1 | -1) => {
    if (!element) return;
    const next = nextShuttleRate(rate(), direction);
    setRate(next);
    if (next > 0) {
      stopReverse();
      element.playbackRate = next;
      void element.play().catch(() => {});
      follow();
    } else playReverse(next);
  };

  const toggle = () => (rate() !== 0 ? stop() : shuttle(1));

  const mark = (which: "in" | "out") => {
    const now = time();
    setMarks((current) => {
      const next = { ...current, [which]: now };
      // A mark past the other one starts the range over from it.
      if (next.in !== undefined && next.out !== undefined && next.out <= next.in) delete next[which === "in" ? "out" : "in"];
      return next;
    });
  };

  const range = () => normalizeMarks(marks(), duration());
  const canAdd = () => range().in !== undefined || range().out !== undefined;

  const addMoment = () => {
    const source = item();
    if (!source) return;
    const made = momentItem(env.session.canvas(), source, marks(), duration());
    if (!made) return;
    const [id] = env.session.add([made], "Add moment");
    env.access.grant(id);
    setAdded(true);
    clearTimeout(addedTimer);
    addedTimer = setTimeout(() => setAdded(false), 1600);
  };

  const run = (action: ViewerKeyAction) => {
    switch (action.type) {
      case "toggle": return toggle();
      case "shuttle": return shuttle(action.direction);
      case "stop": return stop();
      case "step":
        stop();
        return seek(time() + action.frames / fps());
      case "seek": return seek(time() + action.seconds);
      case "start": return seek(range().in ?? 0);
      case "end": return seek(range().out ?? duration() ?? 0);
      case "mark-in": return mark("in");
      case "mark-out": return mark("out");
      case "clear-marks": return setMarks({});
      case "close": return props.onClose();
    }
  };

  onMount(() => {
    props.register({
      key(event) {
        const action = viewerKeyAction(event);
        if (!action) return false;
        run(action);
        return true;
      },
    });
    new ElectronFileHandle(path())
      .getFile()
      .then((file) => {
        if (!alive) return;
        url = URL.createObjectURL(file);
        setSrc(url);
      })
      .catch(() => alive && setFailed("unreadable"));
  });

  onCleanup(() => {
    alive = false;
    props.register(null);
    stopReverse();
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(addedTimer);
    element?.pause();
    if (url) URL.revokeObjectURL(url);
    if (env.view.playing()?.id === id) env.view.setPlaying(null);
  });

  const media = {
    ref: (node: HTMLMediaElement) => (element = node),
    onLoadedMetadata: () => {
      if (!element) return;
      if (Number.isFinite(element.duration)) setDuration(element.duration);
      seek(startAt ?? item()?.in ?? 0);
      shuttle(1);
    },
    onPlay: follow,
    onPause: () => {
      if (reversing === undefined && rate() > 0) setRate(0);
      if (element) setTime(element.currentTime);
    },
    onEnded: () => setRate(0),
    onSeeked: () => element && setTime(element.currentTime),
    onError: () => alive && setFailed("undecodable"),
  };

  const fraction = (seconds: number | undefined) => {
    const total = duration();
    return seconds === undefined || !total ? 0 : Math.min(1, Math.max(0, seconds / total));
  };

  let bar!: HTMLDivElement;
  const scrubTo = (event: PointerEvent) => {
    const box = bar.getBoundingClientRect();
    const total = duration();
    if (!total) return;
    seek(((event.clientX - box.left) / Math.max(1, box.width)) * total);
  };

  return (
    <div class="cutroom-plan-viewer" data-canvas-chrome role="dialog" aria-label={`Viewer: ${item() ? displayName(item()!) : ""}`}>
      <div class="cutroom-plan-viewer-head">
        <strong>{item() ? displayName(item()!) : ""}</strong>
        <span>{item() ? rangeLabel(item()!) ?? (isAudio() ? "Audio" : "Video") : ""}</span>
        <div />
        <span class="cutroom-plan-viewer-hint">Space play · J K L shuttle · ← → frame · I O mark · Esc close</span>
        <button type="button" class="cutroom-topnav-item cutroom-topnav-icon" aria-label="Close the viewer" onClick={() => props.onClose()}>
          <Icon name="close-remove" />
        </button>
      </div>

      <div class="cutroom-plan-viewer-stage">
        <Show
          when={!failed()}
          fallback={
            <div class="cutroom-plan-failed" style={{ background: "transparent" }}>
              <span>{failed() === "undecodable" ? "This file doesn't play here." : "This file couldn't be read."}</span>
              <button type="button" onClick={() => void openInApp(path())}>
                <Icon name="external-link" class="size-4" />
                Open in QuickTime
              </button>
            </div>
          }
        >
          <Show
            when={!isAudio()}
            fallback={
              <div class="cutroom-plan-viewer-audio">
                <Icon name="audio" />
                <span>{item() ? displayName(item()!) : ""}</span>
                <audio {...media} src={src()} preload="auto" />
              </div>
            }
          >
            <video {...media} src={src()} playsinline preload="auto" onClick={toggle} />
          </Show>
        </Show>
      </div>

      <div class="cutroom-monitor-bar">
        <div
          ref={bar}
          class="cutroom-scrub"
          onPointerDown={(event) => {
            stop();
            bar.setPointerCapture(event.pointerId);
            scrubTo(event);
          }}
          onPointerMove={(event) => {
            if (bar.hasPointerCapture(event.pointerId)) scrubTo(event);
          }}
        >
          <Show when={range().in !== undefined || range().out !== undefined}>
            <div
              class="cutroom-plan-viewer-marks"
              style={{ left: `${fraction(range().in ?? 0) * 100}%`, width: `${(fraction(range().out ?? duration()) - fraction(range().in ?? 0)) * 100}%` }}
            />
          </Show>
          <div class="cutroom-scrub-fill" style={{ width: `${fraction(time()) * 100}%` }} />
          <Show when={range().in !== undefined}>
            <div class="cutroom-plan-viewer-mark" style={{ left: `${fraction(range().in) * 100}%` }} />
          </Show>
          <Show when={range().out !== undefined}>
            <div class="cutroom-plan-viewer-mark" style={{ left: `${fraction(range().out) * 100}%` }} />
          </Show>
          <div class="cutroom-scrub-head" style={{ left: `${fraction(time()) * 100}%` }} />
        </div>
        <div class="cutroom-plan-viewer-row">
          <div class="cutroom-monitor-time">
            <span class="cutroom-timecode">{timecode(time(), fps())}</span>
            <span class="cutroom-monitor-fit">{duration() ? timecode(duration()!, fps()) : ""}</span>
            <Show when={rate() !== 0 && rate() !== 1}>
              <span class="cutroom-monitor-fit">{rate() < 0 ? `◀ ${-rate()}×` : `${rate()}×`}</span>
            </Show>
          </div>
          <div class="cutroom-transport">
            <button type="button" aria-label="Go to in" title="Go to in (↑)" onClick={() => run({ type: "start" })}>
              <Icon name="timeline.go-to-start" />
            </button>
            <button type="button" aria-label="Previous frame" title="Previous frame (←)" onClick={() => run({ type: "step", frames: -1 })}>
              <Icon name="timeline.previous-frame" />
            </button>
            <button type="button" class="is-play" aria-label={rate() !== 0 ? "Pause" : "Play"} title="Play (Space)" onClick={toggle}>
              <Icon name={rate() !== 0 ? "pause" : "play"} />
            </button>
            <button type="button" aria-label="Next frame" title="Next frame (→)" onClick={() => run({ type: "step", frames: 1 })}>
              <Icon name="timeline.next-frame" />
            </button>
            <button type="button" aria-label="Go to out" title="Go to out (↓)" onClick={() => run({ type: "end" })}>
              <Icon name="timeline.go-to-end" />
            </button>
          </div>
          <div>
            <button type="button" class="cutroom-plan-button" title="Mark in (I)" onClick={() => mark("in")}>
              Mark in
            </button>
            <button type="button" class="cutroom-plan-button" title="Mark out (O)" onClick={() => mark("out")}>
              Mark out
            </button>
            <button type="button" class="cutroom-plan-button is-primary" disabled={!canAdd()} onClick={addMoment}>
              {added() ? "Moment added" : "Add moment"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
