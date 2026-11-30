# context

Report the current app context: the folder new projects are created in (always reported), where the user is (the project's planning Canvas, the editor, or neither), the folder of the project the app has open (null when none is), where its playhead sits in seconds, its frame rate (what `"45f"` counts in), the registered font families, and the background jobs the app holds.

| | |
| --- | --- |
| MCP tool | `context` |
| CLI | `cutroom context` |
| CLI aliases | `cutroom ctx` |

## Input

None.

## What it does not say

The composition itself — its scenes, what is selected, which scene is active, the work area — is all in the JSX, and a caller that wants any of it reads the file. This report is only what the source cannot say.

## Output

One JSON object:

```ts
{
  rootDir:      string | null;   // absolute folder the last project was saved to; null until one has been saved
  view:         "canvas" | "editor" | null;   // where the user is: the project's planning Canvas, the editor (Edit or Board), or neither
  projectDir:   string | null;   // absolute open project folder — on its Canvas or in the editor; null when none is open
  currentTime:  number | null;   // playhead in the active scene, in seconds; null if no scene is active
  frameRate: {                   // the project's frame rate, the timeline's grid; null with no editor open
    value:     number | string;  // as package.json's diffusion.frameRate spells it: 24, "24000/1001"
    fps:       number;           // frames a second: what "45f" counts in the JSX and in tool calls
    dropFrame: boolean;          // the editor's timecode is drop-frame (HH:MM:SS;FF), at 29.97 and 59.94
    set:       boolean;          // false when the project names no rate and plays at the default 30
  } | null;
  fontFamilies: string[];        // families registered in the running world, valid as `fontFamily`
  jobs: Array<{                  // background jobs, running ones first (at most 20)
    id:        string;           // poll with job (segment) or analyze action status (analyze)
    kind:      "segment" | "analyze";
    model?:    string;           // sam-2.1-<size>, or local-evidence
    state:     "queued" | "running" | "done" | "failed" | "canceled";
    phase?:    string | null;    // while it runs: downloading, tracking, speech, frames…
    progress:  number | null;    // 0..1, null when unknown
    path?:     string;           // the footage it works on
    src?:      string;           // a finished mask's library path
    error?:    string;
  }>;
}
```

With no project open (the app sits at the dashboard) the report is just `{ rootDir, view: null, projectDir: null }` and the jobs: there is no playhead, no world, and no fonts to speak of. Open one with [`open`](./open.md).

On a project's planning Canvas (`view: "canvas"`), `projectDir` is that project, but there is no world either: `currentTime` is null and `fontFamilies` empty, and the editor tools answer that they need the Edit workspace. [`canvas_read`](./canvas-read.md) and [`canvas_edit`](./canvas-edit.md) work there, as do the inspection tools with absolute paths. [`open`](./open.md) takes the user from their Canvas to the editor, so ask them first.

The user can also open the Canvas from the editor's Canvas tab. The editor then keeps running under it, so `view` is still `"canvas"` but `currentTime` and `fontFamilies` are the editor's, and the editor tools work on the timeline the user cannot see. Say what you changed there: it shows when they go back to Edit.

`jobs` lists the work running in the background: mask tracks started with [`segment`](./segment.md) (or `generate`'s `sam-2.1`) and long [`analyze`](./analyze.md) runs, plus those that ended in the last ten minutes. They live in the app until it reloads. A row says where a job stands; the job's own tool says what it made.

`rootDir` is reported whether or not a project is open — it is where a caller with nothing open goes to find one. It is not where the app creates projects: a new project starts as a draft in the app's own folder, and moves when the user saves it (⌘S), which also makes its parent the new `rootDir`.

`currentTime` is local to the active scene, the same origin a clip's `start` and `end` are placed against, and in the same unit.

`frameRate` is the project's timebase: every time lands on its nearest frame, `"45f"` in the JSX and in a tool call counts its frames, and the editor's timecode counts at it. It comes from `diffusion.frameRate` in the project's `package.json` (see [timing.md](../jsx/timing.md#frame-rate)); with none set the project plays at 30, and the first video put on an empty project sets it to that video's rate. Write times in seconds where you can, and count frames with `fps`.

`projectDir` is the folder the app is editing, which is not necessarily the one a command was run from: check it before writing to source files.

`fontFamilies` is what text can be drawn with right now — loaded into the world, not merely named in the source — and always includes the editor default. For every family a text can name, see [`fonts`](./fonts.md).
