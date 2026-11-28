/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the Canvas page's agent is told with each message, what its empty
// chat suggests, and what its button in the canvas's corner says. The context goes to the model only (never into the
// transcript): the surface the user is on, the selected cards with ids and
// absolute paths, and the card playing with its time, so "this clip" and
// "this moment" need no canvas_read first. The chip is the user's view of
// the same thing. The component is agent-buddy.tsx.

import { TURN_CONTEXT_MAX } from "@diffusionstudio/agent-chat";
import { resolveItemPath } from "@diffusionstudio/dapi";

import type { CanvasItem } from "@diffusionstudio/dapi";

export type TurnContextInput = {
  projectName: string;
  /** The project folder, for absolute paths; "" while a draft's folder moves. */
  projectDir: string;
  /** Everything on the canvas, for the counts. */
  items: readonly CanvasItem[];
  /** The selected cards still on the canvas, in the order they were selected. */
  selected: readonly CanvasItem[];
  /** The card playing inline and where in its file (seconds), or null. */
  playing: { item: CanvasItem; time: number } | null;
  /** The context's cap; the protocol's by default. */
  max?: number;
};

export type TurnContext = { text: string; chip?: string; key?: string; base?: string };

/** How agent-facing text names the page (never "canvas" alone: to the agent that can mean the stage). */
export const CANVAS_SURFACE_LINE = "The user is on the project's planning Canvas (canvas.json), not the stage or the Board.";

/** The last line of `base`: the selection is there, it is just not sent this time. */
export const LEFT_OUT_LINE = "What the user has selected or playing is left out of this message (they removed it, or it went with an earlier one).";

const NAME_MAX = 80;
const LINE_MAX = 400;
const CHIP_SUBJECT_MAX = 40;

