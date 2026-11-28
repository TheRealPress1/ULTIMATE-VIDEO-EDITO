/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas cards' previews in this window: blob URLs of what
// CANVAS_THUMBNAIL answers (main makes and caches the images on disk; this
// only keeps the decoded few the page shows). A card asks at its on-screen
// width × devicePixelRatio, rounded up to main's widths, so zooming in asks
// for a sharper one while the smaller one stays up. One request per preview
// at a time however many cards ask; the least recently used URLs are
// revoked past a cap, except those a card is showing.

import type { CanvasThumbnail, CanvasThumbnailRequest } from "@desktop/canvas-types";

/** The widths main makes previews at (canvas-thumbnails.ts). */
export const THUMBNAIL_WIDTHS = [128, 300, 600, 1200] as const;

/** The width to ask for a preview drawn `cssWidth` CSS pixels wide on a `dpr` screen: the smallest that is sharp enough. */
export function widthBucket(cssWidth: number, dpr = 1): number {
  const needed = cssWidth * (Number.isFinite(dpr) && dpr > 0 ? dpr : 1);
  if (!Number.isFinite(needed) || needed <= 0) return THUMBNAIL_WIDTHS[0];
  return THUMBNAIL_WIDTHS.find((width) => width >= needed) ?? THUMBNAIL_WIDTHS[THUMBNAIL_WIDTHS.length - 1];
}

/** A preview's subject: a local file (absolute path) or a web image (a link card's preview). */
export type ThumbnailSource = { path: string } | { url: string };

const sourceKey = (source: ThumbnailSource) => ("path" in source ? `p:${source.path}` : `u:${source.url}`);

export type ThumbnailCacheDeps = {
  fetch: (request: CanvasThumbnailRequest) => Promise<CanvasThumbnail>;
  createUrl: (blob: Blob) => string;
  revokeUrl: (url: string) => void;
  /** How many previews to keep; default 160. Held ones are kept beyond it. */
  capacity?: number;
};

type Entry = { source: string; width: number; url: string | null; holds: number };

export type ThumbnailCache = ReturnType<typeof createThumbnailCache>;

export function createThumbnailCache(deps: ThumbnailCacheDeps) {
  const capacity = Math.max(1, deps.capacity ?? 160);
  // Insertion order is recency: a use moves an entry to the end.
  const entries = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<string | null>>();
  // Invalidated while a card still showed them: revoked when let go.
  const retired = new Map<string, Entry>();
  // Bumped by clear (all) and invalidate (one source), so an answer that
  // arrives after either is dropped rather than stored.
  let generation = 0;
  const sourceGenerations = new Map<string, number>();
  const stamp = (subject: string) => `${generation}:${sourceGenerations.get(subject) ?? 0}`;

  const keyOf = (source: string, width: number) => `${source}@${width}`;

  const use = (key: string, entry: Entry) => {
    entries.delete(key);
    entries.set(key, entry);
  };

  // `keep` is the preview load is handing to a card: not held yet, but
  // revoking it would give the card a dead URL. With every other one held,
  // the cache runs over its cap until a card lets one go.
  const evict = (keep?: string) => {
    if (entries.size <= capacity) return;
    for (const [key, entry] of entries) {
      if (entries.size <= capacity) break;
      if (entry.holds > 0 || key === keep) continue;
      entries.delete(key);
      if (entry.url) deps.revokeUrl(entry.url);
    }
  };

  const findByUrl = (url: string): Entry | undefined => {
    for (const entry of entries.values()) if (entry.url === url) return entry;
    for (const entry of retired.values()) if (entry.url === url) return entry;
    return undefined;
  };

  return {
    /**
     * The preview of `source` at `width` (a THUMBNAIL_WIDTHS bucket), fetched
     * when it is not here yet; null when there is none (cloud-only,
     * unreadable, refused, or main could not be asked). A "none" is kept
     * like a preview, so a card that has none does not ask again and again.
     */
    load(source: ThumbnailSource, width: number): Promise<string | null> {
      const subject = sourceKey(source);
      const key = keyOf(subject, width);
      const known = entries.get(key);
      if (known) {
        use(key, known);
        return Promise.resolve(known.url);
      }
      const pending = inFlight.get(key);
      if (pending) return pending;

      const started = stamp(subject);
      const request: CanvasThumbnailRequest = "path" in source ? { path: source.path, width } : { url: source.url, width };
      const promise = deps
        .fetch(request)
        .catch(() => null)
        .then((thumbnail) => {
          inFlight.delete(key);
          // Cleared or invalidated meanwhile: the answer is for what was.
          if (started !== stamp(subject)) return null;
          const url = thumbnail && thumbnail.data.byteLength ? deps.createUrl(new Blob([thumbnail.data as BlobPart], { type: thumbnail.mime })) : null;
          use(key, { source: subject, width, url, holds: 0 });
          evict(key);
          return url;
        });
      inFlight.set(key, promise);
      return promise;
    },

    /**
     * The best preview of `source` already here for `width`, among main's
     * widths: the smallest one at least that wide, else the widest smaller
     * one (to show while a sharper one loads). Undefined when none is here;
     * a kept "none" is null.
     */
    best(source: ThumbnailSource, width: number): { url: string | null; width: number } | undefined {
      const subject = sourceKey(source);
      // Four widths to look at (main's), whatever the cache holds.
      let below: Entry | undefined;
      for (const candidate of THUMBNAIL_WIDTHS) {
        const entry = entries.get(keyOf(subject, candidate));
        if (!entry) continue;
        if (candidate >= width) return { url: entry.url, width: candidate };
        if (entry.url) below = entry;
      }
      return below ? { url: below.url, width: below.width } : undefined;
    },

    /** Keeps `url` from being revoked while a card shows it; call what it returns when it no longer does. */
    hold(url: string): () => void {
      const entry = findByUrl(url);
      if (!entry) return () => {};
      entry.holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.holds--;
        if (entry.holds > 0) return;
        for (const [key, old] of retired) {
          if (old !== entry) continue;
          retired.delete(key);
          if (old.url) deps.revokeUrl(old.url);
        }
        evict();
      };
    },

    /** Forgets every preview of `source` (its file changed); a card showing one keeps it until it lets go. */
    invalidate(source: ThumbnailSource) {
      const subject = sourceKey(source);
      for (const [key, entry] of [...entries]) {
        if (entry.source !== subject) continue;
        entries.delete(key);
        if (entry.holds > 0) retired.set(`${key}#${stamp(subject)}`, entry);
        else if (entry.url) deps.revokeUrl(entry.url);
      }
      for (const key of [...inFlight.keys()]) if (key.startsWith(`${subject}@`)) inFlight.delete(key);
      sourceGenerations.set(subject, (sourceGenerations.get(subject) ?? 0) + 1);
    },

    /** Revokes everything: the page is leaving. */
    clear() {
      generation++;
      for (const entry of [...entries.values(), ...retired.values()]) if (entry.url) deps.revokeUrl(entry.url);
      entries.clear();
      retired.clear();
      inFlight.clear();
    },

    /** How many previews are kept (for tests and the debugger). */
    size: () => entries.size,
  };
}
