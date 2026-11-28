/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The cards' preview hook on the reactive build of Solid
// (vitest.solid.config.ts), so its effect really follows the card going off
// screen and back; the cache under it is the real one.

import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createThumbnailCache } from "@/project-canvas/canvas-thumbnail-cache";

import { createPreview } from "./card-context";

import type { CardEnv } from "./card-context";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.unstubAllGlobals());

describe("createPreview", () => {
  it("lets go of its preview off screen, so the cache can make room for the cards on screen", async () => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const revoked: string[] = [];
    let next = 0;
    const thumbnails = createThumbnailCache({
      capacity: 1,
      fetch: async () => ({ data: new Uint8Array([1]), mime: "image/jpeg" }),
      createUrl: () => `blob:${++next}`,
      revokeUrl: (url) => void revoked.push(url),
    });
    const env = { thumbnails } as unknown as CardEnv;
    const [onScreen, setOnScreen] = createSignal(true);
    const { url, dispose } = createRoot((dispose) => ({
      url: createPreview(env, () => (onScreen() ? { path: "/a.mov" } : null), () => 100),
      dispose,
    }));

    await settle();
    expect(url()).toBe("blob:1");
    setOnScreen(false);
    expect(url()).toBeNull();
    // Another card's preview, past a cap of one: the card off screen no longer holds its own, so that one goes.
    await thumbnails.load({ path: "/b.mov" }, 128);
    expect(revoked).toEqual(["blob:1"]);

    setOnScreen(true);
    await settle();
    expect(url()).toBe("blob:3");
    expect(revoked).not.toContain("blob:3");
    dispose();
  });
});
