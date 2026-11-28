/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which links the app hands to macOS to open (APP_OPEN_EXTERNAL, and links a
// page tries to open in a new window). The links come from places the user
// did not write: an agent's chat message, a canvas.json in a shared project,
// a web page's og tags. `shell.openExternal` opens whatever app claims a
// scheme, and `file:` can launch an application, `smb:` mounts a server, and
// any installed app may register its own. So only the schemes the app's own
// links use pass: web pages, mail, and the System Settings pane the Media tab
// points at.

/** The schemes that open, as `URL.protocol` spells them. */
export const EXTERNAL_SCHEMES: readonly string[] = ["http:", "https:", "mailto:", "x-apple.systempreferences:"];

/** Longer than any link the app makes; a longer one is not a link anyone clicked. */
const EXTERNAL_URL_MAX = 32 * 1024;

/** `value` as the URL to hand to `shell.openExternal`, or a thrown reason it may not be opened. */
export function checkExternalUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("There is no link to open.");
  if (value.length > EXTERNAL_URL_MAX) throw new Error("That link is too long to open.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("That isn't a full web address, so it was not opened.");
  }
  if (!EXTERNAL_SCHEMES.includes(url.protocol)) {
    throw new Error(`Blackout opens only web, mail and System Settings links; this ${url.protocol} link was not opened.`);
  }
  if ((url.protocol === "http:" || url.protocol === "https:") && !url.hostname) throw new Error("That web address has no host, so it was not opened.");
  return url.href;
}
