# canvas_edit

Change the planning Canvas ([`canvas.json`](../canvas.md)) of the project open in Blackout: add notes, sections, links, files and moments, move, resize and recolor items, and take the agent's own cards off the board. One call is one step: the Canvas page shows it at once, tags the new cards **Agent**, and **⌘Z** on the Canvas undoes it without touching what the user changed after it.

| | |
| --- | --- |
| MCP tool | `canvas_edit` |
| CLI | none (MCP only) |

This is the way agents change `canvas.json`. Editing the file with your own file tools skips the placement, the Agent tag, the link previews and the check against changes you have not seen.

## Input

| Field | Type | Description |
| --- | --- | --- |
| `project` | `string` | the project folder, absolute: the project open in Blackout, which is the folder the chat works in. Any other folder is refused |
| `revision` | `string \| null` | the revision [`canvas_read`](./canvas-read.md) or the last `canvas_edit` returned; `null` when there was no `canvas.json` yet |
| `actions` | 1-50 actions | run in order, written together or not at all |

`revision` is required when the call changes an item already on the canvas (`update_note`, `move`, `resize`, `set_color`, `remove`), and such a call fails when the canvas has changed since that revision: read it again and redo the call on what you see. Additions need no revision: they are placed on the canvas as it is when the call lands.

### Actions

| `action` | Fields | Does |
| --- | --- | --- |
| `add_note` | `text`, `color?`, `w?`, `h?`, placement | A note; markdown-lite text up to 20,000 characters. It starts tall enough for its text |
| `update_note` | `id`, `text?`, `color?` | Replaces a note's text, its color, or both |
| `add_section` | `title`, `color?`, `around?`, `w?`, `h?`, `near?`, `at?` | A titled area. With `around: [ids]` it is drawn around those items, which become its content |
| `add_link` | `url`, `title?`, `file?`, placement | A link card. Blackout fetches the page's title, site, description and preview image before the card is written. `file` is a local copy of what it shows, such as a [`media_download`](./media.md) result's `path` |
| `add_file` | `path`, `name?`, `in?`, `out?`, placement | A card for a file or folder that exists, linked where it is. `in`/`out` (source seconds) make a moment of a video or audio file |
| `move` | `id`, and `x` + `y`, or `near`, or `section` | Moves an item; a section carries the items inside it |
| `resize` | `id`, `w`, `h` | |
| `set_color` | `id`, `color` | Notes and sections only |
| `remove` | `id`, `force?` | Takes an item off the canvas; a file stays where it is. Only items marked `by: "agent"`, unless `force: true`, and pass `force` only when the user asked for their item to go |

Every add takes an optional `id` of your choosing, so a later action in the same call can name the new item:

```json
{
  "project": "/Users/me/Movies/Nike ad",
  "revision": "5d41402abc4b2a76b9719d911017c592ae2f1f2b",
  "actions": [
    { "action": "add_section", "id": "moments", "title": "Moments", "near": "f_m2p9qd" },
    { "action": "add_file", "path": "/Volumes/Shoot/A001.mov", "name": "The jump", "in": 12.5, "out": 18, "section": "moments" },
    { "action": "add_note", "text": "Cut on the landing, not the take-off.", "near": "moments" }
  ]
}
```

### Placement

A new item goes, in this order of preference:

- `section`: inside that section, in rows below its title. A full section grows to hold it.
- `near`: to the right of that item, top-aligned, past whatever is in the way.
- `at: { x, y }`: there, or the nearest free spot to its right.
- none: to the right of everything, top-aligned.

It never lands on top of another card. Sizes start at the Canvas's defaults (a note 240 × 180, a video 320 × 180, a section 960 × 600).

### Files

`path` is absolute, or relative to the project. It must exist. Credential stores and the app's own data are refused, the same places an agent's file tools may not read. A file inside the project is stored by its project path. Nothing is copied or written next to the file. `in` and `out` are for video and audio only.

## Output

```ts
{
  project:  string;
  file:     string;            // canvas.json's absolute path
  revision: string | null;     // the version now on disk: pass it to the next canvas_edit
  summary:  string;            // e.g. "added 3 notes, moved 1 file"
  results:  Array<{ action: string; id: string }>;   // each action's item, in order
  items:    CanvasReadItem[];  // the items added or changed, as canvas_read returns them
  removed:  string[];          // ids taken off the canvas
  warnings?: string[];         // e.g. a link whose page gave no preview
}
```

## Errors

Nothing is written when any action fails; the message names it (`actions[2] (remove): …`).

- No project is open, `project` is another folder, or the open project's folder changed on disk since it was opened.
- `revision` is missing for a change to an existing item, or the canvas changed since it.
- An `id`, `near` or `section` that is not on the canvas; a `section` that is not a section; an `id` already taken.
- A file that is not there or may not be read; a moment on something that is not video or audio.
- Removing a user's item without `force`.
- `canvas.json` cannot be read: it is never overwritten (see [`canvas_read`](./canvas-read.md#errors)).
- The canvas would pass 2,000 items or 1 MB.
