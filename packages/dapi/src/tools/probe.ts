/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { defineTool } from "../tool";
import { AssetPath } from "../schemas";

const Track = z.looseObject({
  id: z.number(),
  type: z.string(),
  codec: z.string().nullable(),
  language: z.string(),
  firstTimestamp: z.number(),
  duration: z.number(),
  frameRate: z
    .string()
    .optional()
    .describe('video: the rate the container times its frames at, as a fraction ("24000/1001", "25/1"); for variable-rate footage, the rate most frames last'),
  fps: z.number().optional().describe("video: that rate in frames a second"),
  variableFrameRate: z.boolean().optional().describe("video: whether its frames last noticeably different lengths (phones, screen recordings)"),
  colorPrimaries: z.string().optional().describe("video: colour primaries, as WebCodecs names them (bt709, bt2020, smpte432)"),
  colorTransfer: z.string().optional().describe("video: transfer function (bt709, iec61966-2-1, pq, hlg); pq and hlg are HDR"),
  hdr: z.boolean().optional().describe("video: whether the picture is high dynamic range, a pq or hlg transfer; a wide gamut alone (smpte432, bt2020) is not"),
});

export const probe = defineTool({
  name: "probe",
  title: "Probe media",
  description:
    "Read the container and per-track technical metadata of a media file (local read, no credits): container format, duration, tags, and each track's codec params, without decoding. Commonly useful for a quick technical read, e.g. checking codec compatibility or duration before cutting. A video track reports its exact frame rate from the container's timing (a fraction such as 24000/1001), whether it is variable-rate, and its colour space; the file reports the timecode it starts at when it has one. Audio packet stats are estimated from a leading sample; images and transcripts report file-level info only.",
  input: z.object({ path: AssetPath }),
  output: z.looseObject({
    id: z.string(),
    name: z.string(),
    path: z.string(),
    type: z.string(),
    mimeType: z.string().optional(),
    size: z.number().describe("bytes"),
    width: z.number().optional(),
    height: z.number().optional(),
    format: z.string().nullable().describe("container name; null when the file could not be read as media"),
    duration: z.number().optional().describe("seconds"),
    timecode: z.string().optional().describe("the timecode the file starts at, from its timecode track or tag (01:00:00:00, or 01:00:00;00 in drop-frame); absent when it has none"),
    tags: z.record(z.string(), z.unknown()).optional(),
    tracks: z.array(Track),
  }),
  environment: "renderer",
});
