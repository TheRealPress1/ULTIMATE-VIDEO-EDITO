/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// When a Canvas card may touch its file: stat it, make its thumbnail, probe
// its duration. Reading a file in Desktop, Documents, Downloads, iCloud
// Drive or on another drive can make macOS ask for permission, and a canvas
// that opens with forty such cards must not raise a prompt nobody asked for.
// So a restored card stays quiet (its name and kind, no preview) unless:
// - it was added in this session (the user, or an agent, just put it there,
//   and adding it already read it),
// - the user has done something with the card (selected it, played it), or
// - the user has started using the page (the canvas may be restored at
//   launch, with nobody there yet) and its path is somewhere macOS never
//   asks about (mayAskPermission, the Media tab's rule), or in a place the
//   Media tab already asked about.
// The same first input lets link cards fetch their stored preview image:
// nothing goes to the network while the page only mounts.
//
// Also the small caches the cards share so forty cards make a handful of
// requests: file status in batches, and one probe per file.

import { createSignal } from "solid-js";

import { mayAskPermission } from "@/components/sidebar-left/media-browser-data";

import type { BrowserPlace } from "@/components/sidebar-left/media-browser-data";
import type { CanvasFileStatus } from "@desktop/canvas-types";

export type FileAccessFacts = {
  /** The Media tab's places (favourites and drives); null until they are known, when nothing counts as quiet. */
  places: readonly BrowserPlace[] | null;
  /** The places whose permission note the Media tab has shown (its "mediaBrowser.permissionNotes"): asked already. */
  seen: readonly string[];
};

const inside = (path: string, root: string) => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/**
 * Whether reading `path` cannot raise a macOS permission prompt by itself:
 * an absolute path, places known, and either outside every protected place
 * or inside one the Media tab has already asked about.
 */
export function isQuietPath(path: string, facts: FileAccessFacts): boolean {
  if (!path.startsWith("/") || !facts.places) return false;
  if (!mayAskPermission(path, facts.places)) return true;
  return facts.seen.some((place) => inside(path, place));
}

export type FileAccess = {
  /** Whether the card `id`, showing the file at `path` (absolute), may read it now. Reactive. */
  mayTouch(id: string, path: string): boolean;
  /** Whether card `id` may fetch its stored web preview now. Reactive. */
  mayFetch(id: string): boolean;
  /** Lets card `id` read its file from now on: it was added this session, or the user interacted with it. */
  grant(id: string): void;
  isGranted(id: string): boolean;
  /** The user's first input on the page (a press, a key, a wheel, the pointer moving over it). */
  activate(): void;
  active(): boolean;
};

export function createFileAccess(facts: () => FileAccessFacts): FileAccess {
  const [granted, setGranted] = createSignal<ReadonlySet<string>>(new Set());
  const [active, setActive] = createSignal(false);
  return {
    mayTouch: (id, path) => granted().has(id) || (active() && isQuietPath(path, facts())),
    mayFetch: (id) => granted().has(id) || active(),
    grant(id) {
      if (granted().has(id)) return;
      setGranted((current) => new Set([...current, id]));
    },
    isGranted: (id) => granted().has(id),
    activate() {
      if (!active()) setActive(true);
    },
    active,
  };
}

/**
 * The ids of a canvas the session restored, against which "added this
 * session" is told: everything on the canvas when it first became ready.
 * Returns whether `id` is new, i.e. not among those.
 */
export function createSessionIds(): { remember(ids: Iterable<string>): void; ready(): boolean; isNew(id: string): boolean } {
  let restored: Set<string> | null = null;
  return {
    remember(ids) {
      if (!restored) restored = new Set(ids);
    },
    ready: () => restored !== null,
    isNew: (id) => restored !== null && !restored.has(id),
  };
}

// ---------------------------------------------------------------------------
// Shared caches

/**
 * Remembers one answer per key, asking `load` once however many cards ask
 * at once; failures are not remembered, so a later ask tries again. Keeps
 * the `max` most recently asked keys.
 */
export function createAsyncCache<V>(load: (key: string) => Promise<V>, max = 500) {
  const entries = new Map<string, Promise<V>>();
  const settled = new Map<string, V>();
  const touch = (key: string, value: Promise<V>) => {
    entries.delete(key);
    entries.set(key, value);
    while (entries.size > max) {
      const oldest = entries.keys().next().value as string;
      entries.delete(oldest);
      settled.delete(oldest);
    }
  };
  return {
    get(key: string): Promise<V> {
      const known = entries.get(key);
      if (known) {
        touch(key, known);
        return known;
      }
      const pending = load(key).then(
        (value) => {
          if (entries.get(key) === pending) settled.set(key, value);
          return value;
        },
        (error: unknown) => {
          if (entries.get(key) === pending) entries.delete(key);
          throw error;
        },
      );
      touch(key, pending);
      return pending;
    },
    /** The answer already in, without asking. */
    peek: (key: string): V | undefined => settled.get(key),
    invalidate(key: string) {
      entries.delete(key);
      settled.delete(key);
    },
  };
}

export type StatusFetch = (paths: string[]) => Promise<CanvasFileStatus[]>;

/** The status of a path main could not answer for: nothing is known, so nothing is claimed. */
const unknownStatus = (path: string): CanvasFileStatus => ({ path, exists: true, cloud: false });

/**
 * File status for cards, asked in batches: the paths cards ask for within
 * one tick go to main as one CANVAS_FILE_STATUS. A failed batch answers
 * "nothing known" (a card then shows itself as if present) and is asked
 * again next time.
 */
export function createStatusBatcher(fetch: StatusFetch, schedule: (run: () => void) => void = (run) => setTimeout(run, 16)) {
  let queue = new Map<string, { resolve: (status: CanvasFileStatus) => void }[]>();
  let scheduled = false;

  const run = async () => {
    scheduled = false;
    const batch = queue;
    queue = new Map();
    const paths = [...batch.keys()];
    if (!paths.length) return;
    let answers: CanvasFileStatus[] = [];
    let failed = false;
    try {
      answers = await fetch(paths);
    } catch {
      failed = true;
    }
    const byPath = new Map(answers.map((answer) => [answer.path, answer]));
    paths.forEach((path, index) => {
      const status = byPath.get(path) ?? answers[index] ?? unknownStatus(path);
      if (failed) cache.invalidate(path);
      for (const waiter of batch.get(path) ?? []) waiter.resolve(status);
    });
  };

  const cache = createAsyncCache<CanvasFileStatus>(
    (path) =>
      new Promise((resolve) => {
        const waiters = queue.get(path) ?? [];
        waiters.push({ resolve });
        queue.set(path, waiters);
        if (!scheduled) {
          scheduled = true;
          schedule(() => void run());
        }
      }),
    2000,
  );
  return cache;
}
