/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ToolType } from "@diffusionstudio/runtime";
import { Show } from "solid-js";
import { LOCAL_MODE } from "@/lib/environment";
import { AutoCaptionsCommand } from "./auto-captions";
import { CleanUpCommand } from "./clean-up";
import { EditWithPromptCommand } from "./edit-with-prompt";
import { ExportCurrentFrameCommand } from "./export-current-frame";
import { ExportVideoCommand } from "./export-video";
import { GenerateCommand } from "./generate";
import { LayerToggleCommands } from "./layer-toggles";
import { MakeEditableCommand } from "./make-editable";
import { TrackCommands } from "./tracks";
import { MakeVideoCommand } from "./make-video";
import { MediaAssetCommands } from "./media-asset";
import { ProjectFolderCommands } from "./project-folder";
import { RemoveBackgroundCommand } from "./remove-background";
import { RemoveSilenceCommand } from "./remove-silence";
import { RerunCommand } from "./rerun";
import { ReuseSettingsCommand } from "./reuse-settings";
import { ShortcutCommands } from "./shortcuts";
import { ToolCommand } from "./tool";
import { UpscaleCommand } from "./upscale";
import { WindowCommands } from "./window";

export { CommandBar } from "./command-bar";
export { CommandPalette } from "./palette";
export { CANVAS_MENU, CommandContextMenu, NodeContextMenu, TIMELINE_HEADER_MENU, TIMELINE_MENU } from "./node-menu";
export { useMakeEditableNotices } from "./make-editable";
export { ReloadWindowCommand } from "./reload-window";
export { SendFeedbackCommand } from "./send-feedback";

/**
 * The canvas's commands: what to generate, what the selected media can be
 * run through, the toolbar's tools, the keyboard shortcuts, where else
 * the project folder can be opened, and the panels around the canvas.
 */
export function CanvasCommands() {
  return (
    <>
      <Show when={!LOCAL_MODE}>
        <GenerateCommand mode="IMAGE" />
        <GenerateCommand mode="VIDEO" />
        <GenerateCommand mode="VOICE" />
        <GenerateCommand mode="AUDIO" />
        <EditWithPromptCommand />
        <MakeVideoCommand />
        <RerunCommand />
        <ReuseSettingsCommand />
        <UpscaleCommand />
        <RemoveBackgroundCommand />
      </Show>
      <AutoCaptionsCommand />
      <RemoveSilenceCommand />
      <MediaAssetCommands />
      <CleanUpCommand />
      <ExportVideoCommand />
      <ExportCurrentFrameCommand />
      <ToolCommand tool={ToolType.MOVE} />
      <ToolCommand tool={ToolType.HAND} />
      <ToolCommand tool={ToolType.OBJECT_MASK} />
      <ToolCommand tool={ToolType.SCENE} />
      <ToolCommand tool={ToolType.RECT} />
      <ToolCommand tool={ToolType.ELLIPSE} />
      <ToolCommand tool={ToolType.POLYGON} />
      <ToolCommand tool={ToolType.PEN} />
      <ToolCommand tool={ToolType.TEXT} />
      <ShortcutCommands />
      <LayerToggleCommands />
      <MakeEditableCommand />
      <TrackCommands />
      <ProjectFolderCommands />
      <WindowCommands />
    </>
  );
}
