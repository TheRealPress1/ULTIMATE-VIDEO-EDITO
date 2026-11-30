/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Canvas page's top bar: the app's navigation as on Home (the mark goes
// Home: the project menu is the editor's; the sidebar carries it), the
// button that shows the projects sidebar while it is hidden (shown, the
// sidebar has it), the project's name to rename in place and the draft
// badge (⌘S saves), and at the right Canvas | Edit | Board, where the
// editor has them too.

import { Show } from "solid-js";

import { WorkspaceTabs } from "@/components/workspace-tabs";
import { DraftBadge, ProjectNameInput } from "@/components/sidebar-left/sidebar-left";
import { TopBar } from "@/components/top-bar/top-bar";

import { ProjectsSidebarToggle, projectsSidebarOpen } from "./projects-sidebar";

export function CanvasPageTopBar() {
  return (
    <TopBar end={<WorkspaceTabs onCanvas />}>
      <span class="cutroom-topbar-rule" aria-hidden="true" />
      <Show when={!projectsSidebarOpen()}>
        <ProjectsSidebarToggle />
      </Show>
      <ProjectNameInput class="cutroom-topbar-name w-auto field-sizing-content" />
      <DraftBadge />
    </TopBar>
  );
}
