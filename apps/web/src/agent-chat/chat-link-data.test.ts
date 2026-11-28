/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { chatLinkTarget, openChatLink } from "./chat-link-data";

import type { ChatLinkDeps } from "./chat-link-data";

function harness(options: { file?: () => Promise<{ action: "opened" | "revealed" }>; external?: () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  const deps: ChatLinkDeps = {
    openFile: (path) => {
      calls.push(`file ${path}`);
      return options.file ? options.file() : Promise.resolve({ action: "opened" });
    },
    openExternal: (url) => {
      calls.push(`external ${url}`);
      return options.external ? options.external() : Promise.resolve();
    },
    toast: Object.assign((message: string, data?: { description?: string }) => void toasts.push(`${message}: ${data?.description}`), {
      error: (message: string, data?: { description?: string }) => void toasts.push(`error ${message}: ${data?.description}`),
    }),
  };
  return { deps, calls, toasts };
}

describe("chat links", () => {
  it("sends a local file to the file opener by its decoded path, and the rest to the browser", () => {
    // How the packaged app (a file: page) resolves an agent's "/Users/…" link.
    expect(chatLinkTarget(new URL("/Users/me/Movies/My%20Proj/draft.mp4", "file:///Applications/Blackout.app/web/index.html").href)).toEqual({
      kind: "file",
      path: "/Users/me/Movies/My Proj/draft.mp4",
    });
    expect(chatLinkTarget("file://localhost/Users/me/a.mov#t=3")).toEqual({ kind: "file", path: "/Users/me/a.mov" });
    expect(chatLinkTarget("https://example.com/a")).toEqual({ kind: "external", url: "https://example.com/a" });
    expect(chatLinkTarget("mailto:a@example.com")).toEqual({ kind: "external", url: "mailto:a@example.com" });
    // Another machine's file, one that does not decode, or no URL at all: for the browser, which refuses it with a reason.
    expect(chatLinkTarget("file://server/share/a.mov").kind).toBe("external");
    expect(chatLinkTarget("file:///Users/me/%E0%A4%A.mov").kind).toBe("external");
    expect(chatLinkTarget("not a url").kind).toBe("external");
  });

  it("opens a file in its app, and says so when it was shown in Finder instead", async () => {
    const opened = harness();
    await openChatLink("file:///Users/me/draft.mp4", opened.deps);
    expect(opened.calls).toEqual(["file /Users/me/draft.mp4"]);
    expect(opened.toasts).toEqual([]);

    const revealed = harness({ file: async () => ({ action: "revealed" }) });
    await openChatLink("file:///Users/me/run.sh", revealed.deps);
    expect(revealed.toasts).toEqual(["Shown in Finder: This kind of file is not opened from the chat."]);
  });

  it("says why when a file or a link could not be opened, rather than doing nothing", async () => {
    const missing = harness({ file: () => Promise.reject(new Error("draft.mp4 is no longer at /Users/me/draft.mp4.")) });
    await openChatLink("file:///Users/me/draft.mp4", missing.deps);
    expect(missing.toasts).toEqual(["error Could not open the file: draft.mp4 is no longer at /Users/me/draft.mp4."]);

    const refused = harness({ external: () => Promise.reject(new Error("Blackout opens only web, mail and System Settings links")) });
    await openChatLink("ftp://example.com/a", refused.deps);
    expect(refused.calls).toEqual(["external ftp://example.com/a"]);
    expect(refused.toasts).toEqual(["error Could not open the link: Blackout opens only web, mail and System Settings links"]);
  });
});
