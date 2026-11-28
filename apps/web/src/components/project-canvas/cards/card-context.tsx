/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What every Canvas card shares, from the surface that draws them: the
// session and view, the preview and status caches, the file access rule,
// where the camera is, and the few actions a card starts (open the viewer,
// play, take its picture's proportions). Plus the hooks cards build on, so
// each card asks for exactly what it shows and only when it may.

import { createContext, createEffect, createSignal, onCleanup, useContext } from "solid-js";

import { widthBucket } from "@/project-canvas/canvas-thumbnail-cache";

import type { Accessor } from "solid-js";
import type { CanvasFileStatus } from "@desktop/canvas-types";
import type { MediaDetails, MediaProbe } from "@desktop/main-channels";
import type { CanvasItem, CanvasRect } from "@diffusionstudio/dapi";
import type { ThumbnailCache, ThumbnailSource } from "@/project-canvas/canvas-thumbnail-cache";
import type { FileAccess } from "@/project-canvas/file-access";
import type { CanvasSession, CanvasView } from "@/project-canvas/types";

/** A card playing inline, as the surface's Space and the scrub bar drive it. */
export type MediaPlayer = { toggle(): void; seek(time: number): void };

type AsyncCache<V> = { get(key: string): Promise<V>; peek(key: string): V | undefined };

export type CardEnv = {
  session: CanvasSession;
  view: CanvasView;
  thumbnails: ThumbnailCache;
  statuses: AsyncCache<CanvasFileStatus>;
  probes: AsyncCache<MediaProbe>;
  access: FileAccess;
  /** A stored path made absolute against the project; "" while the folder is unknown and the path relative. */
  resolve(path: string): string;
  /** The zoom once the camera rests, for preview widths (a pinch must not ask for every width on the way). */
  settledZoom(): number;
  /** Whether a rect is on screen or about to be, once the camera rests. */
  onScreen(rect: CanvasRect): boolean;
  /** Whether the card is in the latest agent step, for the glow. */
  glowing(id: string): boolean;
  /** Whether the card is the one item selected (it shows its resize handles). */
  isSingle(id: string): boolean;
  /** The item the large viewer shows, or null. */
  viewing(): string | null;
  openViewer(id: string, time?: number): void;
  /** Opens an item as a double-click does: plays, edits, opens in its app or the browser. */
  openItem(item: CanvasItem): void;
  /** Inline players by card id, while mounted. */
  players: Map<string, MediaPlayer>;
  /** A card's picture loaded with these proportions (width ÷ height); a card added from this page takes them once. */
  takeAspect(id: string, aspect: number): void;
  /** Ends editing a note: an empty note made a moment ago goes again. */
  finishNote(id: string, text: string, height: number): void;
};

const CardEnvContext = createContext<CardEnv>();

export const CardEnvProvider = CardEnvContext.Provider;

export function useCardEnv(): CardEnv {
  const env = useContext(CardEnvContext);
  if (!env) throw new Error("A Canvas card must be drawn inside CanvasSurface");
  return env;
}

/**
 * The preview of `source` at about `cssWidth` CSS pixels on screen: shown
 * at once from what is cached (a smaller one while a sharper one loads),
 * held while shown so the cache never revokes it under the card. Null
 * while `source` is null (the card may not read its file, or is off screen)
 * and when there is no preview.
 */
export function createPreview(env: CardEnv, source: () => ThumbnailSource | null, cssWidth: () => number): Accessor<string | null> {
  const [url, setUrl] = createSignal<string | null>(null);
  let release = () => {};
  const show = (next: string | null) => {
    if (next === url()) return;
    release();
    release = next ? env.thumbnails.hold(next) : () => {};
    setUrl(next);
  };
  createEffect(() => {
    const subject = source();
    // Let go off screen: every card is drawn, so a board of hundreds would
    // otherwise hold every preview it ever showed and fill the cache. Back
    // on screen, a preview still cached shows again at once.
    if (!subject) {
      show(null);
      return;
    }
    const width = widthBucket(cssWidth(), window.devicePixelRatio || 1);
    const best = env.thumbnails.best(subject, width);
    if (best?.url) show(best.url);
    if (best && best.width >= width) return;
    let alive = true;
    void env.thumbnails.load(subject, width).then((next) => {
      if (alive && next) show(next);
    });
    onCleanup(() => (alive = false));
  });
  onCleanup(() => release());
  return url;
}

/** The status of a card's file (missing, in iCloud), once the card may read it. */
export function createFileStatus(env: CardEnv, id: () => string, path: () => string): Accessor<CanvasFileStatus | undefined> {
  const [status, setStatus] = createSignal<CanvasFileStatus>();
  createEffect(() => {
    const absolute = path();
    if (!absolute.startsWith("/") || !env.access.mayTouch(id(), absolute)) return;
    const known = env.statuses.peek(absolute);
    if (known) {
      setStatus(known);
      return;
    }
    let alive = true;
    void env.statuses.get(absolute).then((answer) => alive && setStatus(answer));
    onCleanup(() => (alive = false));
  });
  return status;
}

/** A media file's details (duration, frame rate), once `when` says the card may probe it. */
export function createProbe(env: CardEnv, path: () => string, when: () => boolean): Accessor<MediaDetails | undefined> {
  const [details, setDetails] = createSignal<MediaDetails>();
  createEffect(() => {
    const absolute = path();
    if (!absolute.startsWith("/") || !when()) return;
    const known = env.probes.peek(absolute);
    if (known) {
      if (known.status === "ok") setDetails(known.details);
      return;
    }
    let alive = true;
    env.probes.get(absolute).then(
      (probe) => alive && probe.status === "ok" && setDetails(probe.details),
      () => {},
    );
    onCleanup(() => (alive = false));
  });
  return details;
}

/** "Missing" or "In iCloud" for a card whose file cannot be shown, else null. */
export function unavailableLabel(status: CanvasFileStatus | undefined): string | null {
  if (!status) return null;
  if (!status.exists) return "Missing";
  if (status.cloud) return "In iCloud";
  return null;
}
