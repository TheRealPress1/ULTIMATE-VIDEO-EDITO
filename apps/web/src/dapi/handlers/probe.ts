/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ALL_FORMATS, BlobSource, Input } from "mediabunny";
import { getAssetFile } from "@diffusionstudio/runtime";
import { assetName, fractionText, scanVideoTrack, startTimecode } from "@diffusionstudio/assets";
import { resolveAsset } from "../lib/assets";

import type { InputVideoTrack } from "mediabunny";
import type { ToolHandler } from "../handler";

const PROBE_SAMPLE_PACKETS = 200;

/** The transfers of high dynamic range: PQ (HDR10, Dolby Vision) and HLG (phones, broadcast). */
const HDR_TRANSFERS: ReadonlySet<string> = new Set(["pq", "hlg"]);

/**
 * The colour a video track's container records, and whether it is HDR;
 * nothing it does not. HDR is the transfer, PQ or HLG: mediabunny's own flag
 * also says so of wide-gamut SDR (Display P3, BT.2020 at a BT.709 transfer),
 * which is shown and exported as it is.
 */
async function colorOf(track: InputVideoTrack) {
  const color = await track.getColorSpace().catch(() => null);
  return {
    ...(color?.primaries && { colorPrimaries: color.primaries }),
    ...(color?.transfer && { colorTransfer: color.transfer }),
    ...(color?.matrix && { colorMatrix: color.matrix }),
    ...(typeof color?.fullRange === "boolean" && { fullRange: color.fullRange }),
    hdr: HDR_TRANSFERS.has(color?.transfer ?? ""),
  };
}

export const probe: ToolHandler<"probe"> = async ({ path }, ctx) => {
  const asset = await resolveAsset(ctx, path);
  const blob = await getAssetFile(asset);
  const base = {
    id: asset.id,
    name: assetName(asset),
    path: asset.path,
    type: asset.type,
    mimeType: asset.mimeType,
    size: blob.size,
    ...("width" in asset && { width: asset.width, height: asset.height }),
  };

  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  try {
    const format = await input.getFormat();
    const mimeType = await input.getMimeType();
    const duration = await input.computeDuration();
    const timecode = await startTimecode(blob, input).catch(() => null);
    const { images, ...tags } = await input.getMetadataTags();
    delete tags.raw;

    const tracks = [];
    for (const track of await input.getTracks()) {
      // A video's rate is read from the container's timing over every frame,
      // not estimated from a leading sample: a timeline is set to it.
      const scan = track.isVideoTrack() ? await scanVideoTrack(track) : null;
      const stats = scan?.stats ?? await track.computePacketStats(PROBE_SAMPLE_PACKETS);
      tracks.push({
        id: track.id,
        type: track.type,
        codec: track.codec,
        language: track.languageCode,
        firstTimestamp: await track.getFirstTimestamp(),
        duration: await track.computeDuration(),
        ...stats,
        ...(track.isVideoTrack() && {
          codedWidth: track.codedWidth,
          codedHeight: track.codedHeight,
          displayWidth: track.displayWidth,
          displayHeight: track.displayHeight,
          rotation: track.rotation,
          ...(scan?.timing && {
            frameRate: fractionText(scan.timing.rate),
            fps: scan.timing.rate.num / scan.timing.rate.den,
            variableFrameRate: scan.timing.variable,
          }),
          ...(await colorOf(track)),
        }),
        ...(track.isAudioTrack() && {
          sampleRate: track.sampleRate,
          channels: track.numberOfChannels,
        }),
      });
    }

    return {
      ...base,
      format: format.name,
      mimeType,
      duration,
      ...(timecode && { timecode }),
      tags: { ...tags, ...(images?.length && { attachedImages: images.length }) },
      tracks,
    };
  } catch {
    return { ...base, format: null, tracks: [] };
  } finally {
    input.dispose();
  }
};
