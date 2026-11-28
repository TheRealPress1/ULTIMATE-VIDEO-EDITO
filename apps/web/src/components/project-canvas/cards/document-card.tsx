/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A document or any other file: its first page from Quick Look when main
// has one (a PDF, a Pages file), else a tile with its type, as the chat's
// attachments show one. A double-click opens it in its app, through main's
// allowlist (anything that is not a document is shown in Finder instead).

import { Show, createMemo } from "solid-js";

import { fileType } from "@/agent-chat/attachments";
import { displayName } from "@/project-canvas/canvas-card-data";

import { createFileStatus, createPreview, unavailableLabel, useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";

export function DocumentCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const path = createMemo(() => env.resolve(props.item.path));
  const may = () => env.access.mayTouch(id(), path());
  const status = createFileStatus(env, id, path);
  const unavailable = () => unavailableLabel(status());
  const preview = createPreview(env, () => (may() && env.onScreen(props.item) && !unavailable() ? { path: path() } : null), () => props.item.w * env.settledZoom());
  const type = () => fileType(displayName(props.item).includes(".") ? displayName(props.item) : props.item.path);

  return (
    <Show
      when={preview()}
      fallback={
        <div class="cutroom-plan-tile">
          <div class="cutroom-plan-tile-glyph">{type()}</div>
          <div>
            <div class="cutroom-plan-tile-name">{displayName(props.item)}</div>
            <div class="cutroom-plan-tile-meta">{unavailable() ?? (may() ? "Double-click to open" : "Click to show the preview")}</div>
          </div>
        </div>
      }
    >
      {(url) => (
        <div class="cutroom-plan-doc">
          <div class="cutroom-plan-doc-page">
            <img src={url()} alt="" draggable={false} />
          </div>
          <div class="cutroom-plan-doc-foot">
            <span>{type()}</span>
            <span>{displayName(props.item)}</span>
          </div>
        </div>
      )}
    </Show>
  );
}
