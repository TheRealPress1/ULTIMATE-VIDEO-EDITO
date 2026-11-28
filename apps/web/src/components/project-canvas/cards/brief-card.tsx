/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Brief: the project's brief.md (where the script and the shot plan
// live, and where agents write them) as a page on the canvas. It shows the
// file as it is now, live when an agent writes it, and edits in place. The
// typing is kept the way a note's is (openBriefDraft): Save writes it, and
// so do blur and the editor closing any way but Cancel or Escape. Every
// save writes over the version the typing started from, so a newer one on
// disk is kept instead of being overwritten, and the typing stays in the
// editor with a way to copy it.

import { Show, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { toast } from "somoto";

import { openBriefDraft } from "@/project-canvas/canvas-session-data";

import { MarkdownLite } from "./markdown";
import { useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";
import type { BriefDraft, BriefDraftEvents } from "@/project-canvas/canvas-session-data";

const copyAction = (text: string) => ({
  label: "Copy my text",
  onClick: () => void navigator.clipboard.writeText(text).catch((error: Error) => toast.error("Could not copy the text", { description: error.message })),
});

// Told after the fact (a press elsewhere, the page leaving) the editor may be gone: the text then lives only in the toast.
const draftEvents: BriefDraftEvents = {
  onConflict: (text, open) =>
    toast("brief.md changed on disk while you were typing", {
      description: open
        ? "Your text was not saved and is still in the editor. Copy it, then Cancel to see the newer version."
        : "Your text was not saved, so the newer version is kept. Copy your text to put back what still applies.",
      duration: 20_000,
      action: copyAction(text),
    }),
  onError: (error, text, open) =>
    toast.error("Could not save brief.md", {
      description: `${error instanceof Error ? error.message : String(error)}${open ? "" : " Your text was not saved."}`,
      ...(open ? {} : { duration: 20_000, action: copyAction(text) }),
    }),
};

export function BriefCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const editing = () => env.view.editing() === props.item.id;
  const brief = () => env.session.brief();
  const [saving, setSaving] = createSignal(false);
  let draft: BriefDraft | undefined;

  const start = () => env.view.setEditing(props.item.id);
  const stop = () => {
    if (env.view.editing() === props.item.id) env.view.setEditing(null);
  };
  const cancel = () => {
    draft?.cancel();
    stop();
  };

  const save = async () => {
    const open = draft;
    if (!open || saving()) return;
    setSaving(true);
    try {
      // A conflict or an error keeps the editor open with the typing; the draft has said why.
      if ((await open.save()) && draft === open) stop();
    } finally {
      setSaving(false);
    }
  };

  // Pressing Save or Cancel must not take the focus from the typing first: blur saves it, and Cancel means not to.
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  return (
    <div class="cutroom-plan-brief">
      <div class="cutroom-plan-brief-head">
        <strong>Brief</strong>
        <span>brief.md</span>
        <Show
          when={editing()}
          fallback={
            <button type="button" class="cutroom-plan-button" data-canvas-interactive onClick={start}>
              Edit
            </button>
          }
        >
          <button type="button" class="cutroom-plan-button" data-canvas-interactive onMouseDown={keepFocus} onClick={cancel}>
            Cancel
          </button>
          <button
            type="button"
            class="cutroom-plan-button"
            data-canvas-interactive
            style={{ background: "var(--primary)", "box-shadow": "none", color: "#fff" }}
            disabled={saving()}
            onMouseDown={keepFocus}
            onClick={() => void save()}
          >
            Save
          </button>
        </Show>
      </div>
      <Show
        when={editing()}
        fallback={
          <div class="cutroom-plan-brief-body" data-canvas-scroll>
            <Show
              when={brief().exists && brief().text?.trim()}
              fallback={<p class="cutroom-plan-brief-empty">No brief yet. Ask the agent to write a script from this canvas, or click Edit to start one.</p>}
            >
              <MarkdownLite text={brief().text ?? ""} />
            </Show>
          </div>
        }
      >
        <BriefEditor
          text={brief().text ?? ""}
          onDraft={(open) => (draft = open)}
          onSave={() => void save()}
          onCancel={cancel}
        />
      </Show>
    </div>
  );
}

function BriefEditor(props: { text: string; onDraft: (draft: BriefDraft | undefined) => void; onSave: () => void; onCancel: () => void }) {
  const env = useCardEnv();
  let input!: HTMLTextAreaElement;
  let draft: BriefDraft | undefined;
  onMount(() => {
    // Opened in the same tick as the textarea's text, so its base is the version that text came from.
    draft = openBriefDraft(env.session, () => input.value, draftEvents);
    props.onDraft(draft);
    input.focus({ preventScroll: true });
  });
  // Typing ended from elsewhere (a press on the canvas, another note, the page leaving) still keeps what was typed.
  onCleanup(() => {
    draft?.close();
    props.onDraft(undefined);
  });
  return (
    <textarea
      ref={input}
      class="cutroom-plan-brief-input"
      // What it starts with: an agent writing brief.md meanwhile must not overwrite the typing.
      value={untrack(() => props.text)}
      spellcheck
      aria-label="brief.md"
      data-canvas-scroll
      onInput={() => draft?.input()}
      onBlur={() => void draft?.commit()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          props.onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          props.onSave();
        }
      }}
      onDblClick={(event) => event.stopPropagation()}
    />
  );
}
