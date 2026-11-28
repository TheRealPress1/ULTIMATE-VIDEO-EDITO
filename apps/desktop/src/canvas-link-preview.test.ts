/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Link card previews: oEmbed for YouTube and Vimeo, share tags for other
// pages, and the fetch's limits (public hosts, checked redirects, HTML only,
// a capped read, a timeout). The network is a fake that answers by URL.

import { describe, expect, it, vi } from "vitest";

import { LinkPreviews } from "./canvas-link-preview";
import { pageDetails } from "./web-media-sniff";

import type { LinkPreviewOptions } from "./canvas-link-preview";

const PUBLIC = async () => [{ address: "93.184.216.34", family: 4 as const }];

type Route = (init: { signal: AbortSignal; headers: Record<string, string> }) => Response | Promise<Response>;

function previews(routes: Record<string, Route>, options: Partial<LinkPreviewOptions> = {}) {
  let clock = 1_000_000;
  const fetch = vi.fn(async (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => {
    const route = routes[url];
    return route ? route(init) : new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  });
  const service = new LinkPreviews({ fetch, resolve: PUBLIC, now: () => clock, ...options });
  return { service, fetch, urls: () => fetch.mock.calls.map(([url]) => url), advance: (ms: number) => { clock += ms; } };
}

const html = (body: string, type = "text/html; charset=utf-8") => () => new Response(body, { headers: { "content-type": type } });
const json = (value: unknown) => () => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
const redirect = (location: string, status = 302) => () => new Response(null, { status, headers: { location } });

const ARTICLE = `<!doctype html><html><head>
  <title>Fallback title</title>
  <meta property="og:title" content="How we shot the  Nike ad &amp; why">
  <meta property="og:description" content="A behind-the-scenes look
    at the shoot.">
  <meta property="og:site_name" content="Film Notes">
  <meta property="og:image" content="/images/hero.jpg">
</head><body>…</body></html>`;

describe("LinkPreviews, pages", () => {
  it("reads a page's share tags, the image resolved against the page", async () => {
    const { service, fetch } = previews({ "https://blog.example/post": html(ARTICLE) });
    expect(await service.preview("https://blog.example/post#comments")).toEqual({
      title: "How we shot the Nike ad & why",
      site: "Film Notes",
      description: "A behind-the-scenes look at the shoot.",
      image: "https://blog.example/images/hero.jpg",
    });
    const headers = fetch.mock.calls[0]![1].headers;
    expect(headers["user-agent"]).toMatch(/^Blackout\//);
    expect(headers.accept).toMatch(/^text\/html/);
  });

  it("falls back to the <title>, and gives nothing for a page that says nothing", async () => {
    const { service } = previews({
      "https://plain.example/": html("<html><head><title>  Just a\n title </title></head></html>"),
      "https://bare.example/": html("<html><body>hi</body></html>"),
    });
    expect(await service.preview("https://plain.example/")).toEqual({ title: "Just a title" });
    expect(await service.preview("https://bare.example/")).toEqual({});
  });

  it("decodes a page in the charset it names", async () => {
    const bytes = new Uint8Array([...Buffer.from("<title>Caf"), 0xe9, ...Buffer.from(" résumé</title>".replace(/é/g, "e"))]);
    const { service } = previews({ "https://latin.example/": () => new Response(bytes, { headers: { "content-type": "text/html; charset=windows-1252" } }) });
    expect((await service.preview("https://latin.example/")).title).toBe("Café resume");
  });

  it("takes a direct link to a picture as its own preview, and reads nothing of other files", async () => {
    let pulled = 0;
    const video = () => new Response(new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(64 * 1024)); } }), { headers: { "content-type": "video/mp4" } });
    const { service } = previews({
      "https://cdn.example/still.png": html("", "image/png"),
      "https://cdn.example/clip.mp4": video,
      "https://cdn.example/data.json": html("{}", "application/json"),
    });
    expect(await service.preview("https://cdn.example/still.png")).toEqual({ image: "https://cdn.example/still.png" });
    expect(await service.preview("https://cdn.example/clip.mp4")).toEqual({});
    expect(pulled).toBeLessThanOrEqual(2);
    expect(await service.preview("https://cdn.example/data.json")).toEqual({});
  });

  it("reads only the head of a page that never ends", async () => {
    let sent = 0;
    const endless = () => new Response(new ReadableStream({
      pull(controller) {
        const chunk = sent === 0 ? `<meta property="og:title" content="Endless">${" ".repeat(60 * 1024)}` : " ".repeat(64 * 1024);
        sent += chunk.length;
        controller.enqueue(new TextEncoder().encode(chunk));
      },
    }), { headers: { "content-type": "text/html" } });
    const { service } = previews({ "https://endless.example/": endless });
    expect(await service.preview("https://endless.example/")).toEqual({ title: "Endless" });
    expect(sent).toBeLessThan(3 * 1024 * 1024);
  });

  it("drops an image a card could not store", async () => {
    const { service } = previews({ "https://odd.example/": html(`<meta property="og:title" content="Odd"><meta property="og:image" content="https://user:pass@cdn.example/x.jpg">`) });
    expect(await service.preview("https://odd.example/")).toEqual({ title: "Odd" });
  });
});

