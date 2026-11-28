/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from 'solid-js';
import { Navigate, useBeforeLeave, useLocation, useNavigate } from '@solidjs/router';
import { toast } from 'somoto';

import { AgentBuddy, openBuddyChat } from '@/components/project-canvas/agent-buddy';
import { CanvasPageTopBar } from '@/components/project-canvas/canvas-page-top-bar';
import { CanvasSurface } from '@/components/project-canvas/canvas-surface';
import { ProjectsSidebar, ProjectsSidebarCommands } from '@/components/project-canvas/projects-sidebar';
import { LayoutProvider } from '@/context/layout';
import { ProjectProvider, useProject, type ProjectContextValue } from '@/context/project';
import { setCanvasSession } from '@/dapi/canvas-session-slot';
import { useProjectRef } from '@/hooks/use-project-route';
import { createCanvasSession } from '@/project-canvas/canvas-session';
import { createCanvasView } from '@/project-canvas/canvas-view';
import { canvasRoute, setProjectSurface } from '@/project-canvas/surface-preference';
import { resolveProject, watchProject } from '@/projects';

import '@/components/project-canvas/shell.css';

/**
 * `/canvas/*ref`: the project `ref` names, on its planning Canvas. No engine
 * and no composition: the project, the canvas, and its chat in a panel that
 * opens from the canvas's corner. The layout
 * provider is only the editor's stored view settings, so the Edit and Board
 * tabs pick the workspace the editor opens on and the Media panel keeps the
 * editor's height.
 */
export function ProjectCanvasPage() {
  const ref = useProjectRef();
  const navigate = useNavigate();
  const location = useLocation();

  // As in ProjectPage: the lookup is held on what it already answered, so
  // rewriting the URL to the id does not tear the page down and build it again.
  let resolvedId = '';
  const target = createMemo<string>((previous) => {
    const next = ref();
    return previous && next === resolvedId ? previous : next;
  }, '');
  const [project] = createResource(target, resolveProject);

  createEffect(() => {
    const id = project()?.id;
    if (!id) return;
    resolvedId = id;
    if (id !== ref()) navigate(canvasRoute(id), { replace: true, state: location.state });
  });

  // The sidebar lives outside the project below, so moving between projects
  // keeps it (its scroll, a rename in progress); renaming the open project
  // from it goes through that project, for the top bar to follow.
  const [open, setOpen] = createSignal<ProjectContextValue | null>(null);

  return (
    <div class="cutroom-app cutroom-canvas-page">
      <ProjectsSidebarCommands />
      <ProjectsSidebar collapsible activeId={project()?.id} onRenameActive={(name) => open()?.rename(name) ?? Promise.resolve()} />
      <Show when={!project.loading}>
        <Show when={project()} keyed fallback={<Navigate href="/" state={{ missing: target() }} />}>
          {(found) => (
            <ProjectProvider project={found}>
              <LayoutProvider>
                <CanvasWorkspace onProject={setOpen} />
              </LayoutProvider>
            </ProjectProvider>
          )}
        </Show>
      </Show>
    </div>
  );
}

/** The page inside one project: its top bar and the canvas with the agent in its corner, on one session and view. */
function CanvasWorkspace(props: { onProject(project: ProjectContextValue | null): void }) {
  const project = useProject();
  const session = createCanvasSession({ projectId: project.id(), dir: project.dir });
  const view = createCanvasView(project.id());

  props.onProject(project);
  onCleanup(() => props.onProject(null));

  // Tools can tell "the user is on this project's Canvas" from "no project open".
  onCleanup(setCanvasSession({ dir: project.dir, projectId: project.id() }));

  // Main's open project is this one (its pin, the tray), as in the editor. Held
  // per folder: a draft saved elsewhere lets go of the old one and takes the new.
  createEffect(() => {
    const dir = project.dir();
    if (!dir) return;
    onCleanup(watchProject(dir, () => { }));
  });

  // This is the surface the project reopens on.
  onMount(() => setProjectSurface(project.id(), 'canvas'));

  // Leaving waits for what the canvas still owes the disk. A failed save does
  // not hold the user here: the session keeps its unsaved state to restore.
  let leaving = false;
  useBeforeLeave((event) => {
    if (!session.saving()) return;
    event.preventDefault();
    if (leaving) return;
    leaving = true;
    void session.flush()
      .catch((error: Error) => toast.error('The canvas could not be saved', { description: error.message }))
      .finally(() => {
        leaving = false;
        event.retry(true);
      });
  });

  return (
    <>
      <CanvasPageTopBar />
      <div class="cutroom-canvas-body">
        <main class="cutroom-canvas-main" aria-label="Canvas">
          <CanvasSurface session={session} view={view} onAsk={openBuddyChat} />
          <AgentBuddy session={session} view={view} />
        </main>
      </div>
    </>
  );
}
