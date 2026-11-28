/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Home is canvas first: where the app starts, it opens the Canvas of the
// project used last. Whether it should, and which project that is, given the
// app's project records (most recently opened first) and a lookup that says
// whether a record's folder is still a project.

/** Route state a page passes when it sends the user Home because the project it was asked for is gone. */
export type HomeState = { missing?: string } | undefined;

/**
 * What Home does on arrival. It opens the last project's Canvas only where
 * the app starts (its first visit in this window), on plain Home (not a
 * dashboard view such as ?dashboard=billing), and not when it was sent here
 * because a project is missing: then it says so instead of quietly opening
 * another one.
 */
export function homeAction(input: { first: boolean; view?: unknown; state?: HomeState | null }): { open: boolean; missing: boolean } {
  const missing = typeof input.state?.missing === "string";
  return { open: input.first && input.view === undefined && !missing, missing };
}

/** How many recent projects Home tries before showing its start screen: each try reads a folder. */
export const HOME_TRIES = 3;

/**
 * The first of `records` that still resolves, trying at most `tries` of
 * them in order; null when none does (no projects yet, or the recent ones
 * were moved or deleted), and Home shows its start screen instead. A record
 * whose lookup throws counts as gone, so one broken folder never blocks Home.
 */
export async function pickHomeProject<R, P>(records: readonly R[], resolve: (record: R) => Promise<P | null>, tries = HOME_TRIES): Promise<P | null> {
  for (const record of records.slice(0, Math.max(0, tries))) {
    try {
      const project = await resolve(record);
      if (project) return project;
    } catch {
      // Gone or unreadable: the next one.
    }
  }
  return null;
}
