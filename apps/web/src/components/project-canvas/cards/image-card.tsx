/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A picture card: main's preview of the file at the card's on-screen width
// (Quick Look reads HEIC, RAW and PSD, which Chromium cannot), the card
// keeping the picture's proportions. A missing or cloud-only file says so.

import { Show, createMemo } from "solid-js";

import { Icon } from "@/components/ui/icon";
import { displayName } from "@/project-canvas/canvas-card-data";

import { createFileStatus, createPreview, unavailableLabel, useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";

export function ImageCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  // A pasted picture the session has not saved yet is a blob: URL of its own (the browser lab, no main).
  const inMemory = () => props.item.path.startsWith("blob:");
  const path = createMemo(() => (inMemory() ? "" : env.resolve(props.item.path)));
  const may = () => env.access.mayTouch(id(), path());
  const status = createFileStatus(env, id, path);
  const unavailable = () => unavailableLabel(status());
  const preview = createPreview(
    env,
    () => (!inMemory() && may() && env.onScreen(props.item) && !unavailable() ? { path: path() } : null),
    () => props.item.w * env.settledZoom(),
  );
  const src = () => (inMemory() ? props.item.path : preview());

  return (
    <div class="cutroom-plan-media">
      <Show
        when={src()}
        fallback={
          <div class="cutroom-plan-tile" style={{ background: "#171717" }}>
            <div class="cutroom-plan-tile-glyph"><Icon name="image" /></div>
            <div>
              <div class="cutroom-plan-tile-name">{displayName(props.item)}</div>
              <Show when={!may() && !unavailable() && !inMemory()}>
                <div class="cutroom-plan-tile-hint">Click to show the preview</div>
              </Show>
            </div>
          </div>
        }
      >
        {(url) => (
          <img
            src={url()}
            alt={displayName(props.item)}
            draggable={false}
            onLoad={(event) => env.takeAspect(id(), event.currentTarget.naturalWidth / Math.max(1, event.currentTarget.naturalHeight))}
          />
        )}
      </Show>
      <Show when={unavailable()}>{(label) => <span class="cutroom-plan-state" classList={{ "is-missing": label() === "Missing" }}>{label()}</span>}</Show>
    </div>
  );
}
