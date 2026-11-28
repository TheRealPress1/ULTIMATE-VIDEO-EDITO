/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The canvas tools get the Canvas page's services from main, asked per call
// (main registers them once the app is ready, after the server exists), and
// the open project's pinned root.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

vi.mock("electron", () => ({ ipcMain: { on: vi.fn() } }));
vi.mock("./handlers", async () => {
  const { tools } = await import("@diffusionstudio/dapi");
  const main = tools.filter((tool) => tool.environment === "main");
  return { mainHandlers: Object.fromEntries(main.map((tool) => [tool.name, vi.fn(async () => ({}))])) };
});

import { mainHandlers } from "./handlers";
import { pinProject } from "./output-policy";
import { DapiServer } from "./server";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CanvasServices } from "../canvas-ipc";
import type { MainContext } from "./handler";
import type { DapiServerDeps } from "./server";

const project = mkdtempSync(join(tmpdir(), "dapi-server-canvas-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.clearAllMocks();
});

async function connect(canvas: DapiServerDeps["canvas"]) {
  const window = {
    visible: () => false, show: vi.fn(), hide: vi.fn(), hold: () => () => {},
    acquire: () => { throw new Error("Tests have no window"); },
    lastProject: () => project, projectRoot: () => pinProject(project),
  } as unknown as DapiServerDeps["window"];
  const server = new DapiServer({ version: "0.0.0", logs: () => [], window, docsDir: null, canvas });
  const session = (server as unknown as { createSession(): McpServer }).createSession();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await session.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  clients.push(client);
  return client;
}
const lastContext = () => (vi.mocked(mainHandlers.canvas_read).mock.calls.at(-1)?.[1] as MainContext);

describe("canvas tools in the server", () => {
  it("hand the handler the Canvas page's file store, previews and read policy, and the pinned project", async () => {
    const preview = vi.fn(async () => ({ title: "A page" }));
    const services = { files: { read: vi.fn(), write: vi.fn() }, linkPreviews: { preview }, mayRead: vi.fn(async () => true) } as unknown as CanvasServices;
    const client = await connect(() => services);
    await client.callTool({ name: "canvas_read", arguments: { project } });
    const ctx = lastContext();
    expect(ctx.canvas?.files).toBe(services.files);
    expect(ctx.canvas?.mayRead).toBe(services.mayRead);
    expect(await ctx.canvas?.linkPreview?.("https://example.com/", new AbortController().signal)).toEqual({ title: "A page" });
    expect(preview).toHaveBeenCalledWith("https://example.com/", expect.any(AbortSignal));
    expect(ctx.project?.()).toBe(project);
    expect(ctx.projectRoot?.()).toBe(pinProject(project));
  });

  it("give none before main has set the Canvas up, so the tools say so instead of failing oddly", async () => {
    const client = await connect(() => { throw new Error("The canvas isn't set up yet."); });
    await client.callTool({ name: "canvas_read", arguments: { project } });
    expect(lastContext().canvas).toBeUndefined();
  });
});
