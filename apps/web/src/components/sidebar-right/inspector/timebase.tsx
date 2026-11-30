/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Show, createMemo } from "solid-js";
import { toast } from "somoto";
import { useWorld } from "@diffusionstudio/koota-solid";
import { frameRateSetting, parseFrameRate } from "@diffusionstudio/runtime";
import { ControlRow } from "@/components/ui/control-group";
import { PanelSection } from "@/components/ui/panel-section";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectPortal,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEditor } from "@/engine/hooks";
import { useProjectConfig } from "@/engine/project-config";
import { listClipNames, timebaseChangeNote, timebaseLabel, timebaseOptions, timebaseStep } from "@/engine/timebase";
import { createHeldDialog } from "@/lib/held-dialog";

import type { Rational } from "@diffusionstudio/runtime";
import type { TimebaseStep } from "@/engine/timebase";

/** A rate as the select holds it: the setting's spelling, a string the options compare by. */
const key = (rate: Rational) => String(frameRateSetting(rate));

/**
 * The project's timebase: the rate its timeline counts frames in. Picking
 * another puts the stage up again at it; with clips cut it asks first, and it
 * refuses while a clip would be shorter than a frame there.
 */
export function TimebaseSettings() {
  const world = useWorld();
  const editor = useEditor();
  const config = useProjectConfig();
  const current = () => config()?.frameRate() ?? { num: 30, den: 1 };
  const options = createMemo(() => timebaseOptions(current()).map(key));
  // What the dialog asks about stays while it fades out, so it does not turn into the other one on its way.
  const dialog = createHeldDialog<{ rate: Rational; step: Exclude<TimebaseStep, { kind: "none" | "apply" }> }>();
  const pending = dialog.content;

  const apply = (rate: Rational) => {
    dialog.close();
    void config()?.setFrameRate(rate).catch((error: Error) =>
      toast.error("Could not change the timebase", { description: error.message }));
  };

  const choose = (value: string | null) => {
    const rate = value ? parseFrameRate(value) : undefined;
    if (!rate) return;
    const step = timebaseStep(world, rate);
    if (step.kind === "none") return;
    if (step.kind === "apply") apply(rate);
    else dialog.show({ rate, step });
  };

  const refused = () => {
    const state = pending();
    return state?.step.kind === "refuse" ? state.step.collapsing : null;
  };
  const framed = () => {
    const state = pending();
    return state?.step.kind === "confirm" ? state.step.framed : [];
  };

  return (
    <PanelSection title="Timebase">
      <ControlRow label="Frame rate">
        <Select
          value={key(current())}
          options={options()}
          onChange={choose}
          itemComponent={(itemProps) => (
            <SelectItem item={itemProps.item}>{timebaseLabel(parseFrameRate(itemProps.item.rawValue)!)}</SelectItem>
          )}
        >
          <SelectTrigger aria-label="Timebase">
            <SelectValue>{timebaseLabel(current())}</SelectValue>
          </SelectTrigger>
          <SelectPortal>
            <SelectContent />
          </SelectPortal>
        </Select>
      </ControlRow>

      <AlertDialog open={dialog.open()} onOpenChange={(open) => !open && dialog.close()}>
        <AlertDialogContent>
          <Show
            when={refused()}
            fallback={
              <>
                <AlertDialogHeader>
                  <AlertDialogTitle>Change the timebase to {pending() ? timebaseLabel(pending()!.rate) : ""}?</AlertDialogTitle>
                  <AlertDialogDescription>{timebaseChangeNote(world, framed())}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <Button variant="secondary" onClick={() => dialog.close()}>Cancel</Button>
                  <Button onClick={() => pending() && apply(pending()!.rate)}>Change timebase</Button>
                </AlertDialogFooter>
              </>
            }
          >
            {(collapsing) => (
              <>
                <AlertDialogHeader>
                  <AlertDialogTitle>Some clips are shorter than a frame at {pending() ? timebaseLabel(pending()!.rate) : ""}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {listClipNames(world, collapsing())} would start and end on the same frame and disappear. Lengthen {collapsing().length > 1 ? "them" : "it"}, or pick a higher rate.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <Button variant="secondary" onClick={() => { editor.select(collapsing()); dialog.close(); }}>
                    Select {collapsing().length > 1 ? "them" : "it"}
                  </Button>
                  <Button onClick={() => dialog.close()}>OK</Button>
                </AlertDialogFooter>
              </>
            )}
          </Show>
        </AlertDialogContent>
      </AlertDialog>
    </PanelSection>
  );
}
