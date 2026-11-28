/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, onMount } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { WORKSPACES, useLayout, type Workspace } from "@/context/layout";
import { useProject } from "@/context/project";
import { projectRoute } from "@/hooks/use-project-route";
import { canvasRoute, setProjectSurface } from "@/project-canvas/surface-preference";

type Tab = "canvas" | Workspace;

const TABS: readonly Tab[] = ["canvas", ...WORKSPACES];
const LABELS: Record<Tab, string> = { canvas: "Canvas", edit: "Edit", board: "Board" };
// "Board" is the canvas of scenes; the word Canvas now names the planning page.
const TITLES: Partial<Record<Tab, string>> = { canvas: "Planning canvas", board: "Scenes" };

/**
 * Canvas is the project's planning board, a page of its own; Edit is the
 * program monitor and timeline; Board is the canvas of scenes with the
 * drawing tools. Edit and Board are the editor's workspaces, so from the
 * Canvas they pick the workspace and then open the editor. `onCanvas` is
 * the Canvas page's own bar; the editor leaves it out.
 */
export function WorkspaceTabs(props: { onCanvas?: boolean }) {
  const { workspace, setWorkspace } = useLayout();
  const project = useProject();
  const navigate = useNavigate();
  const location = useLocation();
  const current = (): Tab => (props.onCanvas ? "canvas" : workspace());

  // The editor came up for this project: that is the surface it reopens on.
  onMount(() => {
    if (!props.onCanvas) setProjectSurface(project.id(), "edit");
  });

  const select = (tab: Tab) => {
    if (tab === current()) return;
    const id = project.id();
    if (tab === "canvas") {
      setProjectSurface(id, "canvas");
      navigate(canvasRoute(id), { state: location.state });
      return;
    }
    setWorkspace(tab);
    if (!props.onCanvas) return;
    setProjectSurface(id, "edit");
    navigate(projectRoute(id), { state: location.state });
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
