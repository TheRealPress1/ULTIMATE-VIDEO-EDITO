/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";

import { hostMark, markHosted } from "./brand-host";

describe("hostMark", () => {
  it("takes the mark from the top bar until handed back", () => {
    expect(markHosted()).toBe(false);
    const release = hostMark();
    expect(markHosted()).toBe(true);
    release();
    expect(markHosted()).toBe(false);
  });

  it("keeps it while any sidebar still holds it", () => {
    const first = hostMark();
    const second = hostMark();
    first();
    expect(markHosted()).toBe(true);
    second();
    expect(markHosted()).toBe(false);
  });

  it("counts a second release once, so it cannot hand back another sidebar's hold", () => {
    const first = hostMark();
    const second = hostMark();
    first();
    first();
    expect(markHosted()).toBe(true);
    second();
    expect(markHosted()).toBe(false);
  });
});