describe("LinkPreviews, the fetch's limits", () => {
  it("never asks a private host, another scheme or what is not an address", async () => {
    const { service, fetch } = previews({});
    for (const url of ["http://localhost:5173/", "http://192.168.1.10/admin", "http://nas.local/", "http://[::1]/", "file:///etc/hosts", "javascript:alert(1)", "ftp://example.com/", "not a url", "https://user:pass@example.com/"]) {
      expect(await service.preview(url), url).toEqual({});
    }
    const rebinding = previews({}, { resolve: async () => [{ address: "10.0.0.5", family: 4 as const }] });
    expect(await rebinding.service.preview("https://rebind.example/")).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
    expect(rebinding.fetch).not.toHaveBeenCalled();
    await expect(service.preview(42)).rejects.toThrow("web address");
  });

  it("follows four redirects, each checked, and no more", async () => {
    const chain = (count: number) => Object.fromEntries([
      ...Array.from({ length: count }, (_, at) => [`https://hop.example/${at}`, redirect(`/${at + 1}`)] as const),
      [`https://hop.example/${count}`, html(`<meta property="og:title" content="Arrived">`)] as const,
    ]);
    expect(await previews(chain(4)).service.preview("https://hop.example/0")).toEqual({ title: "Arrived" });
    expect(await previews(chain(5)).service.preview("https://hop.example/0")).toEqual({});

    const inward = previews({ "https://short.example/x": redirect("http://169.254.169.254/latest/meta-data/") });
    expect(await inward.service.preview("https://short.example/x")).toEqual({});
    expect(inward.urls()).toEqual(["https://short.example/x"]);
  });

  it("gives up after its time, with what the address says", async () => {
    const hang: Route = (init) => new Promise((_resolve, reject) => {
      if (init.signal.aborted) reject(init.signal.reason);
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
    const { service } = previews({ "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DAbCdEfGhIj0": hang, "https://youtu.be/AbCdEfGhIj0": hang }, { timeoutMs: 20 });
    const started = Date.now();
    expect(await service.preview("https://youtu.be/AbCdEfGhIj0")).toEqual({ site: "YouTube", image: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg", platform: "youtube" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("remembers answers, asks again for a failure after a few minutes, and shares one fetch between callers", async () => {
    let up = false;
    const { service, fetch, advance } = previews({
      "https://blog.example/post": html(ARTICLE),
      "https://flaky.example/": () => (up ? html(`<title>Back</title>`)() : new Response("busy", { status: 503 })),
    });
    const [first, second] = await Promise.all([service.preview("https://blog.example/post"), service.preview("https://blog.example/post")]);
    expect(first).toEqual(second);
    await service.preview("https://blog.example/post");
    expect(fetch).toHaveBeenCalledTimes(1);

    expect(await service.preview("https://flaky.example/")).toEqual({});
    up = true;
    expect(await service.preview("https://flaky.example/")).toEqual({});
    advance(6 * 60_000);
    expect(await service.preview("https://flaky.example/")).toEqual({ title: "Back" });
  });
});

describe("LinkPreviews, video platforms", () => {
  const YOUTUBE_OEMBED = "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DAbCdEfGhIj0";

  it("asks YouTube's oEmbed for the canonical watch page, not the page itself", async () => {
    const { service, urls } = previews({
      [YOUTUBE_OEMBED]: json({ title: "The Making of a Nike Ad", author_name: "Film Notes", provider_name: "YouTube", thumbnail_url: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg", type: "video" }),
    });
    expect(await service.preview("https://youtu.be/AbCdEfGhIj0?t=42")).toEqual({
      title: "The Making of a Nike Ad",
      site: "YouTube",
      image: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg",
      platform: "youtube",
    });
    expect(urls()).toEqual([YOUTUBE_OEMBED]);
  });

  it("falls back to the page, then to the video's still, when oEmbed has nothing", async () => {
    const { service, urls } = previews({
      [YOUTUBE_OEMBED]: () => new Response("Not Found", { status: 404 }),
      "https://www.youtube.com/shorts/AbCdEfGhIj0": html(`<meta property="og:title" content="A short">`),
    });
    expect(await service.preview("https://www.youtube.com/shorts/AbCdEfGhIj0")).toEqual({
      title: "A short",
      site: "YouTube",
      image: "https://i.ytimg.com/vi/AbCdEfGhIj0/hqdefault.jpg",
      platform: "youtube",
    });
    expect(urls()).toEqual([YOUTUBE_OEMBED, "https://www.youtube.com/shorts/AbCdEfGhIj0"]);
  });

  it("reads Vimeo's oEmbed, description included, and ignores an answer that is not one", async () => {
    const VIMEO = "https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F76979871";
    const { service } = previews({
      [VIMEO]: json({ title: "The New Vimeo Player", provider_name: "Vimeo", description: "It may look\n(mostly) the same", thumbnail_url: "https://i.vimeocdn.com/video/452001751-d_640" }),
      "https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F1234567": html("<html>not json</html>"),
      "https://vimeo.com/1234567": html(`<title>Some video on Vimeo</title>`),
    });
    expect(await service.preview("https://vimeo.com/76979871")).toEqual({
      title: "The New Vimeo Player",
      site: "Vimeo",
      description: "It may look (mostly) the same",
      image: "https://i.vimeocdn.com/video/452001751-d_640",
      platform: "vimeo",
    });
    expect(await service.preview("https://vimeo.com/1234567")).toEqual({ title: "Some video on Vimeo", site: "Vimeo", platform: "vimeo" });
  });

  it("names other known platforms from the address, reading their pages like any other", async () => {
    const { service } = previews({ "https://www.instagram.com/reel/Cxyz123abc/": html(`<meta property="og:title" content="A reel">`) });
    expect(await service.preview("https://www.instagram.com/reel/Cxyz123abc/")).toEqual({ title: "A reel", site: "Instagram", platform: "instagram" });
  });
});

describe("pageDetails", () => {
  it("takes the share description first, then Twitter's, then the page's, and the site name", () => {
    expect(pageDetails(`<meta name="description" content="plain"><meta name="twitter:description" content="tweet"><meta property="og:description" content="og">`))
      .toEqual({ description: "og" });
    expect(pageDetails(`<meta name="description" content="plain"><meta name="twitter:description" content="tweet">`)).toEqual({ description: "tweet" });
    expect(pageDetails(`<META NAME="Description" CONTENT="Tom &amp; Jerry&#39;s  page">`)).toEqual({ description: "Tom & Jerry's page" });
    expect(pageDetails(`<meta name="application-name" content="App"><meta property="og:site_name" content="Site">`)).toEqual({ site: "Site" });
    expect(pageDetails(`<meta property="og:description" content="   "><body>`)).toEqual({});
  });

  it("caps what it keeps", () => {
    expect(pageDetails(`<meta property="og:description" content="${"a".repeat(2000)}">`).description).toHaveLength(500);
  });
});
