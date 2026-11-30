/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The editor's Canvas tab: the project's planning Canvas drawn over the
// editor, below its top bar, with the editor kept running underneath (its
// engine and world, its undo history, the playhead, the timeline's scroll),
// so Canvas and Edit switch at once. It looks like the Canvas page's body,
// which is the same CanvasBody without an editor under it.
//
// While it is open the engine hears none of its keys or pastes and nothing
// plays on (canvas-overlay-data.ts), the editor under it is inert, and
// tools are told the user is on the Canvas. Media dropped on it is linked
// into the editor's own library. Whether it is open is
// project-canvas/canvas-overlay-state.ts.

import { Show, createEffect, createMemo, createRoot, getOwner, on, untrack } from "solid-js";
import { useLocation } from "@solidjs/router";
import { toast } from "somoto";
import { useWorld } from "@diffusionstudio/koota-solid";
import { Library } from "@diffusionstudio/runtime";

import { useLayout } from "@/context/layout";
import { useProject } from "@/context/project";
import { setCanvasSession } from "@/dapi/canvas-session-slot";
import { waitForEditorSession } from "@/dapi/session";
import { createEditorCanvasImports } from "@/project-canvas/canvas-import";
import { canvasOverlayOpen, closeCanvasOverlay, followCanvasOverlay } from "@/project-canvas/canvas-overlay-state";
import { createCanvasSession } from "@/project-canvas/canvas-session";
import { createCanvasView } from "@/project-canvas/canvas-view";
import { setProjectSurface } from "@/project-canvas/surface-preference";

import { AgentBuddy, openBuddyChat } from "./agent-buddy";
import { CanvasSurface } from "./canvas-surface";
import { coverEditor, coveredLibrary } from "./canvas-overlay-data";
import { ProjectsSidebar, ProjectsSidebarCommands, ProjectsSidebarToggle, projectsSidebarOpen } from "./projects-sidebar";

import "./shell.css";

import type { CanvasSession, CanvasView } from "@/project-canvas/types";

/** The canvas with the agent in its corner: the body of the Canvas page, and of the Canvas over the editor. */
export function CanvasBody(props: { session: CanvasSession; view: CanvasView }) {
  return (
    <div class="cutroom-canvas-body">
      <main class="cutroom-canvas-main" aria-label="Canvas">
        <CanvasSurface session={props.session} view={props.view} onAsk={openBuddyChat} />
        <AgentBuddy session={props.session} view={props.view} />
      </main>
    </div>
  );
}

/** The projects sidebar's button, in the editor's top bar while the Canvas is open with its sidebar hidden: where the Canvas page has it. */
export function CanvasOverlaySidebarToggle() {
  return (
    <Show when={canvasOverlayOpen() && !projectsSidebarOpen()}>
      <ProjectsSidebarToggle />
    </Show>
  );
}

type HeldCanvas = { session: CanvasSession; view: CanvasView; dispose(): void };

/**
 * The Canvas over the editor. Mounted once by the editor, as the last child
 * of its `.cutroom-canvas-host`, beside the editor's body, which is inert
 * while `canvasOverlayOpen()`.
 */
export function CanvasOverlay() {
  const project = useProject();
  const world = useWorld();
  const { uiVisible } = useLayout();
  const location = useLocation();
  const owner = getOwner();
  let layer: HTMLDivElement | undefined;

  // The editor's library is loaded under the Canvas the whole time: a
  // library of the Canvas's own would have its clips dropped by the
  // editor's next manifest write.
  const editor = {
    dir: () => untrack(project.dir),
    library: () => world.get(Library),
    loaded: (dir: string) => waitForEditorSession(dir, new AbortController().signal),
  };

  // Made the first time the Canvas opens and kept as long as the editor, so
  // its undo history, its selection and what it owes the disk outlive a
  // trip to Edit. In a root of its own, for it to finish saving after the
  // editor is gone.
  const canvas = followCanvasOverlay<HeldCanvas>({
    make: () =>
      createRoot(
        (dispose) => ({
          session: createCanvasSession({
            projectId: untrack(project.id),
            dir: project.dir,
            imports: createEditorCanvasImports((dir) => coveredLibrary(editor, dir)),
          }),
          view: createCanvasView(untrack(project.id)),
          dispose,
        }),
        owner,
      ),
    opened: (held) => {
      const uncover = coverEditor(world, layer?.parentElement, layer);
      // The editor stays the tools' too, for the same project under it.
      const unpublish = setCanvasSession({ dir: project.dir, projectId: untrack(project.id) });
      // What had the focus (the tab just clicked, a timeline row) is under
      // the Canvas now: the page has it, and with it the canvas's keys, as
      // when the Canvas page opens.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && !layer?.contains(focused)) focused.blur();
      return () => {
        uncover();
        unpublish();
        // A card playing as the Canvas closes stops with it, and does not
        // start again by itself when the Canvas comes back.
        held.view.setPlaying(null);
      };
    },
    remember: (surface) => setProjectSurface(untrack(project.id), surface),
    // Leaving the editor waited for the project's saves, the canvas's among
    // them; anything still owed is written before the session lets go.
    release: (held) =>
      void held.session
        .flush()
        .catch((error: Error) => toast.error("The canvas could not be saved", { description: error.message }))
        .finally(held.dispose),
  });

  // The layer stays once shown, inert and not drawn while closed, so the
  // sidebar's list and scroll are there at once the next time.
  const shown = createMemo((before: boolean) => before || canvasOverlayOpen(), false);

  // Hiding the UI (⌘\) takes the top bar and its tabs away: what is left is
  // the editor, not a Canvas with no way back.
  createEffect(() => {
    if (!uiVisible()) closeCanvasOverlay();
  });

  // A navigation that lands on this editor again is a way to the editor:
  // the `open` tool (which "takes the user to the editor"), a chat opened
  // from the Chats menu. Only its state tells it from staying put.
  createEffect(on(() => location.state, closeCanvasOverlay, { defer: true }));

  return (
    <Show when={shown()}>
      <div ref={layer} class="cutroom-canvas-overlay" inert={!canvasOverlayOpen()}>
        <Show when={canvasOverlayOpen()}>
          <ProjectsSidebarCommands />
        </Show>
        <ProjectsSidebar
          collapsible
          activeId={project.id()}
          onRenameActive={(name) => project.rename(name)}
          menuProjectId={project.id()}
          inView={canvasOverlayOpen()}
          onOpenActive={(destination) => {
            if (destination === "edit") closeCanvasOverlay();
          }}
        />
        <Show when={canvas()} keyed>
          {(open) => <CanvasBody session={open.session} view={open.view} />}
        </Show>
      </div>
    </Show>
  );
}
