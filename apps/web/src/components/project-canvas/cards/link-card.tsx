/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A web link: the preview the page gave when the card was made (its image
// through main's guarded fetch and cache, its title, description and
// site), the platform marked for video sites. It opens in the browser
// through main's allowlisted APP_OPEN_EXTERNAL, from its button or a
// double-click: never as an <a href>, which would navigate the app itself.

import { Match, Show, Switch } from "solid-js";
import { toast } from "somoto";
import { MAIN_CHANNELS } from "@desktop/main-channels";

import { Icon } from "@/components/ui/icon";
import { mainBridge } from "@/lib/ipc";
import { PLATFORM_NAMES, displayName, hostOf, linkPlatform } from "@/project-canvas/canvas-card-data";

import { createPreview, useCardEnv } from "./card-context";
import { CardFrame } from "./card-frame";

import type { CanvasLink } from "@diffusionstudio/dapi";
import type { LinkPlatform } from "@/project-canvas/canvas-card-data";

export async function openLink(url: string): Promise<void> {
  try {
    await mainBridge.call(MAIN_CHANNELS.APP_OPEN_EXTERNAL, { url });
  } catch (error) {
    toast.error("Could not open the link", { description: error instanceof Error ? error.message : String(error) });
  }
}

/** A platform's mark, drawn small and in one colour like the app's icons. */
export function PlatformGlyph(props: { platform: LinkPlatform | null }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <Switch
        fallback={
          <>
            <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.1" />
            <path d="M2 8h12M8 2c1.8 1.7 2.6 3.7 2.6 6S9.8 12.3 8 14M8 2C6.2 3.7 5.4 5.7 5.4 8s.8 4.3 2.6 6" stroke="currentColor" stroke-width="1.1" />
          </>
        }
      >
        <Match when={props.platform === "youtube"}>
          <rect x="1.5" y="3.5" width="13" height="9" rx="2.5" fill="#ff3b30" />
          <path d="M6.75 6v4l3.5-2z" fill="#fff" />
        </Match>
        <Match when={props.platform === "vimeo"}>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="#1ab7ea" />
          <path d="M4.5 6.2c.9-.8 1.6-1.2 2-1.2.7 0 1 .8 1.2 2.2.2 1.3.4 2 .6 2 .3 0 .9-1 1.6-2.5.3-.8.1-1.3-.6-1 .5-1.5 1.4-2.2 2.6-2.1.9 0 1.3.7 1.2 1.8-.1 1.1-.9 2.6-2.4 4.5-1.5 1.9-2.7 2.9-3.7 2.9-.6 0-1.1-.6-1.6-1.8L5 7.2c-.3-.9-.6-1.2-.9-1.2" fill="#fff" />
        </Match>
        <Match when={props.platform === "instagram"}>
          <rect x="2" y="2" width="12" height="12" rx="3.5" stroke="currentColor" stroke-width="1.2" />
          <circle cx="8" cy="8" r="2.7" stroke="currentColor" stroke-width="1.2" />
          <circle cx="11.4" cy="4.6" r=".8" fill="currentColor" />
        </Match>
        <Match when={props.platform === "tiktok"}>
          <path d="M9.5 2v7.6a2.4 2.4 0 1 1-2.4-2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          <path d="M9.5 2.2c.4 1.7 1.6 2.8 3.3 3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </Match>
        <Match when={props.platform === "x"}>
          <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </Match>
      </Switch>
    </svg>
  );
}

export function LinkCard(props: { item: CanvasLink }) {
  const env = useCardEnv();
  const id = () => props.item.id;
  const platform = () => linkPlatform(props.item.url);
  const image = createPreview(
    env,
    () => (props.item.image && env.access.mayFetch(id()) && env.onScreen(props.item) ? { url: props.item.image } : null),
    () => props.item.w * env.settledZoom(),
  );
  const site = () => {
    const known = platform();
    return known ? PLATFORM_NAMES[known] : props.item.site?.trim() || hostOf(props.item.url) || props.item.url;
  };
  // A short card is all text; a taller one shows the preview, or the platform's mark without one.
  const textOnly = () => props.item.h < 170;

  return (
    <CardFrame item={props.item} label={`Link ${displayName(props.item)}`}>
      <div class="cutroom-plan-link">
        <Show when={!textOnly()}>
          <div class="cutroom-plan-link-image">
            <Show when={image()} fallback={<div class="cutroom-plan-link-blank"><PlatformGlyph platform={platform()} /></div>}>
              {(url) => <img src={url()} alt="" draggable={false} />}
            </Show>
          </div>
        </Show>
        <div class="cutroom-plan-link-text" style={textOnly() ? { flex: "1" } : undefined}>
          <div class="cutroom-plan-link-title">{displayName(props.item)}</div>
          <Show when={props.item.description && (textOnly() || props.item.h >= 300)}>
            <div class="cutroom-plan-link-description">{props.item.description}</div>
          </Show>
          <div class="cutroom-plan-link-site">
            <PlatformGlyph platform={platform()} />
            <span>{site()}</span>
            <button type="button" class="cutroom-plan-link-open" data-canvas-interactive aria-label="Open in the browser" title="Open in the browser" onClick={() => void openLink(props.item.url)}>
              <Icon name="external-link" />
            </button>
          </div>
        </div>
      </div>
    </CardFrame>
  );
}
