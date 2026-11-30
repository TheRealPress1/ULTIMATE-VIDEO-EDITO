/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, statSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MCP_HOST, MCP_PATH, MCP_PORT, countToolFramesAt, isDapiError, tools } from "@diffusionstudio/dapi";
import { mainHandlers } from "./handlers";
import { DapiHttpServer } from "./http";
import { instructions } from "./docs";
import { guardToolOutputs } from "./output-policy";
import { RendererCalls } from "./renderer-calls";
import { serveCatalog } from "./tools-session";
import { canvasToolDeps } from "./handlers/canvas";
import { projectFrameRateReader } from "./project-frame-rate";

import type { TrackProps } from "@diffusionstudio/api-contract";
import type { LogEntry } from "@diffusionstudio/dapi";
import type { AppWindow, MainContext, MainToolName } from "./handler";
import type { WritePolicy } from "./output-policy";
import type { RendererHost } from "./renderer-calls";
import type { EditingStyleStore } from "../editing-style";
import type { AudioCatalogStore } from "../audio-catalog";
import type { CanvasServices } from "../canvas-ipc";

/**
 * The name the server introduces itself with, and so the namespace an agent
 * shows the tools under: `mcp__cutroom__<tool>`. The same word as our URL
 * scheme and the CLI's primary name (`dapi` still works there too, as an
 * alias).
 */
const SERVER_NAME = "cutroom";

export type DapiServerDeps = {
  /** Alternate profiles use 0 for an ephemeral port; normal launches use MCP_PORT. */
  port?: number;
  editingStyle?: EditingStyleStore;
  /** The music and effect catalog, for `audio_catalog`. */
  audioCatalog?: AudioCatalogStore;
  /** Saved agent memory (`memory`); omitted when memory is off for the session. */
  agentMemoryFile?: string;
  /** The user's own skills (`skill_write`, and `skills` lists them). */
  agentSkillsDir?: string;
  version: string;
  /** The app's console buffer, for `logs` and `report`. */
  logs(): LogEntry[];
  /** The main window: where renderer tools run, and what `window` shows and hides. */
  window: AppWindow & RendererHost & {
    /** Keeps the window from idling out while a call runs; returns the release. */
    hold(): () => void;
  };
  /**
   * What main runs the Canvas page on (canvas-ipc.ts `canvasServices`), for
   * `canvas_read` and `canvas_edit` to share its file queue and link-preview
   * cache. Asked per call: main sets it up once the app is ready, after the
   * server exists. Without it, or before then, they answer `unsupported`.
   */
  canvas?: () => CanvasServices;
  /** The staged docs: INSTRUCTIONS.md, their path, and the skill headers, all for every session. Null when not staged. */
  docsDir: string | null;
  /** Told about every finished call, as `tool_called` analytics props. */
  onToolCall?(props: TrackProps): void;
};

/**
 * The app's MCP server: Streamable HTTP on a fixed loopback port, the URL
 * agents register and the `cutroom` CLI calls. Each client gets its own MCP
 * session over one catalog. Main-process tools run here; renderer tools are
 * forwarded over IPC and their results presented (files written, small
 * images inlined) before they go back out.
 */
export class DapiServer {
  private readonly deps: DapiServerDeps;
  private readonly renderer: RendererCalls;
  private readonly http: DapiHttpServer;
  private instructionsText: string | null = null;
  private httpReady: Promise<boolean> = Promise.resolve(false);

  constructor(deps: DapiServerDeps) {
    this.deps = deps;
    this.renderer = new RendererCalls(deps.window);
    for (const tool of tools) {
      if (tool.environment === "main" && !(tool.name in mainHandlers)) {
        throw new Error(`Main-process tool "${tool.name}" has no handler`);
      }
    }
    // The SDK parses a call's times before a handler sees them, so "45f" is
    // counted here, at the rate of the project the editor has open.
    const frameRate = projectFrameRateReader({
      stat: (path) => statSync(path, { throwIfNoEntry: false }) ?? null,
      read: (path) => readFileSync(path, "utf8"),
    });
    countToolFramesAt(() => {
      const dir = deps.window.lastProject();
      return dir ? frameRate(dir) : undefined;
    });
    this.http = new DapiHttpServer({
      host: MCP_HOST,
      port: deps.port ?? MCP_PORT,
      path: MCP_PATH,
      createSession: () => this.createSession(),
    });
  }

