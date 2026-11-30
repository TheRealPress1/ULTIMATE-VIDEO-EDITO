# Smoother playback for long footage

UVE prepares lightweight 720p H.264 playback copies automatically for video above 1080p, and for recordings at least two minutes long above 720p. Preparation runs locally, one video at a time, while the editor remains usable. A compact status above the canvas shows progress and offers **Use originals** or **Retry**.

Only interactive video decoding uses these copies. The timeline keeps the source's dimensions, duration and timing; audio always uses the original. Captures, rendered review and exports decode original video. Project covers can use the current preview. Preparation pauses during export.

The cache lives in the application's `playback-cache` directory. It is rebuildable, bounded to 10 GB, and reserves 2 GB of free disk space. Full source fingerprints verify cache reuse; source changes and relinks invalidate preview bindings. Recently used entries are retained and entries in use by open projects are pinned. Closing a project cancels its work and releases only its cache pins, including when the same project is quickly reopened.

The native encoder preserves frame presentation timestamps, variable frame rate, and display orientation. HDR inputs currently keep original playback to avoid incorrect tone mapping. Unsupported sources, full disks and decoder errors also fall back to originals. A preview decoder that fails or stops responding restarts from the nearest keyframe, up to three times in a row, before the clip is reported as failed; the console log names the file. HEVC footage, which includes iPhone HDR video, needs the decoder started over whenever the playhead jumps to a new keyframe, and the preview does that. No source file is modified or uploaded. Footage at or below 720p, short 1080p clips, and recordings longer than eight hours currently keep original playback.

## What the program monitor shows

While playing, the monitor draws each video from a cache of frames of at most about 720p (1280×720 pixels of area), and when a decoder falls behind, the nearest frame within four stands in, or the picture before is held. The light beside **Fit** counts those frames over the current playback at 1×: green while every frame went up on time, amber with the number shown late or skipped. Its tooltip gives the playback's frame count and how long the decoders took (median and 95th percentile). Paused, the light is grey and keeps the last playback's count; shuttling at other speeds is not counted.

Paused, the monitor never shows a neighbouring frame: it waits for the exact one, and once the playhead rests it decodes that frame again from the original file, never a playback copy, at the source's full resolution and with the reader an export uses. A paused frame is the frame an export draws.

Footage with an HLG or PQ transfer (iPhone HDR video, HDR10) carries an **HDR** badge in the Project panel and on its timeline clips. The editor's picture is SDR: the browser converts such clips to SDR as it draws them, in the monitor and in an export alike, so they are shown and exported as SDR. A wide gamut at an SDR transfer (Display P3 from a phone or a screen recording) is not HDR and has no badge. Footage imported before the library recorded colour has its file's colour read for the badge when it is shown; nothing is written to the project.
