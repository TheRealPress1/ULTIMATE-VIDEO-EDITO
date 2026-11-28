# canvas_read

Read a project's planning Canvas: the board where the user collects footage, images, documents, web links, notes and sections while planning a video ([`canvas.json`](../canvas.md) at the project root; not the stage, the scene canvas or the Board). Returns every item with where it is, the section that holds it, and for files the absolute path to inspect and whether the file is there.

| | |
| --- | --- |
| MCP tool | `canvas_read` |
| CLI | none (MCP only) |

It runs in the app without a window and works whether the user is on the Canvas or in the editor. It only reads, and it reads the project you name: always pass `project`, the folder your chat works in, because the user can open another project while you work.

## Input

| Field | Type | Description |
| --- | --- | --- |
| `project` | `string` | the project folder, absolute: the folder the chat works in. Required; there is no default |
| `section` | `string` | only the items inside this section, and the section itself |
| `types` | `Array<"note" \| "section" \| "file" \| "link">` | only items of these types |
| `limit` | `int`, 1-2000 | the most items to return, in z-order (default 500) |

```json
{ "project": "/Users/me/Movies/Nike ad" }
{ "project": "/Users/me/Movies/Nike ad", "section": "s_7f3k2a", "types": ["file"] }
```

## Output

```ts
{
  project:  string;          // the project folder, absolute
  file:     string;          // canvas.json's absolute path
  revision: string | null;   // the version read; pass it to canvas_edit. null while there is no canvas.json yet
  total:    number;          // items on the canvas (or in the section and types asked for)
  truncated: boolean;        // more matched than `limit` returned
  items: Array<CanvasItem & {
    section:       string | null;    // the smallest section holding the item
    resolvedPath?: string;           // a file card's path, or a link's local copy, made absolute
    exists?:       boolean | null;   // whether that file is there; null when it was not checked
    cloud?:        true;             // its bytes are still in iCloud or OneDrive
  }>;
  brief: { path: string; exists: boolean };   // the project's brief.md, the script and plan
  warnings?: string[];       // what the parser dropped or repaired in a hand-edited file
}
```

Each item carries its stored fields as [canvas.md](../canvas.md) describes them, unknown ones included: `id`, `type`, `x`, `y`, `w`, `h`, `by` (`"agent"` on items an agent made), and the type's own fields (a note's `text`, a section's `title`, a file card's `path`, `kind`, `name`, `in` and `out`, a link's `url`, `title`, `site`, `description`, `image` and `file`).

A file card's `resolvedPath` goes straight to [`analyze`](./analyze.md), [`grab`](./grab.md), [`probe`](./probe.md), [`transcribe`](./transcribe.md) or [`ask_gemini`](./ask-gemini.md). A moment's `in` and `out` are source seconds: pass them as the window.

### Whether a file is there

`exists` comes from a look at the file's entry that never reads it. Blackout looks only where that cannot make macOS ask the user for permission: inside the project, outside Desktop, Documents, Downloads, iCloud Drive and other drives, or in whichever of those the project itself lives in. Elsewhere `exists` is what the app learned this session (a file an agent added, say), or `null`. A `null` is not a missing file; inspecting it with a media tool will tell.

## Errors

- `project` is missing or not an absolute path.
- The folder is not a Blackout project.
- `canvas.json` cannot be read (not JSON, over 1 MB, a newer format version). The Canvas page shows the same error with **Reload file** and, when the page has a canvas of its own to keep, **Keep my canvas (overwrite)**; nothing overwrites the file until the user picks one, or it is fixed by hand.
- `section` names an item that is not on the canvas, or is not a section.
