/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the CANVAS_* channels carry between the Canvas page and main (see
// main-channels.ts). Types only, so the web app imports them without main.
// The canvas itself travels as text: main checks it with parseCanvas but
// never rewrites it, and the digests below are of exactly those bytes.

import type { Site } from "./platform-url";

/**
 * A file as main read it: its text and the sha1 (hex) of its bytes, both
 * null when it is not there. The digest is the `base` of the next write.
 */
export type CanvasFileRead = { text: string | null; digest: string | null };

/**
 * A compare-and-swap write of canvas.json or brief.md.
 * - "ok": written (or already holding exactly that text). `digest` is the
 *   new base; null when nothing was written because the file was absent and
 *   the text empty (an empty canvas is never written to a folder that had
 *   none), so the base stays "absent".
 * - "conflict": the file is not what `base` said (changed, created or
 *   removed since). Nothing was written; `text`/`digest` are what is there
 *   now, to merge with and retry.
 */
export type CanvasWriteResult =
  | { status: "ok"; digest: string | null }
  | { status: "conflict"; text: string | null; digest: string | null };

/** `base`: the digest the text was made from, or null for "the file must not exist yet". */
export type CanvasWriteRequest = { dir: string; text: string; base: string | null };

/** A pasted or dropped image, saved into `<dir>/canvas-files/` (outside `assets/`, which the library prunes). */
export type CanvasSaveImageRequest = { dir: string; data: Uint8Array; ext: string };

/** Where the image was saved: absolute, for a file card's path. */
export type CanvasSaveImageResult = { path: string };

/** A card's preview, of a local file or of a web image (a link's preview image), at about `width` CSS pixels × DPR. */
export type CanvasThumbnailRequest = { path: string; width: number } | { url: string; width: number };

/** Image bytes for a blob URL; null when there is no preview (cloud-only, unreadable, refused). */
export type CanvasThumbnail = { data: Uint8Array; mime: string } | null;

/** What a web page says about itself, for a link card. Empty when the page gave nothing or could not be fetched. */
export type CanvasLinkPreview = {
  title?: string;
  site?: string;
  description?: string;
  /** An http(s) preview image (og:image, a video still). */
  image?: string;
  /** The video platform the link is on, when it is one (youtube, vimeo, instagram…). */
  platform?: Site;
};

/** How main opened a card's file: in its app (documents and media), or by showing it in Finder (anything else). */
export type CanvasOpenFileResult = { action: "opened" | "revealed" };

/**
 * One path's state for a card, from a stat that never reads the file:
 * `cloud` when its bytes are still in iCloud or OneDrive (reading it would
 * download it), `directory` for a folder. `size`/`mtimeMs` only when it exists.
 */
export type CanvasFileStatus = {
  path: string;
  exists: boolean;
  cloud: boolean;
  directory?: boolean;
  size?: number;
  mtimeMs?: number;
};
