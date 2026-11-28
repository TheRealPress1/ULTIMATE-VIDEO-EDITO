/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Placeholder for the Canvas surface (pan and zoom, cards, selection,
// gestures, toolbar): the surface slice replaces this file. It renders the
// container the page lays out so the page and the surface can be built
// apart.

import type { CanvasSession, CanvasView } from "@/project-canvas/types";

export function CanvasSurface(props: { session: CanvasSession; view: CanvasView }) {
  return <div class="cutroom-project-canvas" data-items={props.session.canvas().items.length} data-zoom={props.view.camera().zoom} />;
}
