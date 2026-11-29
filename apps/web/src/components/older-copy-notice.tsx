/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { onMount } from 'solid-js';
import { toast } from 'somoto';

import { mainBridge } from '@/lib/ipc';
import { createOlderCopyNotice } from '@/lib/older-copies';
import { isDesktop } from '@/projects/host';
import { MAIN_CHANNELS } from '@desktop/main-channels';

const notice = createOlderCopyNotice({
  list: () => isDesktop() ? mainBridge.call(MAIN_CHANNELS.APP_OLDER_COPIES, undefined) : Promise.resolve([]),
  trash: (path) => mainBridge.call(MAIN_CHANNELS.APP_TRASH_OLDER_COPY, { path }),
  notify: (message, onTrash) => toast(message, { duration: Infinity, closeButton: true, action: { label: 'Move to Trash', onClick: onTrash } }),
  done: (message) => toast.success(message),
  failed: (message, description) => toast.error(message, { description }),
});

/** Home and the Canvas page mount this: the older-copy notice, asked once per launch (lib/older-copies.ts). */
export function OlderCopyNotice() {
  onMount(() => void notice());
  return null;
}
