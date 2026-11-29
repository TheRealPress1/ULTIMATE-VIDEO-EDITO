/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { CutroomMark } from "@/components/cutroom-mark";
import { ProjectMenu } from "@/components/sidebar-left/project-menu";
import { isWindowsDesktop } from "@/projects";

/**
 * The mark as a button: in a project it opens the project menu (the Windows
 * title bar carries that menu itself), elsewhere it goes Home. The top bar
 * and the projects sidebar draw it, one at a time (brand-host.ts).
 */
export function BrandButton(props: { projectId?: string }) {
  const navigate = useNavigate();
  return (
    <Show when={props.projectId && !isWindowsDesktop()} fallback={
      <button type="button" class="cutroom-brand-menu outline-none focus-ring" aria-label="Home" title="Home" onClick={() => navigate("/")}><CutroomMark class="cutroom-brand-mark" /></button>
    }>
      <ProjectMenu class="cutroom-brand-menu outline-none focus-ring" label="Menu">
        <CutroomMark class="cutroom-brand-mark" />
      </ProjectMenu>
    </Show>
  );
}
