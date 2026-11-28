/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_WIRE } from "@desktop/main-channels";
import type {
  MainEvent,
  MainEventChannel,
  MainEventMap,
  MainReply,
  MainRequest,
  MainRequestChannel,
  MainRequestMap,
} from "@desktop/main-channels";

type EventHandler<C extends MainEventChannel> = (data: MainEventMap[C]) => void;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

// Renderer↔main bridge: `handle` registers the receiver for an inbound
// channel (events from main); `call` sends a request to main and awaits the
// reply.
//
// One receiver per channel hears an event: the latest registered. The ones
// it covers wait underneath and come back, in order, as the receivers above
// them unregister, so a page that borrows a channel for a while (the Canvas
// page's undo menu over the engine's EDITOR_HISTORY) gives it back instead
// of leaving it deaf, whichever of the two lets go first.
class MainBridge {
  private pending = new Map<string, Pending>();
  private eventHandlers = new Map<MainEventChannel, { handler: EventHandler<MainEventChannel> }[]>();
  private bound = false;

  private bind(): void {
    if (this.bound || !window.desktop) return;
    this.bound = true;

    window.desktop.on(MAIN_WIRE.RESPONSE, (payload) => {
      const reply = payload as MainReply;
      const entry = this.pending.get(reply.id);
      if (!entry) return;
      this.pending.delete(reply.id);
      if (reply.ok) entry.resolve(reply.data);
      else entry.reject(new Error(reply.error));
    });

    window.desktop.on(MAIN_WIRE.EVENT, (payload) => {
      const envelope = payload as MainEvent;
      const handler = this.eventHandlers.get(envelope.channel)?.at(-1)?.handler;
      if (!handler) return;
      try {
        handler(envelope.data as never);
      } catch (err) {
        console.error(`[main-bridge] handler for ${envelope.channel} threw`, err);
      }
    });
  }

  call<C extends MainRequestChannel>(
    channel: C,
    data: MainRequestMap[C]["request"],
  ): Promise<MainRequestMap[C]["response"]> {
    if (!window.desktop) {
      return Promise.reject(new Error("Main bridge unavailable: not running in desktop"));
    }
    this.bind();
    const id = crypto.randomUUID();
    const envelope: MainRequest = { id, channel, data };
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      window.desktop!.send(MAIN_WIRE.REQUEST, envelope);
    });
  }

  handle<C extends MainEventChannel>(channel: C, handler: EventHandler<C>): () => void {
    if (!window.desktop) return () => {};
    this.bind();
    // A wrapper per registration, so the same function registered twice is
    // two entries and each unregister takes away only its own.
    const entry = { handler: handler as EventHandler<MainEventChannel> };
    const stack = this.eventHandlers.get(channel) ?? [];
    stack.push(entry);
    this.eventHandlers.set(channel, stack);
    return () => {
      const index = stack.indexOf(entry);
      if (index < 0) return;
      stack.splice(index, 1);
      if (!stack.length && this.eventHandlers.get(channel) === stack) {
        this.eventHandlers.delete(channel);
      }
    };
  }
}

export const mainBridge = new MainBridge();
