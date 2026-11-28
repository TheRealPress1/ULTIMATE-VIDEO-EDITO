/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where a link in an agent's reply goes when clicked. In the packaged app
// the page is a file:, so a link to "/Users/…/draft.mp4" (which agents
// write) arrives as file:///Users/…/draft.mp4. APP_OPEN_EXTERNAL refuses
// file: (it would open anything, apps and scripts too), so a local file
// goes to the Canvas's file opener, which opens documents and media in
// their app and shows the rest in Finder. Every failure is a toast: the
// click is already taken from the page, so a silent one does nothing.

/** A local file to open by its path, or a link for the browser. */
export type ChatLinkTarget = { kind: "file"; path: string } | { kind: "external"; url: string };

/** What a clicked link's resolved href points at. A file: on another machine, or one that does not decode, goes to the browser, which refuses it with a reason. */
export function chatLinkTarget(href: string): ChatLinkTarget {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { kind: "external", url: href };
  }
  if (url.protocol !== "file:" || (url.hostname !== "" && url.hostname !== "localhost")) return { kind: "external", url: href };
  try {
    return { kind: "file", path: decodeURIComponent(url.pathname) };
  } catch {
    return { kind: "external", url: href };
  }
}

export type ChatLinkDeps = {
  openFile: (path: string) => Promise<{ action: "opened" | "revealed" }>;
  openExternal: (url: string) => Promise<unknown>;
  toast: { (message: string, data?: { description?: string }): unknown; error(message: string, data?: { description?: string }): unknown };
};

/** Opens a clicked chat link where it belongs, saying so when it could not. */
export async function openChatLink(href: string, deps: ChatLinkDeps): Promise<void> {
  const target = chatLinkTarget(href);
  const description = (error: unknown) => (error instanceof Error ? error.message : String(error));
  if (target.kind === "file") {
    try {
      const result = await deps.openFile(target.path);
      if (result.action === "revealed") deps.toast("Shown in Finder", { description: "This kind of file is not opened from the chat." });
    } catch (error) {
      deps.toast.error("Could not open the file", { description: description(error) });
    }
    return;
  }
  try {
    await deps.openExternal(target.url);
  } catch (error) {
    deps.toast.error("Could not open the link", { description: description(error) });
  }
}
