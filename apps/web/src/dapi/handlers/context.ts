/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Computed, Fonts, getActiveEntity } from "@diffusionstudio/runtime";
import { frameRateOf, frameRateSetting, frameRateValue } from "@diffusionstudio/runtime/frame-rate";
import { isDropFrame } from "@diffusionstudio/runtime/timecode";
import { CONTEXT_JOB_LIMIT } from "@diffusionstudio/dapi";
import { ProjectConfig as ProjectConfigTrait } from "@/engine/traits";
import { saveFolder } from "@/projects";
import { canvasSession } from "../canvas-session-slot";
import { localJobRows } from "../local/jobs";
import { analyzeJobRows } from "./analyze";

import type { ToolHandler } from "../handler";

/**
 * What the project's source cannot say. The JSX is the composition — its
 * scenes, what is selected, which scene is active, the work area are all in
 * the file, and a caller that wants them reads it. What is left over is which
 * folder projects are saved to, which project folder the app has open, where its
 * playhead sits, the rate its frames count at (package.json's, and 30 where
 * it names none), and which font families are actually registered in the
 * world drawing it — and the background jobs the app holds (mask tracks,
 * analyses), which no file records.
 * With no project open only the root and the jobs are left to report. On a
 * project's Canvas there is a project but no world: `view` says which, so
 * an agent asks before `open` takes the user to the editor.
 */
export const context: ToolHandler<"context"> = async (_, ctx) => {
  const rootDir = saveFolder();
  const running = (job: { state: string }) => job.state === "queued" || job.state === "running";
  const rows = [...localJobRows(), ...analyzeJobRows()];
  const jobs = [...rows.filter(running), ...rows.filter((job) => !running(job))].slice(0, CONTEXT_JOB_LIMIT);

  // The Canvas is where the user is whenever its page is mounted. An editor
  // still mounted under it for the same project has the playhead and fonts;
  // one for any other project has nothing to say about this one.
  const canvas = canvasSession();
  const open = ctx.session();
  const view = canvas ? "canvas" : open ? "editor" : null;
  const editor = open && (!canvas || open.project.dir() === canvas.dir()) ? open : null;
  // A Canvas's folder is "" while its draft moves.
  if (!editor) return { rootDir, view, projectDir: canvas?.dir() || null, currentTime: null, frameRate: null, fontFamilies: [], jobs };

  const { world, project } = editor;
  // The world's, which the editor mounted at the project's rate: what its
  // frames, and so a "45f", count in.
  const rate = frameRateOf(world);
  const active = getActiveEntity(world);

  return {
    rootDir,
    view,
    projectDir: project.dir(),
    // Seconds, the unit the source places clips in; null when no scene is
    // active, which is when there is no playhead to report.
    currentTime: active ? (active.get(Computed)?.localTime ?? 0) / frameRateValue(rate) : null,
    frameRate: {
      value: frameRateSetting(rate),
      fps: frameRateValue(rate),
      dropFrame: isDropFrame(rate),
      set: world.get(ProjectConfigTrait)?.frameRateSet() ?? false,
    },
    // What text can be drawn with right now: registered in the world, not
    // merely named in the source. The editor default is always among them.
    fontFamilies: [...new Set(["Inter", ...(world.get(Fonts)?.list ?? []).map((f) => f.family)])],
    jobs,
  };
};
