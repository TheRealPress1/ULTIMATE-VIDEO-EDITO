/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What a link card on the planning Canvas shows before anyone opens it: the
// page's title, site, description and preview image. YouTube and Vimeo say
// so through oEmbed (their pages are scripts); any other page through its
// Open Graph and Twitter tags and its <title>.
//
// A link comes from anywhere (pasted, dropped, written by an agent), so the
// page is fetched like the media tools fetch: public hosts only, every
// redirect checked by hand, a fixed time, and only the head of an HTML page
// read, so a pasted link to a video file never streams the video. Never with
// Electron's `net.fetch`, which would send the session's cookies to the
// site. Answers are remembered in memory for a while, failures briefly.

import { isSafeWebUrl } from "@diffusionstudio/dapi";

import { fetchPublic, readCapped } from "./media-search";
import { mediaIdOf, platformOf, siteName } from "./platform-url";
import { HTML_MAX, pinnedFetch } from "./web-media";
import { pageDetails, sharedMedia } from "./web-media-sniff";
import { checkWebUrl, systemResolve } from "./web-media-url";

import type { CanvasLinkPreview } from "./canvas-types";
import type { Site } from "./platform-url";
import type { WebFetch } from "./web-media";
import type { Resolve } from "./web-media-url";

/** The whole preview, oEmbed and page together, gets this long. */
export const LINK_PREVIEW_TIMEOUT_MS = 8_000;
const REDIRECTS = 4;
/** An oEmbed answer is a few hundred bytes; anything this big is not one. */
const OEMBED_MAX = 256 * 1024;
const CACHE_MAX = 300;
const CACHE_MS = 6 * 60 * 60_000;
/** A page that could not be reached is asked again after this long. */
const FAILURE_MS = 5 * 60_000;
const TITLE_MAX = 300;
const DESCRIPTION_MAX = 500;
const SITE_MAX = 100;

const OEMBED: Partial<Record<Site, (page: string) => string>> = {
  youtube: (page) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`,
  vimeo: (page) => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(page)}`,
};

export type LinkPreviewOptions = {
  /** What pages are fetched with; redirects are followed here, each hop checked. */
  fetch?: WebFetch;
  resolve?: Resolve;
  now?: () => number;
  timeoutMs?: number;
  version?: string;
};

type Found = { title?: string; site?: string; description?: string; image?: string };
type Cached = { value: CanvasLinkPreview; until: number };

/** One clean line of at most `max` characters, or undefined. */
function line(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : undefined;
}

