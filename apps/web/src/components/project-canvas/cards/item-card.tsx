/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The card for any item but a section (those draw on their own layer,
// behind): a note, a link, or a file by its kind, with brief.md as the
// Brief.

import { Match, Switch } from "solid-js";

import { displayName, isBriefItem } from "@/project-canvas/canvas-card-data";

import { AudioCard } from "./audio-card";
import { BriefCard } from "./brief-card";
import { useCardEnv } from "./card-context";
import { CardFrame } from "./card-frame";
import { DocumentCard } from "./document-card";
import { FolderCard } from "./folder-card";
import { ImageCard } from "./image-card";
import { LinkCard } from "./link-card";
import { NoteCard } from "./note-card";
import { VideoCard } from "./video-card";

import type { CanvasFileItem, CanvasItem } from "@diffusionstudio/dapi";

function FileCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  return (
    <CardFrame item={props.item} label={displayName(props.item)}>
      <Switch fallback={<DocumentCard item={props.item} />}>
        <Match when={isBriefItem(props.item, env.session.dir())}>
          <BriefCard item={props.item} />
        </Match>
        <Match when={props.item.kind === "video"}>
          <VideoCard item={props.item} />
        </Match>
        <Match when={props.item.kind === "image"}>
          <ImageCard item={props.item} />
        </Match>
        <Match when={props.item.kind === "audio"}>
          <AudioCard item={props.item} />
        </Match>
        <Match when={props.item.kind === "folder"}>
          <FolderCard item={props.item} />
        </Match>
      </Switch>
    </CardFrame>
  );
}

export function ItemCard(props: { item: CanvasItem }) {
  return (
    <Switch>
      <Match when={props.item.type === "note" && props.item}>{(note) => <NoteCard item={note()} />}</Match>
      <Match when={props.item.type === "link" && props.item}>{(link) => <LinkCard item={link()} />}</Match>
      <Match when={props.item.type === "file" && props.item}>{(file) => <FileCard item={file()} />}</Match>
    </Switch>
  );
}
