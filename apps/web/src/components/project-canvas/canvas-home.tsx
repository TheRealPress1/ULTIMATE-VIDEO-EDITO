/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Home, canvas first (the owner: "the main home should be canvas first. no
// chat box"). Where the app starts, it opens the Canvas of the project used
// last, beside the projects sidebar. Coming back to Home later (the Home
// link, Go to dashboard) shows an empty board instead, with that project one
// click away: opening it again there would only bounce back to the project
// just left.

import { Show, createEffect, createResource, createSignal } from "solid-js";
import { useLocation, useNavigate, useSearchParams } from "@solidjs/router";
import { toast } from "somoto";

import { createNewProject } from "@/components/dashboard/shared";
import { CutroomMark } from "@/components/cutroom-mark";
import { Button } from "@/components/ui/button";
import { canvasRoute, setProjectSurface } from "@/project-canvas/surface-preference";
import { getProject, listProjects, openProjectFolder, pickProjectFolder, projectKey, type ProjectInfo } from "@/projects";

import { homeAction, pickHomeProject, type HomeState } from "./canvas-home-data";
import { renameWhenOpened } from "./projects-sidebar";

import "./shell.css";

// Home opens a canvas by itself once per window: where the app starts.
let started = false;

export function CanvasHome() {
  const navigate = useNavigate();
  const location = useLocation<HomeState>();
  const [params] = useSearchParams();
  const [busy, setBusy] = createSignal(false);
  // One folder read at most: the most recent project's, without the search
  // for a moved folder (macOS may ask for access to folders read at launch).
  const [last] = createResource(async () => pickHomeProject(await listProjects(), (record) => getProject(record.dir), 1));

  const openCanvas = (project: ProjectInfo, replace = false) => {
    setProjectSurface(project.id, "canvas");
    navigate(canvasRoute(projectKey(project)), { replace });
  };

  const action = homeAction({ first: !started, view: params.dashboard, state: location.state });
  started = true;
  if (action.missing) toast.error("That project could not be found", { description: "Its folder was moved, renamed or deleted, or the drive it is on is not connected." });

  createEffect(() => {
    const project = last();
    if (project && action.open) openCanvas(project, true);
  });

  const start = async (make: () => Promise<ProjectInfo | null>, failure: string) => {
    if (busy()) return;
    setBusy(true);
    try {
      const project = await make();
      if (project) openCanvas(project);
    } catch (e) {
      toast.error(failure, { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const newProject = () => start(async () => {
    const project = await createNewProject();
    if (project) renameWhenOpened(project.dir);
    return project;
  }, "Failed to create project");

  const openFolder = () => start(async () => {
    const dir = await pickProjectFolder();
    return dir ? openProjectFolder(dir) : null;
  }, "Failed to open project");

  return (
    <div class="cutroom-canvas-home" aria-busy={last.loading}>
      <Show when={!last.loading && !(last() && action.open)}>
        <div class="cutroom-canvas-home-start">
          <CutroomMark class="cutroom-canvas-home-mark" />
          <Show
            when={last()}
            fallback={
              <>
                <h1>Start with a canvas</h1>
                <p>Every project begins on a canvas: drop your footage, references, links and notes, plan it with the agent, then cut it in the editor.</p>
              </>
            }
          >
            <h1>Pick a canvas</h1>
            <p>Choose a project on the left, carry on where you were, or start a new one.</p>
          </Show>
          <div>
            <Show when={last()}>
              {(project) => (
                <Button disabled={busy()} onClick={() => openCanvas(project())}>
                  <span class="cutroom-canvas-home-continue">Continue: {project().displayName || project().name}</span>
                </Button>
              )}
            </Show>
            <Button variant={last() ? "secondary" : "default"} disabled={busy()} onClick={() => void newProject()}>New project</Button>
            <Button variant="secondary" disabled={busy()} onClick={() => void openFolder()}>Open a project folder…</Button>
          </div>
        </div>
      </Show>
    </div>
  );
}
