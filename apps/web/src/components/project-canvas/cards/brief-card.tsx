/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Brief: the project's brief.md (where the script and the shot plan
// live, and where agents write them) as a page on the canvas. It shows the
// file as it is now, live when an agent writes it, and edits in place: Save
// writes over the version it showed, and a newer one on disk is kept and
// shown instead of being overwritten.

import { Show, createSignal, onMount, untrack } from "solid-js";
import { toast } from "somoto";

import { MarkdownLite } from "./markdown";
import { useCardEnv } from "./card-context";

import type { CanvasFileItem } from "@diffusionstudio/dapi";

export function BriefCard(props: { item: CanvasFileItem }) {
  const env = useCardEnv();
  const editing = () => env.view.editing() === props.item.id;
  const brief = () => env.session.brief();
  const [saving, setSaving] = createSignal(false);
  let input: HTMLTextAreaElement | undefined;

  const start = () => env.view.setEditing(props.item.id);
  const stop = () => {
    if (env.view.editing() === props.item.id) env.view.setEditing(null);
  };

  const save = async () => {
    if (!input || saving()) return;
    const text = input.value;
    if (text === (brief().text ?? "")) {
      stop();
      return;
    }
    setSaving(true);
    try {
      await env.session.saveBrief(text);
      if ((env.session.brief().text ?? "") !== text) {
        toast("brief.md changed on disk", { description: "The newer version is shown. Your edit was not saved; copy it in again if it still applies." });
      }
      stop();
    } catch (error) {
      toast.error("Could not save brief.md", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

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
          <button type="button" class="cutroom-plan-button" data-canvas-interactive onClick={stop}>
            Cancel
          </button>
          <button type="button" class="cutroom-plan-button" data-canvas-interactive style={{ background: "var(--primary)", "box-shadow": "none", color: "#fff" }} disabled={saving()} onClick={() => void save()}>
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
        <BriefEditor ref={(node) => (input = node)} text={brief().text ?? ""} onSave={() => void save()} onCancel={stop} />
      </Show>
    </div>
  );
}

function BriefEditor(props: { ref: (node: HTMLTextAreaElement) => void; text: string; onSave: () => void; onCancel: () => void }) {
  let input!: HTMLTextAreaElement;
  onMount(() => {
    props.ref(input);
    input.focus({ preventScroll: true });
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
