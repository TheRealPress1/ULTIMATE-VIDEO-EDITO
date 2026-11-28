/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The main window stays on the app: isAppUrl for both ways the app loads,
// and the guards wired onto a fake webContents (no Electron).

import { describe, expect, it, vi } from "vitest";

import { installWindowGuards, isAppUrl } from "./window-guards";

import type { BrowserWindow } from "electron";

const DEV = { devUrl: "http://localhost:5173" };
const PACKAGED = { indexFile: "/Applications/Blackout.app/Contents/Resources/app.asar/web/index.html" };

describe("isAppUrl", () => {
  it("takes any page of the dev server's origin, and nothing else, in development", () => {
    expect(isAppUrl("http://localhost:5173/", DEV)).toBe(true);
    expect(isAppUrl("http://localhost:5173/#/canvas/p_1", DEV)).toBe(true);
    expect(isAppUrl("http://localhost:5173/index.html?x=1", DEV)).toBe(true);
    expect(isAppUrl("http://localhost:5174/", DEV)).toBe(false);
    expect(isAppUrl("https://localhost:5173/", DEV)).toBe(false);
    expect(isAppUrl("http://127.0.0.1:5173/", DEV)).toBe(false);
    expect(isAppUrl("https://example.com/", DEV)).toBe(false);
    expect(isAppUrl("file:///Users/someone/Movies/clip.mov", DEV)).toBe(false);
  });

  it("takes exactly the packaged index.html, whatever its hash or query, when packaged", () => {
    expect(isAppUrl("file:///Applications/Blackout.app/Contents/Resources/app.asar/web/index.html", PACKAGED)).toBe(true);
    expect(isAppUrl("file:///Applications/Blackout.app/Contents/Resources/app.asar/web/index.html#/canvas/p_1", PACKAGED)).toBe(true);
    expect(isAppUrl("file:///Applications/Blackout.app/Contents/Resources/app.asar/web/index.html?a=b", PACKAGED)).toBe(true);
    // A file dropped on the window, another page of the bundle, and a path that climbs back out.
    expect(isAppUrl("file:///Users/someone/Downloads/page.html", PACKAGED)).toBe(false);
    expect(isAppUrl("file:///Applications/Blackout.app/Contents/Resources/app.asar/web/other.html", PACKAGED)).toBe(false);
    expect(isAppUrl("file:///Applications/Blackout.app/Contents/Resources/app.asar/web/x/../../index.html", PACKAGED)).toBe(false);
    expect(isAppUrl("file://server/Applications/Blackout.app/Contents/Resources/app.asar/web/index.html", PACKAGED)).toBe(false);
    expect(isAppUrl("http://localhost:5173/", PACKAGED)).toBe(false);
  });

  it("refuses what is not a URL, and everything when it knows no app location", () => {
    expect(isAppUrl("not a url", DEV)).toBe(false);
    expect(isAppUrl("", PACKAGED)).toBe(false);
    expect(isAppUrl("http://localhost:5173/", {})).toBe(false);
    expect(isAppUrl("http://localhost:5173/", { devUrl: "::bad::" })).toBe(false);
  });
});

type Listener = (event: { url: string; isMainFrame?: boolean; preventDefault(): void }) => void;

function fakeWindow() {
  const listeners = new Map<string, Listener>();
  let opener: ((details: { url: string }) => { action: string }) | undefined;
  const webContents = {
    on: (name: string, listener: Listener) => listeners.set(name, listener),
    setWindowOpenHandler: (handler: typeof opener) => { opener = handler; },
  };
  const navigate = (name: "will-navigate" | "will-frame-navigate", url: string, isMainFrame = true) => {
    const event = { url, isMainFrame, preventDefault: vi.fn() };
    listeners.get(name)!(event);
    return event.preventDefault.mock.calls.length > 0;
  };
  return { win: { webContents } as unknown as Pick<BrowserWindow, "webContents">, navigate, open: (url: string) => opener!({ url }) };
}

describe("installWindowGuards", () => {
  it("refuses navigations away from the app in the main frame", () => {
    const { win, navigate } = fakeWindow();
    const onRefused = vi.fn();
    installWindowGuards(win, { ...DEV, openExternal: vi.fn(), onRefused });
    expect(navigate("will-navigate", "http://localhost:5173/#/projects")).toBe(false);
    expect(navigate("will-navigate", "https://evil.example/")).toBe(true);
    expect(navigate("will-navigate", "file:///Users/someone/Movies/clip.mov")).toBe(true);
    expect(navigate("will-frame-navigate", "https://evil.example/")).toBe(true);
    expect(onRefused).toHaveBeenCalledWith("navigation", "https://evil.example/");
  });

  it("lets a subframe be empty, never a web page", () => {
    const { win, navigate } = fakeWindow();
    installWindowGuards(win, { ...PACKAGED, openExternal: vi.fn() });
    expect(navigate("will-frame-navigate", "about:blank", false)).toBe(false);
    expect(navigate("will-frame-navigate", "about:srcdoc", false)).toBe(false);
    expect(navigate("will-frame-navigate", "about:blank", true)).toBe(true);
    expect(navigate("will-frame-navigate", "https://www.youtube.com/embed/x", false)).toBe(true);
  });

  it("denies every new window, sending web links to the browser and nothing else anywhere", () => {
    const { win, open } = fakeWindow();
    const openExternal = vi.fn(async () => {});
    const onRefused = vi.fn();
    installWindowGuards(win, { ...DEV, openExternal, onRefused });
    expect(open("https://cal.com/someone")).toEqual({ action: "deny" });
    expect(open("http://example.com/a b")).toEqual({ action: "deny" });
    expect(open("file:///Applications/Calculator.app")).toEqual({ action: "deny" });
    expect(open("mailto:someone@example.com")).toEqual({ action: "deny" });
    expect(open("javascript:alert(1)")).toEqual({ action: "deny" });
    expect(open("")).toEqual({ action: "deny" });
    expect(openExternal.mock.calls).toEqual([["https://cal.com/someone"], ["http://example.com/a%20b"]]);
    expect(onRefused.mock.calls.map(([, url]) => url)).toEqual(["file:///Applications/Calculator.app", "mailto:someone@example.com", "javascript:alert(1)", ""]);
  });

  it("survives a browser that fails to open", async () => {
    const { win, open } = fakeWindow();
    installWindowGuards(win, { ...DEV, openExternal: () => Promise.reject(new Error("no browser")) });
    expect(open("https://example.com/")).toEqual({ action: "deny" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
