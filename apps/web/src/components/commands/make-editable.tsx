/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// "Make clips editable": the command over clips the project's code renders
// from a list, and the toasts that offer it (see engine/make-editable).

import { toast } from "somoto";
import { useQuery, useWorld } from "@diffusionstudio/koota-solid";
import { Mapped } from "@diffusionstudio/runtime";
import { activeChatId, draft, draftKey, setDraftText, setSidebarTab } from "@/agent-chat/store";
import { useCommand } from "@/context/commands";
import { useLayout } from "@/context/layout";
import { useProject } from "@/context/project";
import { useSelection } from "@/engine";
import { getSpellOutHost, makeEditable, offersMakeEditable, refusalNotice, withPrompt } from "@/engine/make-editable";

import type { Entity } from "koota";
import type { Notice } from "@/engine/make-editable";

/**
 * What the editor says about clips a list renders: the refusal of a hand edit
 * to them, with its way out, and what making them editable came to. Used
 * where the page's project and layout are, since asking the agent puts the
 * request in that project's chat and shows it.
 */
export function useMakeEditableNotices() {
  const world = useWorld();
  const project = useProject();
  const layout = useLayout();

  // The request goes in the chat's message box, after anything typed there, unsent.
  const askAgent = (prompt: string) => {
    const key = draftKey(project.id(), activeChatId(project.id()));
    setDraftText(key, withPrompt(draft(key).text, prompt));
    if (!layout.uiVisible()) layout.toggleUI();
    setSidebarTab("chat");
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-chat-composer]")?.focus());
  };

  const spellOut = async (entities: Entity[]) => {
    const host = getSpellOutHost(world);
    if (!host) return;
    const notice = await makeEditable(world, entities, host);
    if (notice) show(notice);
  };

  const show = (notice: Notice) => {
    const action = notice.action;
    const options = {
      description: notice.description,
      ...(action ? {
        action: {
          label: action.label,
          onClick: () => (action.kind === "make-editable" ? void spellOut(action.entities) : askAgent(action.prompt)),
        },
      } : {}),
    };
    if (notice.tone === "success") toast.success(notice.title, options);
    else toast.error(notice.title, options);
  };

  return {
    /** A hand edit to `entities` was refused: the project generates them. */
    refused: (entities: Entity[]) => show(refusalNotice(world, entities)),
    makeEditable: spellOut,
  };
}

/** "Make clips editable" over the selection, where it holds clips a list renders. */
export function MakeEditableCommand() {
  const world = useWorld();
  const { nodes } = useSelection();
  // Followed so the offer comes and goes with a spell-out and its undo.
  const listed = useQuery(Mapped);
  const notices = useMakeEditableNotices();

  useCommand({
    id: "make-editable",
    title: "Make clips editable",
    group: "Object",
    icon: "lock-open",
    keywords: ["spell out", "unroll", "list", "map", "generated", "template", "edit by hand", "editable"],
    available: () => {
      listed();
      return offersMakeEditable(world, nodes());
    },
    run: () => void notices.makeEditable(nodes()),
  });

  return null;
}