  /** The URL agents register. */
  get url(): string {
    return this.http.url;
  }

  start(): void {
    this.renderer.start();
    // A taken port is the one way this fails. The app is still usable
    // without agents, so it is logged, not fatal; `mcpUrl()` says so.
    this.httpReady = this.http.start().then(
      () => true,
      (error: Error) => {
        console.error(`[dapi] cannot serve MCP at ${this.url}: ${error.message}`);
        return false;
      },
    );
  }

  /** The HTTP URL once it is being served; null when the port could not be bound. */
  async mcpUrl(): Promise<string | null> {
    return (await this.httpReady) ? this.url : null;
  }

  stop(): void {
    this.http.stop();
  }

  /** One MCP server over the whole catalog. The docs and skills are plain files; the instructions say where. */
  private createSession(): McpServer {
    this.instructionsText ??= instructions(this.deps.docsDir);
    // `name` is the machine identity, and matches the key we write into agent
    // configs; `title` is what a client shows a person.
    const session = new McpServer({ name: SERVER_NAME, title: "Eclipse", version: this.deps.version }, { instructions: this.instructionsText });
    serveCatalog(session, async (tool, args, signal, writes = this.writePolicy()) => {
      const release = this.deps.window.hold();
      const startedAt = performance.now();
      // The failure's code (`not-found`, `busy`, …), never its message: messages name the user's files.
      let error: string | undefined;
      try {
        // Tools run without asking, so where they write is held to the agents' rules (see output-policy).
        return await guardToolOutputs(tool.name, args, writes, () =>
          tool.environment === "main" ?
            this.runInMain(tool.name as MainToolName, args, signal)
            : this.renderer.call(tool.name, args, signal));
      } catch (thrown) {
        error = isDapiError(thrown) ? thrown.code : "error";
        throw thrown;
      } finally {
        release();
        const client = session.server.getClientVersion();
        this.deps.onToolCall?.({
          tool: tool.name,
          client: client?.name,
          client_version: client?.version,
          ok: !error,
          error,
          duration_ms: Math.round(performance.now() - startedAt),
        });
      }
    }, () => this.writePolicy());
    return session;
  }

  /** Where tools may write for the call coming in: the project the editor has open, by the real path main pinned when it opened it. */
  private writePolicy(): WritePolicy {
    return { project: this.deps.window.lastProject(), pinned: this.deps.window.projectRoot() };
  }

  private canvasTools(): MainContext["canvas"] {
    try {
      const services = this.deps.canvas?.();
      return services ? canvasToolDeps(services) : undefined;
    } catch {
      return undefined;
    }
  }

  private runInMain(name: MainToolName, args: unknown, signal: AbortSignal): Promise<unknown> {
    const ctx: MainContext = { signal, logs: this.deps.logs, version: this.deps.version, project: () => this.deps.window.lastProject(), projectRoot: () => this.deps.window.projectRoot(), canvas: this.canvasTools(), window: this.deps.window, docsDir: this.deps.docsDir, editingStyle: this.deps.editingStyle, audioCatalog: this.deps.audioCatalog, agentMemoryFile: this.deps.agentMemoryFile, agentSkillsDir: this.deps.agentSkillsDir };
    // Each handler takes its own parsed args; the map's union type cannot
    // express that pairing, so the call site widens.
    return (mainHandlers[name] as (args: unknown, ctx: MainContext) => Promise<unknown>)(args, ctx);
  }
}
