/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { z } from "zod";
import { defineTool } from "../tool";

/** Rows of background work the app holds: running ones, and ones that ended in the last few minutes. */
export const CONTEXT_JOB_LIMIT = 20;

export const ContextJob = z.object({
  id: z.string().describe("the job's id: poll a segment (or generate sam-2.1) job with job, an analyze job with analyze action status"),
  kind: z.enum(["segment", "analyze"]).describe("which tool started it"),
  model: z.string().optional().describe("the model or method it runs: sam-2.1-<size>, local-evidence"),
  state: z.enum(["queued", "running", "done", "failed", "canceled"]),
  phase: z.string().nullable().optional().describe("what it is doing now, while it runs"),
  progress: z.number().nullable().describe("0..1 through its current phase; null when unknown"),
  path: z.string().optional().describe("what it works on: the footage or the analyzed file"),
  src: z.string().optional().describe("a finished mask's library path, for `<mask src>`"),
  error: z.string().optional(),
});

export const ContextFrameRate = z.object({
  value: z
    .union([z.number(), z.string()])
    .describe('the rate as `diffusion.frameRate` in package.json spells it: a number (24, 30) or a fraction ("24000/1001", "30000/1001")'),
  fps: z.number().describe('frames a second: what "45f" counts in the JSX and in tool calls, and what the editor\'s timecode counts at'),
  dropFrame: z.boolean().describe("whether the editor's timecode is drop-frame (HH:MM:SS;FF), at 29.97 and 59.94"),
  set: z.boolean().describe("false when package.json names no rate and the project plays at the default 30"),
});

/**
 * What the project's source cannot say: the JSX already holds the scenes,
 * the selection, and the work area, so the report is only the folders, the
 * playhead, the frame rate, the fonts actually registered, and the
 * background jobs.
 */
export const context = defineTool({
  name: "context",
  title: "App context",
  description:
    "Report the current app context: the folder projects are saved to (always reported), where the user is (`view`: the project's planning Canvas, the editor, or neither), the folder of the project the app has open (null when none is), where its playhead sits in seconds, its frame rate (what \"45f\" counts in), the registered font families, and the background jobs the app holds (segment mask tracks and analyze jobs: running ones and those that ended in the last few minutes, with their state and progress). On the Canvas there is no playhead or world: editor tools need the editor, and `open` takes the user there, so ask first.",
  input: z.object({}),
  output: z.object({
    rootDir: z.string().nullable().describe("folder the last project was saved to; null until one has been saved"),
    view: z
      .enum(["canvas", "editor"])
      .nullable()
      .optional()
      .describe("where the user is: `canvas`, the project's planning Canvas (read and change it with canvas_read and canvas_edit); `editor`, the Edit or Board workspace; null at the dashboard"),
    projectDir: z.string().nullable().describe("absolute path of the open project, on its Canvas or in the editor; null when none is open"),
    currentTime: z
      .number()
      .nullable()
      .describe("playhead in seconds, the unit the source places clips in; null when no scene is active or no project is open"),
    frameRate: ContextFrameRate.nullable()
      .optional()
      .describe("the open project's frame rate, the timeline's grid; null when no editor has the project open"),
    fontFamilies: z
      .array(z.string())
      .describe("families registered in the world drawing the project; the editor default is always among them"),
    jobs: z
      .array(ContextJob)
      .max(CONTEXT_JOB_LIMIT)
      .optional()
      .describe("background jobs: running ones first, then those that ended in the last few minutes, newest first within each tool; they live until the app reloads"),
  }),
  environment: "renderer",
});