/** `text` on one line, cut to `max` characters with an ellipsis. */
export function snippet(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1)).trimEnd()}…` : line;
}

/** The last segment of a path; a folder's trailing "/" is not a segment. */
export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed || path;
}

/** Seconds as the agent's tools take them: "14.20 s". */
const seconds = (value: number): string => `${value.toFixed(2)} s`;

/** Seconds as a person reads them: "0:42", "1:02:03". */
export function clock(value: number): string {
  const total = Math.max(0, Math.floor(value));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** What a card is called: a file's name, a note's first words, a section's title, a link's title. */
export function itemName(item: CanvasItem): string {
  switch (item.type) {
    case "file":
      return snippet(item.name?.trim() || baseName(item.path), NAME_MAX);
    case "note":
      return snippet(item.text, NAME_MAX) || "Empty note";
    case "section":
      return snippet(item.title, NAME_MAX) || "Untitled section";
    case "link":
      return snippet(item.title?.trim() || item.site?.trim() || item.url, NAME_MAX);
  }
}

function subclip(item: CanvasItem): string {
  if (item.type !== "file" || (item.in === undefined && item.out === undefined)) return "";
  const parts = [item.in !== undefined ? `in ${seconds(item.in)}` : "", item.out !== undefined ? `out ${seconds(item.out)}` : ""];
  return `, subclip ${parts.filter(Boolean).join(" ")}`;
}

/**
 * One card for the agent: id, type, name, and where it points (absolute
 * path, subclip, URL). The id, name and path come from canvas.json, which a
 * shared project can craft (a path may hold newlines), so they are quoted:
 * none can start a line of its own in a note the agent trusts as the app's.
 */
export function describeItem(item: CanvasItem, projectDir: string): string {
  const id = JSON.stringify(item.id);
  const name = JSON.stringify(itemName(item));
  let line: string;
  switch (item.type) {
    case "file":
      line = `${id} file ${item.kind} ${name}: ${JSON.stringify(resolveItemPath(item.path, projectDir))}${subclip(item)}`;
      break;
    case "link":
      line = `${id} link ${name}: ${item.url}`;
      break;
    default:
      line = `${id} ${item.type} ${name}`;
  }
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
}

const PLURALS: Record<CanvasItem["type"], [string, string]> = {
  note: ["note", "notes"],
  section: ["section", "sections"],
  file: ["file", "files"],
  link: ["link", "links"],
};

const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

/** "14 items (6 notes, 4 files, 3 sections, 1 link)", or that it is empty. */
export function describeContents(items: readonly CanvasItem[]): string {
  if (items.length === 0) return "The canvas is empty.";
  const byType = new Map<CanvasItem["type"], number>();
  for (const item of items) byType.set(item.type, (byType.get(item.type) ?? 0) + 1);
  const parts = [...byType].sort((a, b) => b[1] - a[1]).map(([type, n]) => count(n, PLURALS[type]));
  return `On the canvas: ${count(items.length, ["item", "items"])} (${parts.join(", ")}).`;
}

/**
 * The turn's context and its chip. The text stays under `max` by listing
 * fewer selected cards (saying how many more there are) rather than
 * cutting a line in half; the chip is left out when nothing is selected or
 * playing, as there is nothing for it to point at.
 */
export function buildTurnContext(input: TurnContextInput): TurnContext {
  const max = input.max ?? TURN_CONTEXT_MAX;
  const head = [CANVAS_SURFACE_LINE];
  head.push(input.projectDir ? `Project ${JSON.stringify(input.projectName)}: ${input.projectDir}` : `Project ${JSON.stringify(input.projectName)}`);
  head.push(describeContents(input.items));

  const tail: string[] = [];
  if (input.playing) tail.push(`Playing: ${describeItem(input.playing.item, input.projectDir)}, at ${seconds(input.playing.time)}`);

  const lines = input.selected.map((item) => `- ${describeItem(item, input.projectDir)}`);
  const compose = (shown: number) => {
    const selection = input.selected.length === 0
      ? ["Nothing is selected."]
      : [`Selected (${input.selected.length}):`, ...lines.slice(0, shown), ...(shown < lines.length ? [`- …and ${lines.length - shown} more (canvas_read lists every card)`] : [])];
    return [...head, ...selection, ...tail].join("\n");
  };

  let shown = lines.length;
  let text = compose(shown);
  while (text.length > max && shown > 0) text = compose(--shown);
  if (text.length > max) text = `${text.slice(0, max - 1)}…`;

  const chip = chipFor(input);
  // With the chip removed the agent still needs to know it is talking to
  // someone on the Canvas, and not to take the selection for empty.
  return chip ? { text, chip, key: chipKey(input), base: [...head, LEFT_OUT_LINE].join("\n") } : { text };
}

/**
 * What the chip stands for, steady while it does: the selected ids in any
 * order and the card playing, without its time. The chat hides a chip by
 * this rather than by its label, which two cards can share (two cameras'
 * C0001.MP4) and which ticks while a card plays.
 */
export function chipKey(input: Pick<TurnContextInput, "selected" | "playing">): string {
  return JSON.stringify([input.selected.map((item) => item.id).sort(), input.playing?.item.id ?? null]);
}

/** "About: interview_02.mov @ 0:42", "About: 3 items", or nothing. The project is the page's, so it is left out. */
export function chipFor(input: Pick<TurnContextInput, "selected" | "playing">): string | undefined {
  const { selected, playing } = input;
  let subject: string;
  if (selected.length > 1) subject = `${selected.length} items`;
  else if (selected.length === 1) subject = snippet(itemName(selected[0]!), CHIP_SUBJECT_MAX);
  else if (playing) subject = snippet(itemName(playing.item), CHIP_SUBJECT_MAX);
  else return undefined;

  const playingThis = playing && (selected.length === 0 || (selected.length === 1 && selected[0]!.id === playing.item.id));
  if (playingThis) subject += ` @ ${clock(playing.time)}`;
  return `About: ${subject}`;
}

export type ChatSuggestion = { label: string; prompt: string };

const SUGGESTIONS_MAX = 4;

const isVideo = (item: CanvasItem) => item.type === "file" && item.kind === "video";

/** What one selected card is called in "What do you think of the selected …?". */
function selectedNoun(item: CanvasItem): string {
  if (item.type !== "file") return item.type;
  if (item.kind === "audio") return "clip";
  if (item.kind === "other") return "file";
  return item.kind;
}

/**
 * The empty chat's suggestions for what is on the canvas: about the
 * selection only when there is one (and about "the video" only when a video
 * is selected), the moments only with videos on the canvas, the shot list
 * only with notes, and a way in when the canvas is empty. Picking one fills
 * the composer; nothing is sent until the user sends it.
 */
export function chooseSuggestions(items: readonly CanvasItem[], selected: readonly CanvasItem[]): ChatSuggestion[] {
  const out: string[] = [];
  if (selected.length > 0) {
    const videos = selected.filter(isVideo).length;
    if (videos > 0 && videos === selected.length) out.push(videos === 1 ? "What do you think of the selected video?" : "What do you think of the selected videos?");
    else if (selected.length === 1) out.push(`What do you think of the selected ${selectedNoun(selected[0]!)}?`);
    else out.push("What do you think of the selected items?");
  }
  if (items.length === 0) {
    out.push("Help me plan this project");
  } else {
    out.push("Write a script from this canvas");
    if (items.some(isVideo)) out.push("Find the strongest moments in my clips");
    if (items.some((item) => item.type === "note")) out.push("Turn my notes into a shot list");
  }
  return out.slice(0, SUGGESTIONS_MAX).map((label) => ({ label, prompt: label }));
}

/**
 * The corner button's words: "Ask" on its own, or what a message would be
 * about with cards selected, so the selection-aware chat is discoverable.
 */
export function buddyLabel(selectedCount: number): string {
  if (selectedCount <= 0) return "Ask";
  return selectedCount === 1 ? "Ask about this" : `Ask about these ${selectedCount}`;
}

/** ⌘L (Ctrl+L elsewhere), the editor's "Focus chat", without other modifiers. */
export function isBuddyToggle(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, platform = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  const mod = /mac/i.test(platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return mod && !event.altKey && !event.shiftKey && (event.code === "KeyL" || event.key.toLowerCase() === "l");
}
