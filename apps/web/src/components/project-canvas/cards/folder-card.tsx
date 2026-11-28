/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A folder: a tile with its name; a double-click shows it in Finder. Its
// contents are never listed (a folder card is a pointer, not an import).

import { Show, createMemo } from "solid-js";

import { Icon } from "@/components/ui/icon";
import { displayName } from "@/project-canvas/canvas-card-data";

import { createFileStatus, unavailableLabel, useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";

export function FolderCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const path = createMemo(() => env.resolve(props.item.path));
  const status = createFileStatus(env, id, path);
  const parent = () => {
    const parts = path().replace(/\/+$/, "").split("/");
    return parts.length > 2 ? parts[parts.length - 2] : "";
  };
  return (
    <div class="cutroom-plan-tile">
      <div class="cutroom-plan-tile-glyph is-folder"><Icon name="navigation.folder" /></div>
      <div>
        <div class="cutroom-plan-tile-name">{displayName(props.item)}</div>
        <div class="cutroom-plan-tile-meta">
          <Show when={unavailableLabel(status())} fallback={parent() ? `Folder in ${parent()}` : "Folder"}>
            {(label) => label()}
          </Show>
        </div>
      </div>
    </div>
  );
}
