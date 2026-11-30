# probe

Read the container and per-track technical metadata of a media file (local read, no credits): container format, duration, tags, and each track's codec params, without decoding. Commonly useful for a quick technical read, e.g. checking codec compatibility or duration before cutting. A video track reports its exact frame rate from the container's timing (a fraction such as 24000/1001), whether it is variable-rate, and its colour space; the file reports the timecode it starts at when it has one. Audio packet stats are estimated from a leading sample; images and transcripts report file-level info only.

| | |
| --- | --- |
| MCP tool | `probe` |
| CLI | `cutroom probe <path>` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `path` | `string`, required | `<path>` | absolute file path or URL (works with or without an open project), or a library path like `b-roll/clip.mp4` (needs an open project) |

Like `ffprobe`, but demuxed locally with mediabunny; any asset type is accepted.

## Output

One JSON object. The shape is **not yet stable**: it reports whatever mediabunny surfaces about the container and its tracks, and what Eclipse reads from it besides. A video track's packets are all read (their timing, not their pictures), so its `frameRate` is exact: the fraction the container times its frames at, `24000/1001` for 23.976 and `30000/1001` for 29.97, where `averagePacketRate` is a count over the clip's span. `variableFrameRate` is true when its frames last noticeably different lengths (a phone's, a screen recording's); `frameRate` is then the rate most of them last. An audio track's packet stats are estimated from a leading sample of packets, so they are fast but approximate. Assets mediabunny can't demux (images, transcripts) don't error; they report file-level info only, with `format: null` and no tracks.

```ts
{
  id: string; name: string; path: string; type: string;
  mimeType?: string;
  size: number;              // bytes
  width?: number; height?: number;
  format: string | null;     // container name; null when the file could not be read as media
  duration?: number;         // seconds
  timecode?: string;         // the timecode the file starts at (01:00:00:00; 01:00:00;00 in drop-frame), from its timecode track or tag
  tags?: Record<string, unknown>;
  tracks: Array<{
    id: number; type: string; codec: string | null; language: string; firstTimestamp: number; duration: number;
    packetCount: number; averagePacketRate: number; averageBitrate: number;
    // video tracks:
    frameRate?: string;          // "24000/1001", "25/1": the rate the container times the frames at
    fps?: number;                // that rate in frames a second
    variableFrameRate?: boolean;
    colorPrimaries?: string;     // bt709, bt2020, smpte432
    colorTransfer?: string;      // bt709, iec61966-2-1 (sRGB), pq, hlg
    colorMatrix?: string; fullRange?: boolean;
    hdr?: boolean;               // high dynamic range: a pq or hlg transfer (a wide gamut alone, P3 or bt2020, is not)
    /* … */
  }>;
}
```

`timecode` is read from a QuickTime or MP4 timecode track (what cameras and other editors write) or a Matroska `TIMECODE` tag, and is absent when the file has neither; a phone's own camera app usually writes none.

The library records the same when it imports a video (`frameRateFraction`, `variableFrameRate`, `startTimecode`, `colorPrimaries`, `colorTransfer` in `assets.yml`), and the first video put on an empty project sets the project's frame rate from it (see [timing.md](../jsx/timing.md#frame-rate)).

## Errors

Fails when the path can't be resolved: a file that is not there (`No such file`), a library path the project has no asset at, or a relative path (only library paths are relative; a file on disk is named by its absolute path).
