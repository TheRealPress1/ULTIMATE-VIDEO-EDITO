# export

Encode a scene to a video file — the same render the app's export runs, covering the scene's workarea. Settings come from the scene's `diffusion.export.<id>` entry in the project's package.json (the entry the app's export panel writes); a scene without one exports with the defaults (1080p H.264 MP4, AAC audio). The output path's extension picks the container, overriding the configured format; a codec the container cannot hold is swapped for the container's own (Opus for WebM and Ogg audio, VP9 for WebM video). Returns the written path and the settings used. One export runs at a time. A draft in a temporary folder renders in the background: the editor stays usable, a small indicator shows progress and no dialog opens. Any other export takes over the app's window until it finishes. Export a delivery file only when the user asks for one. A review draft needs no request: export it to a temporary folder (e.g. `/tmp/<project>-review-v1.mp4`, never `exports/` or over a delivered file) to check the edit's sound with sound_analyze or listen, then leave it there; capture is the tool for checking frames.

| | |
| --- | --- |
| MCP tool | `export` |
| CLI | `cutroom export <id> [output]` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `id` | `string`, required | `<id>` | scene id from the project's JSX, or `file:id` when two files use the same id |
| `path` | `string` | `[output]` | absolute output file path, ffmpeg-style; its extension picks the container (default: exports/<id>.<format> in the project folder) |

## Rendering

The full render the app's own export runs: the scene re-rendered from a fresh mount at its own size, the workarea from start to end, video and audio, streamed to the output file as it encodes. What [`capture`](./capture.md) shows one frame of, `export` writes all of.

**The settings live in the project, not on the call.** The export is made with the scene's entry in the project's `package.json` — the same entry the app's export panel writes — so a tool export reproduces the in-app one exactly, and the settings version with the project. The call decides only what to export and where to put it; a hand edit to `package.json` is picked up by the running app immediately, no reload needed.

Renders take as long as the scene demands: the CLI waits up to 60 minutes, and an MCP client should give the call a comparable timeout. The app shows the export's progress overlay while it runs, with a working Cancel button; one export runs at a time. Verify frames with [`capture`](./capture.md) and structure with [`check`](./check.md) before spending the render time.

Scenes only: a scene is the unit an export renders, and the error names the scene to export when the id is some other node's.

## Output path

The `path` extension picks the container — `.mp4`, `.webm`, `.ogg` (audio only), `.mov` — overriding the configured format, so the file is always what its name says. A path without one of those extensions is an error. Omitted, the file lands at `exports/<id>.<format>` in the project folder (parent directories are created); `exports` must really be in the project, so one that is a link leading outside it is refused. Inside the project and temporary folders an existing file is overwritten. Elsewhere, only new files are written, in Desktop, Documents, Downloads, Movies, Music or Pictures; an existing file there is refused, so choose a new name. A path that is a library asset's source media is always refused. The path must be absolute over MCP; from a shell, a relative path resolves against the working directory.

A container decides which codecs it can hold, and an entry is usually written for one: the default entry names AAC audio, which WebM and Ogg cannot contain. Rather than fail the export on the codec, a codec the chosen container cannot hold is swapped for the container's own — Opus for WebM and Ogg audio, VP9 for WebM video, AVC and AAC the other way round — and the echoed `config` says which codecs the file was actually made with. Codecs the container can hold stay as the entry wrote them, so a `.mp4` export of a VP9/Opus entry is exactly that.

### Review drafts

[`sound_analyze`](./sound.md) and [`listen`](./listen.md) read files, not scenes, so a draft export is how an agent hears its edit: check sync, loudness or speech over music on it, then fix the composition. A draft is a check, not a delivery, and needs no request from the user. In a temporary folder it renders in the background, so it does not interrupt the person editing: no full-window screen and no "Export complete" dialog, only a small indicator they can cancel. Even so, check a batch of changes with one draft rather than one after each small tweak. Give it an explicit `path` in a temporary folder (`/tmp/<project>-review-v1.mp4`), a new name for each draft, never `exports/` (the default, which is for deliveries) or a file the user was given. Its time 0 is the workarea's first frame, as for [`capture`](./capture.md). Leave drafts where they are; deleting files from the shell is refused. The delivery file still waits for the user to ask.

## Settings

The scene's entry under `diffusion.export.<id>` in the project's `package.json`:

```jsonc
{
  "diffusion": {
    "export": {
      "intro": {
        "format": "mp4",                    // mp4 | webm | ogg | mov
        "video": {
          "enabled": true,                  // false encodes audio only
          "codec": "avc",                   // avc | hevc | vp9 | av1 | vp8
          "bitrate": 12000000,              // bits per second
          "fps": 30,                        // capture rate: a number, or "30000/1001", "29.97"; default: the project's
          "resolution": 1080                // shorter-side "p" number: 720 | 1080 | 1440 | 2160
        },
        "audio": {
          "enabled": true,
          "codec": "aac",                   // aac | opus
          "sampleRate": 48000,
          "bitrate": 128000
        }
      }
    }
  }
}
```

`fps` is frames a second, and without it the export is made at the project's own frame rate (`diffusion.frameRate`, 30 when it sets none; [`context`](./context.md) reports it). The NTSC rates are fractions: write them as strings, `"24000/1001"`, `"30000/1001"` and `"60000/1001"`, or as the names `"23.976"`, `"29.97"` and `"59.94"`, which read as those fractions. A number is taken as it is: the export panel writes the numbers the fractions come to (`29.97002997002997` for 30000/1001), and the number `29.97` is a slightly different rate from the footage's. The file's video track is timed at the rate, so every frame lasts the same, and the export holds every frame of the workarea, its last one included, with sound exactly as long.

Every field is optional; the encoder fills what the entry leaves out. A scene without an entry exports with the defaults — 1080p H.264 MP4 with AAC audio, the app's default template. `resolution` scales the scene uniformly until its shorter side reaches the number, so a portrait 1080×1920 scene at `2160` encodes as 2160×3840.

## Output

One JSON object once the file is written:

```ts
{
  path: string;      // absolute path of the written file
  width: number;     // encoded pixel size (0×0 for an audio-only export)
  height: number;
  duration: number;  // seconds encoded (the workarea's length)
  size: number;      // bytes written
  config: {          // the settings the export was made with — the package.json
    format: string;  // entry (or the defaults), with the container the
    video?: {...};   // extension resolved to. Fields the entry left out are
    audio?: {...};   // absent; the encoder used its defaults for them.
  }
}
```

The echoed `config` is the confirmation of what a `package.json` edit actually did: fields of the wrong type are dropped when the entry is read, so a typoed key shows up here as the default it fell back to.

## Errors

Fails when no project is open (`No project open` — run [`open`](./open.md) first), the id is unknown or ambiguous (pass `file:id`), the id names a node that is not a scene (the error names the scene to export instead), the output path is not absolute or lacks a container extension, the output is somewhere tools may not write (see [Output path](#output-path)) or the open project's folder has changed on disk since it was opened (reopen it), the entry's format is unknown, the configuration is unencodable on this machine (codec × resolution × bitrate — the error says what to lower), another export is already running, or the export is canceled in the app. A failed or canceled export deletes the partial file.
