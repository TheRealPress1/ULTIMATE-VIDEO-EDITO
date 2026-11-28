# canvas.json: the planning Canvas

Each project has a planning **Canvas**, a free board where the user collects what a video is made from before cutting it: footage, images, documents and folders, web links, notes and sections. It is saved as one JSON file, `canvas.json`, at the top of the project folder. The Canvas is not the stage (the composition the editor draws) and not the Board (the scenes view). Agent-facing text always calls it "the project's planning Canvas".

The Canvas page in the app draws and edits the file. Agents read it with [`canvas_read`](./tools/canvas-read.md) and change it with [`canvas_edit`](./tools/canvas-edit.md). The user can also open it in any text editor. A project that never had a card on its Canvas has no `canvas.json`: opening the Canvas never creates the file, and neither does an empty board.

## The file

```json
{
  "version": 1,
  "items": [
    { "id": "s_7f3k2a", "type": "section", "x": 0, "y": 0, "w": 960, "h": 600, "title": "Footage", "color": "blue" },
    { "id": "f_m2p9qd", "type": "file", "x": 40, "y": 64, "w": 320, "h": 180, "path": "footage/interview_02.mov", "kind": "video" },
    { "id": "f_c81zke", "type": "file", "x": 400, "y": 64, "w": 320, "h": 180, "path": "/Volumes/Shoot/A001.mov", "name": "The jump", "kind": "video", "in": 12.5, "out": 18, "by": "agent" },
    { "id": "l_0tq4vb", "type": "link", "x": 1000, "y": 0, "w": 320, "h": 260, "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "title": "Reference: the pacing we want", "site": "YouTube", "image": "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" },
    { "id": "n_y6wd1r", "type": "note", "x": 1000, "y": 300, "w": 240, "h": 180, "text": "Open on the laces.\n- no voice-over\n- 30 s", "color": "yellow" }
  ]
}
```

- `items` is in z-order: later items draw on top. Sections always draw behind every other item.
- Positions and sizes are canvas units, CSS pixels at 100% zoom. `x`/`y` is the top-left corner; `x` grows to the right and `y` grows down. `w` and `h` are greater than 0.
- `id` is unique in the file and never changes. The app makes short ids such as `n_7f3k2a`; a letter for the type, then six characters.
- `by: "agent"` marks an item an agent made. The Canvas shows a small Agent tag on it. Items without it are the user's.

### Item types

| `type` | Fields | What it is |
| --- | --- | --- |
| `note` | `text`, `color?` | A sticky note. `text` is markdown-lite: `#`, `##`, `###` headings, `-` and `1.` lists, `**bold**`, `*emphasis*`, `` `code` ``, `>` quotes. |
| `section` | `title`, `color?` | A titled area. It holds the items that lie fully inside it: dragging the section moves them too. |
| `file` | `path`, `kind`, `name?`, `in?`, `out?` | A card for a file or folder anywhere on the computer. `name` is shown instead of the file's own name. |
| `link` | `url`, `title?`, `site?`, `description?`, `image?`, `file?` | A web link with what the page said about itself when the card was made. `file` is a local copy of what it points at, stored like a file card's path. |

`color` is one of `default`, `yellow`, `green`, `blue`, `purple`, `pink`, `red`.

### Files and moments

A file card links the file where it is. Nothing is ever copied, and nothing is written next to the file. `path` is relative to the project for a file inside the project (`footage/interview_02.mov`), so the project can move, and absolute for anything else. A folder's path ends with `/`.

`kind` is decided by the extension, never by reading the file: `video`, `image`, `audio`, `document` (PDF, text, Markdown, Word, Pages, Keynote, spreadsheets, scripts in Final Draft or Fountain), `folder` or `other`.

`in` and `out` make the card a **moment**: a subclip of a video or audio file, in source seconds. Either may be left out to mean the start or the end. `out` must be after `in`.

A file card whose path is `brief.md` is the **Brief** card: it shows the project's [`brief.md`](./brief.md), the script and plan, and edits it in place.

### Links

`url` and `image` are `http` or `https` addresses without a user name or password, at most 2,048 characters. A click opens the link in the browser, never inside the app. Any other address (`file:`, `javascript:`, an app's own scheme) is dropped when the file is read.

## Reading and writing

The app reads `canvas.json` tolerantly, the way it reads `brief.md`:

- Fields it does not know are kept, on items and at the top of the file, and written back after the known ones.
- An item it cannot draw (no id, a position or size that is not a number, a note without text, a link with an unsafe address) is dropped, with a warning. An optional field that is invalid, such as an unknown color, is dropped from its item.
- A duplicate id is renamed (`n_1` becomes `n_1_2`). Positions beyond ±1,000,000 and sizes over 100,000 are clamped.
- A file that is not JSON, holds more than 1 MB, or comes from a newer format version is not read at all. The Canvas shows "canvas.json has an error" with **Reload file** and **Keep my canvas (overwrite)**; nothing is written over it until the user picks one.

The app writes 2-space JSON with a final newline and a stable key order (`id`, `type`, `x`, `y`, `w`, `h`, the type's fields, `by`, then unknown fields), so a save changes only the lines that changed. A canvas holds at most 2,000 items and 1 MB.

Two writers share the file, the Canvas page and an agent, and each writes it whole. Every write says which version it was made from, and is refused when the file has changed since: the page merges the newer version into its own field by field and saves again, and `canvas_edit` either replays its additions on the newer version or, for changes to items already there, fails so the agent reads the Canvas again. A change that arrives while the Canvas is open (an agent's, or a hand edit) becomes one step in the Canvas's undo history, labelled like "Agent: added 3 notes". **⌘Z on the Canvas** undoes it, and keeps whatever the user changed after it.

## What the Canvas does with files

- Dropping video, image or audio files on the Canvas also links them into the project's media library (`assets.yml`, in a folder named Canvas), in place. Folders and files still in iCloud get a card only.
- An empty Canvas offers **Lay out this project's media**, one undoable step that puts the media library's clips, pictures and sounds in Footage, Pictures and Sound sections, with the Brief card beside them when there is a `brief.md`, as cards that point at the files where they are (nothing is copied or linked again).
- A pasted or dropped image that is not yet a file is saved into the project's `canvas-files/` folder, outside `assets/`.
- Removing a card ("Remove from canvas") takes it off the board. The file stays where it is.

## Agents

- Read the Canvas with [`canvas_read`](./tools/canvas-read.md) first, naming the project the chat works in, and refer to items by their names, not their ids.
- Change it only with [`canvas_edit`](./tools/canvas-edit.md), never by editing `canvas.json` with file tools: `canvas_edit` places cards where a person would, marks them `by: "agent"`, fetches a link's preview, and never overwrites a change it has not seen.
- Never remove the user's items unless they ask.
- An agent turn's checkpoint covers `brief.md` (unless it is a link, or too large to keep), so the chat's Review shows the change and Undo takes it back while the user has not touched it since. It never covers `canvas.json`, which the user keeps changing while the agent works: the agent's changes there are undone with ⌘Z on the Canvas, one step each, keeping what the user did since.
- Version history does not capture `canvas.json` yet: restoring a version leaves the Canvas as it is.

The [`uve-canvas` skill](../skills/uve-canvas/SKILL.md) is the workflow: reading the board, writing a script from it, watching linked videos, marking moments.
