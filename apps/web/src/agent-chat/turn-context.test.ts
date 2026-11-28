/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A turn's model-only context (where the user is, what is selected) goes to
// the host with the message, and nothing extra goes when there is none.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/projects/edits', () => ({ flushProjectEdits: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/init', () => ({ store: { define: (_key: string, value: unknown) => ({ value }) } }));
vi.mock('@/lib/store', async () => {
  const { createSignal } = await import('solid-js');
  return { createStoredSignal: (entry: { value: unknown }) => createSignal(entry.value) };
});
vi.mock('@/lib/analytics', () => ({ track: vi.fn() }));
vi.mock('@/hooks/use-project-route', () => ({ projectRoute: (id: string) => `/project/${id}` }));
vi.mock('./attachments', () => ({ attachmentFromPath: (path: string) => ({ path }), attachmentPaths: (items: unknown[]) => items, mergeAttachments: (current: unknown[]) => current }));
vi.mock('./connection', () => ({
  hasHost: () => true,
  client: {
    state: 'open',
    request: mocks.request,
    onState: () => () => {},
    onHarnesses: () => () => {},
    onChatChanged: () => () => {},
    onChatFoldersChanged: () => () => {},
    open: () => () => {},
    connect() {},
  },
}));

const options = {
  projectId: 'fixture', cwd: '/projects/fixture', chatId: 'chat-fixture',
  text: 'What do you think of this clip?', attachments: [], model: { harness: 'claude' as const, model: 'test' },
};

beforeEach(() => {
  vi.resetModules();
  mocks.request.mockReset().mockResolvedValue({ chatId: 'chat-fixture' });
});

describe('turn context', () => {
  it('sends the context with the turn', async () => {
    const { send } = await import('./store');
    const context = 'The user is on the project Canvas. Selected: interview_02.mov (/projects/fixture/footage/interview_02.mov).';
    await send({ ...options, context });
    expect(mocks.request).toHaveBeenCalledWith('turn.send', expect.objectContaining({ text: options.text, context }));
  });

  it('sends no context field without one', async () => {
    const { send } = await import('./store');
    await send(options);
    await send({ ...options, context: '' });
    for (const [, params] of mocks.request.mock.calls) expect(params).not.toHaveProperty('context');
  });
});
