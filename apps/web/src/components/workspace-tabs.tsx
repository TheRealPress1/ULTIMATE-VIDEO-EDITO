/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, onMount } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { WORKSPACES, useLayout } from "@/context/layout";
import { useProject } from "@/context/project";
import { projectRoute } from "@/hooks/use-project-route";
import { canvasOverlayOpen, closeCanvasOverlay, currentTab, openCanvasOverlay, tabAction, type TabPlace, type WorkspaceTab } from "@/project-canvas/canvas-overlay-state";
import { setProjectSurface } from "@/project-canvas/surface-preference";

const TABS: readonly WorkspaceTab[] = ["canvas", ...WORKSPACES];
const LABELS: Record<WorkspaceTab, string> = { canvas: "Canvas", edit: "Edit", board: "Board" };
// "Board" is the canvas of scenes; the word Canvas now names the planning page.
const TITLES: Partial<Record<WorkspaceTab, string>> = { canvas: "Planning canvas", board: "Scenes" };

/**
 * Canvas is the project's planning board; Edit is the program monitor and
 * timeline; Board is the canvas of scenes with the drawing tools. In the
 * editor, Canvas opens over the editor, which keeps running under it, and
 * Edit and Board take it away again (what the tabs do is tabAction, in
 * canvas-overlay-state.ts). `onCanvas` is the Canvas page's own bar: that
 * page has no editor, so Edit and Board pick the workspace and then open one.
 */
export function WorkspaceTabs(props: { onCanvas?: boolean }) {
  const { workspace, setWorkspace } = useLayout();
  const project = useProject();
  const navigate = useNavigate();
  const location = useLocation();
  const place = (): TabPlace => ({ onCanvasPage: props.onCanvas === true, overlayOpen: canvasOverlayOpen(), workspace: workspace() });
  const current = () => currentTab(place());

  // The editor came up for this project: that is the surface it reopens on.
  // The Canvas over it records its own comings and goings (canvas-overlay.tsx).
  onMount(() => {
    if (!props.onCanvas) setProjectSurface(project.id(), "edit");
  });

  const select = (tab: WorkspaceTab) => {
    const action = tabAction(tab, place());
    switch (action.type) {
      case "stay":
        return;
      case "open-overlay":
        openCanvasOverlay();
        return;
      case "workspace":
        // The workspace first, so the editor is on it by the time the Canvas lifts.
        setWorkspace(action.workspace);
        if (action.close) closeCanvasOverlay();
        return;
      case "open-editor": {
        const id = project.id();
        setWorkspace(action.workspace);
        setProjectSurface(id, "edit");
        navigate(projectRoute(id), { state: location.state });
      }
    }
  };

  return (
    <div class="cutroom-workspaces" role="tablist" aria-label="Workspace">
      <For each={TABS}>
        {(id) => (
          <button
            type="button"
            role="tab"
            aria-selected={current() === id}
            class="cutroom-workspace-tab"
            classList={{ "is-active": current() === id }}
            title={TITLES[id]}
            onClick={() => select(id)}
          >
            {LABELS[id]}
          </button>
        )}
      </For>
    </div>
  );
}
