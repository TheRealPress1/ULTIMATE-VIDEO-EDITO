/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { HOME_TRIES, homeAction, pickHomeProject } from "./canvas-home-data";

describe("pickHomeProject", () => {
  it("opens the most recent project that still resolves", async () => {
    const tried: string[] = [];
    const picked = await pickHomeProject(["a", "b", "c"], async (ref) => {
      tried.push(ref);
      return ref === "a" ? null : { id: ref };
    });
    expect(picked).toEqual({ id: "b" });
    expect(tried).toEqual(["a", "b"]);
  });

  it("treats a lookup that throws as a missing folder", async () => {
    const picked = await pickHomeProject(["a", "b"], async (ref) => {
      if (ref === "a") throw new Error("unreadable");
      return { id: ref };
    });
    expect(picked).toEqual({ id: "b" });
  });

  it("reads at most a few folders, then shows the start screen", async () => {
    const tried: string[] = [];
    const refs = ["a", "b", "c", "d", "e"];
    const picked = await pickHomeProject(refs, async (ref) => {
      tried.push(ref);
      return null;
    });
    expect(picked).toBeNull();
    expect(tried).toEqual(refs.slice(0, HOME_TRIES));
  });

  it("has nothing to open without projects", async () => {
    expect(await pickHomeProject([], async () => ({ id: "x" }))).toBeNull();
  });
});

describe("homeAction", () => {
  it("opens the last canvas only where the app starts", () => {
    expect(homeAction({ first: true })).toEqual({ open: true, missing: false });
    // The Home link or Go to dashboard later on: the board, not a bounce back into the project just left.
    expect(homeAction({ first: false })).toEqual({ open: false, missing: false });
  });

  it("leaves dashboard views alone", () => {
    expect(homeAction({ first: true, view: "billing" }).open).toBe(false);
  });

  it("says a project is missing instead of opening another one", () => {
    expect(homeAction({ first: true, state: { missing: "abc" } })).toEqual({ open: false, missing: true });
  });
});

