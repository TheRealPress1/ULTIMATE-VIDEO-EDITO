/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from "mediabunny";

const files = vi.hoisted(() => new Map<string, Blob>());
vi.mock("@diffusionstudio/runtime", () => ({ getAssetFile: async (asset: { path: string }) => files.get(asset.path) }));
vi.mock("../lib/assets", () => ({
  resolveAsset: async (_ctx: unknown, path: string) => ({ id: path, path, type: "VIDEO", mimeType: "video/mp4", width: 16, height: 16 }),
}));

import { probe } from "./probe";

import type { ToolContext } from "../handler";

/** The colour a container records, by the names WebCodecs gives it (this DOM library knows no pq or hlg). */
type Color = { primaries: string; transfer: string; matrix: string; fullRange: boolean };

/** A second of 30 fps video muxed by mediabunny, its colour recorded as `color`. */
async function video(color: Color): Promise<Blob> {
  const colorSpace = color as VideoColorSpaceInit;
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const source = new EncodedVideoPacketSource("vp9");
  output.addVideoTrack(source, { frameRate: 30 });
  await output.start();
  for (let index = 0; index < 30; index++) {
    const packet = new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, index]), index === 0 ? "key" : "delta", index / 30, 1 / 30);
    await source.add(packet, index === 0 ? { decoderConfig: { codec: "vp09.00.10.08", codedWidth: 16, codedHeight: 16, colorSpace } } : undefined);
  }
  await output.finalize();
  return new Blob([target.buffer!]);
}

const probed = async (path: string, color: Color) => {
  files.set(path, await video(color));
  const result = await probe({ path }, {} as ToolContext);
  return result.tracks[0];
};

describe("a probed video's dynamic range", () => {
  it("is HDR for a pq or hlg transfer, and SDR for a wide gamut at an SDR transfer", async () => {
    expect(await probed("hlg.mp4", { primaries: "bt2020", transfer: "hlg", matrix: "bt2020-ncl", fullRange: false }))
      .toMatchObject({ colorPrimaries: "bt2020", colorTransfer: "hlg", hdr: true });
    expect(await probed("pq.mp4", { primaries: "bt2020", transfer: "pq", matrix: "bt2020-ncl", fullRange: false }))
      .toMatchObject({ colorTransfer: "pq", hdr: true });
    // Display P3 from a phone or a Mac screen recording: wide, and SDR.
    expect(await probed("p3.mp4", { primaries: "smpte432", transfer: "iec61966-2-1", matrix: "bt709", fullRange: false }))
      .toMatchObject({ colorPrimaries: "smpte432", colorTransfer: "iec61966-2-1", hdr: false });
    expect(await probed("bt2020-sdr.mp4", { primaries: "bt2020", transfer: "bt709", matrix: "bt2020-ncl", fullRange: false }))
      .toMatchObject({ colorPrimaries: "bt2020", hdr: false });
    expect(await probed("rec709.mp4", { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false }))
      .toMatchObject({ hdr: false });
  });
});