/** A page's text in the charset its content type names, UTF-8 when it names none the decoder knows. */
function decode(bytes: Uint8Array, type: string): string {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

export class LinkPreviews {
  private readonly fetch: WebFetch;
  private readonly resolve: Resolve;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  /** By checked URL, oldest first, so the first key is the one to drop. */
  private readonly cache = new Map<string, Cached>();
  private readonly pending = new Map<string, Promise<CanvasLinkPreview>>();

  constructor(options: LinkPreviewOptions = {}) {
    this.resolve = options.resolve ?? systemResolve;
    this.fetch = options.fetch ?? pinnedFetch(this.resolve);
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? LINK_PREVIEW_TIMEOUT_MS;
    this.userAgent = `Blackout/${options.version ?? "dev"} (desktop video editor)`;
  }

  /**
   * What `url` says about itself. Never throws for the page's sake: a link
   * that may not be fetched (another scheme, a private host) or that fails
   * gives what the address alone tells (the platform), often nothing.
   */
  async preview(url: unknown, signal?: AbortSignal): Promise<CanvasLinkPreview> {
    if (typeof url !== "string") throw new Error("A link preview needs a web address.");
    let start: URL;
    try {
      start = checkWebUrl(url);
    } catch {
      return {};
    }
    const key = start.href;
    const hit = this.cache.get(key);
    if (hit && hit.until > this.now()) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return { ...hit.value };
    }
    let work = this.pending.get(key);
    if (!work) {
      work = this.load(start, signal);
      this.pending.set(key, work);
      void work.catch(() => {}).finally(() => {
        if (this.pending.get(key) === work) this.pending.delete(key);
      });
    }
    return { ...(await work) };
  }

  private async load(start: URL, signal: AbortSignal | undefined): Promise<CanvasLinkPreview> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const platform = platformOf(start);
    const id = mediaIdOf(start);
    const found: Found = {};
    let reached = false;
    try {
      const oembed = platform ? OEMBED[platform] : undefined;
      if (oembed) {
        // The canonical page for a known video, which every oEmbed endpoint takes.
        const page = id?.site === "youtube" ? `https://www.youtube.com/watch?v=${id.id}` : start.href;
        const answer = await this.oembed(oembed(page), bounded).catch(() => null);
        if (answer) {
          Object.assign(found, answer);
          reached = true;
        }
      }
      if (!found.title && !bounded.aborted) {
        const page = await this.page(start, bounded);
        if (page) {
          reached = true;
          for (const [key, value] of Object.entries(page) as Array<[keyof Found, string | undefined]>) found[key] ??= value;
        }
      }
    } catch {
      // Unreachable, too slow or refused: what was found so far stands.
    }
    if (!found.image && id?.site === "youtube") found.image = `https://i.ytimg.com/vi/${id.id}/hqdefault.jpg`;
    const preview: CanvasLinkPreview = {};
    const title = line(found.title, TITLE_MAX);
    const site = line(found.site, SITE_MAX) ?? (platform ? siteName(platform) : undefined);
    const description = line(found.description, DESCRIPTION_MAX);
    if (title) preview.title = title;
    if (site) preview.site = site;
    if (description) preview.description = description;
    // Stored on the card as is, so it must pass the card's own check.
    if (found.image && isSafeWebUrl(found.image)) preview.image = found.image;
    if (platform) preview.platform = platform;
    if (!signal?.aborted) this.remember(start.href, preview, reached ? CACHE_MS : FAILURE_MS);
    return preview;
  }

  private remember(key: string, value: CanvasLinkPreview, ms: number): void {
    this.cache.delete(key);
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { value, until: this.now() + ms });
  }

  /** The oEmbed answer's title, provider, description and thumbnail; null when there is none. */
  private async oembed(endpoint: string, signal: AbortSignal): Promise<Found | null> {
    const fetched = await fetchPublic(endpoint, { fetch: this.fetch, resolve: this.resolve, signal, redirects: REDIRECTS, headers: { "user-agent": this.userAgent, accept: "application/json" } });
    if (!fetched) return null;
    const { response } = fetched;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = await readCapped(response, OEMBED_MAX);
    if (!bytes) return null;
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
    const json = data as Record<string, unknown>;
    const found: Found = {};
    for (const [key, field] of [["title", "title"], ["site", "provider_name"], ["description", "description"], ["image", "thumbnail_url"]] as const) {
      if (typeof json[field] === "string" && json[field]) found[key] = json[field];
    }
    return found.title || found.image ? found : null;
  }

  /**
   * What the page's head says: its share tags and title. A direct link to a
   * picture is its own preview. Null when the page did not answer with one.
   */
  private async page(start: URL, signal: AbortSignal): Promise<Found | null> {
    const fetched = await fetchPublic(start, {
      fetch: this.fetch, resolve: this.resolve, signal, redirects: REDIRECTS,
      headers: { "user-agent": this.userAgent, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
    });
    if (!fetched) return null;
    const { url, response } = fetched;
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    const html = /^(text\/html|application\/xhtml\+xml)/.test(type);
    if (!response.ok || !html) {
      await response.body?.cancel().catch(() => {});
      if (response.ok && type.startsWith("image/")) return { image: url.href };
      return response.ok ? {} : null;
    }
    const bytes = await readCapped(response, HTML_MAX, true);
    if (!bytes) return null;
    const text = decode(bytes, type);
    const shared = sharedMedia(text, url);
    return { ...(shared.title ? { title: shared.title } : {}), ...(shared.candidates[0] ? { image: shared.candidates[0] } : {}), ...pageDetails(text) };
  }
}
