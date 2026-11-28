/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The schemes APP_OPEN_EXTERNAL and the window-open handler hand to macOS.

import { describe, expect, it } from "vitest";

import { checkExternalUrl } from "./open-external-policy";

describe("checkExternalUrl", () => {
  it("passes web, mail and System Settings links", () => {
    expect(checkExternalUrl("https://example.com/path?q=1#top")).toBe("https://example.com/path?q=1#top");
    expect(checkExternalUrl("HTTP://Example.com")).toBe("http://example.com/");
    expect(checkExternalUrl("mailto:someone@example.com?subject=Hi")).toBe("mailto:someone@example.com?subject=Hi");
    expect(checkExternalUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"))
      .toBe("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders");
  });

  it("refuses schemes that open files, apps, servers or scripts", () => {
    for (const url of [
      "file:///Applications/Calculator.app",
      "file:///Users/someone/run.command",
      "smb://server/share",
      "afp://server/share",
      "ftp://example.com/x",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vnc://192.168.1.2",
      "ssh://example.com",
      "cutroom://auth?token=x",
      "slack://open",
    ]) {
      expect(() => checkExternalUrl(url), url).toThrow(/was not opened/);
    }
  });

  it("refuses what is not a link", () => {
    expect(() => checkExternalUrl("")).toThrow("no link");
    expect(() => checkExternalUrl(undefined)).toThrow("no link");
    expect(() => checkExternalUrl(42)).toThrow("no link");
    expect(() => checkExternalUrl("example.com")).toThrow("full web address");
    expect(() => checkExternalUrl(`https://example.com/${"a".repeat(40_000)}`)).toThrow("too long");
  });
});
