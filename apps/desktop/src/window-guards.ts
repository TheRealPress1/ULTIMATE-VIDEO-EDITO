/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The main window only ever shows the app. Every page it loads gets the
// preload's bridge to main, which can read and write files, so a web page
// loaded in it would get all of that too. Chromium navigates a window to a
// link or file dropped where nothing handles the drop, and to a link a page
// follows; both are refused here. Pages that ask for a new window (a
// `target=_blank` link, `window.open`) never get one: web links go to the
// browser instead, through the same scheme check as APP_OPEN_EXTERNAL.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { checkExternalUrl } from "./open-external-policy";

import type { BrowserWindow } from "electron";

/** Where the app is loaded from: the dev server in development, the packaged index.html otherwise. */
export type AppLocation = { devUrl?: string; indexFile?: string };

/** What the subframes of an app page may show without being the app: an empty frame. */
const BLANK_FRAMES = new Set(["about:blank", "about:srcdoc"]);

/**
 * Whether `url` is the app itself: any page of the dev server's origin, or
 * the packaged index.html, whatever its hash (the router's) or query.
 */
export function isAppUrl(url: string, app: AppLocation): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (app.devUrl && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    try {
      if (parsed.origin === new URL(app.devUrl).origin) return true;
    } catch {
      // An unusable dev URL lets nothing through.
    }
  }
  if (app.indexFile && parsed.protocol === "file:" && !parsed.host) {
    try {
      return fileURLToPath(parsed) === resolve(app.indexFile);
    } catch {
      return false;
    }
  }
  return false;
}

export type WindowGuardOptions = AppLocation & {
  /** Opens a checked http(s) link in the browser (`shell.openExternal`). */
  openExternal: (url: string) => Promise<void> | void;
  /** Hears about each refusal, for the log. */
  onRefused?: (what: "navigation" | "window", url: string) => void;
};

/** Keeps `win` on the app: navigations elsewhere are refused, new windows denied, web links sent to the browser. */
export function installWindowGuards(win: Pick<BrowserWindow, "webContents">, options: WindowGuardOptions): void {
  const contents = win.webContents;
  const refuse = (event: { preventDefault(): void }, url: string) => {
    event.preventDefault();
    options.onRefused?.("navigation", url);
  };
  contents.on("will-navigate", (event) => {
    if (!isAppUrl(event.url, options)) refuse(event, event.url);
  });
  // Every frame's navigations, the main frame's included (which will-navigate
  // also sees). The app has no frames of its own; an empty one is harmless.
  contents.on("will-frame-navigate", (event) => {
    if (isAppUrl(event.url, options) || (!event.isMainFrame && BLANK_FRAMES.has(event.url))) return;
    refuse(event, event.url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    let external: string | null = null;
    try {
      const checked = checkExternalUrl(url);
      if (/^https?:/i.test(checked)) external = checked;
    } catch {
      // Not a web link: nothing opens.
    }
    if (external) void Promise.resolve(options.openExternal(external)).catch(() => {});
    else options.onRefused?.("window", url);
    return { action: "deny" };
  });
}
