import { describe, expect, it, vi } from 'vitest';

import { createOlderCopyNotice, olderCopyMessage } from './older-copies';

import type { OlderCopy, OlderCopyNoticeDeps } from './older-copies';

const blackout: OlderCopy = { path: '/Applications/Blackout.app', name: 'Blackout.app', version: '0.228.0' };

function fakes(list: () => Promise<OlderCopy[]>, trash: OlderCopyNoticeDeps['trash'] = async () => {}) {
  const onTrash: (() => void)[] = [];
  const deps = {
    list: vi.fn(list),
    trash: vi.fn(trash),
    notify: vi.fn((_message: string, action: () => void) => { onTrash.push(action); }),
    done: vi.fn(),
    failed: vi.fn(),
  };
  return { deps, onTrash };
}

describe('older copy notice', () => {
  it('names the copy and where it is', () => {
    expect(olderCopyMessage(blackout)).toBe('An older copy, Blackout.app, is still in Applications: the Dock or Finder may still open it.');
  });

  it('asks once per launch, however often Home or the Canvas mounts', async () => {
    const { deps } = fakes(async () => [blackout]);
    const notice = createOlderCopyNotice(deps);
    await notice();
    await notice();
    expect(deps.list).toHaveBeenCalledOnce();
    expect(deps.notify).toHaveBeenCalledOnce();
    expect(deps.notify.mock.calls[0]?.[0]).toBe(olderCopyMessage(blackout));
  });

  it('moves the copy to the Trash only when asked, and says so', async () => {
    const { deps, onTrash } = fakes(async () => [blackout]);
    await createOlderCopyNotice(deps)();
    expect(deps.trash).not.toHaveBeenCalled();
    onTrash[0]!();
    await vi.waitFor(() => expect(deps.done).toHaveBeenCalledWith('Blackout.app was moved to the Trash.'));
    expect(deps.trash).toHaveBeenCalledWith('/Applications/Blackout.app');
  });

  it('reports a refused move', async () => {
    const { deps, onTrash } = fakes(async () => [blackout], async () => { throw new Error('left alone'); });
    await createOlderCopyNotice(deps)();
    onTrash[0]!();
    await vi.waitFor(() => expect(deps.failed).toHaveBeenCalledWith('Could not move Blackout.app to the Trash', 'left alone'));
    expect(deps.done).not.toHaveBeenCalled();
  });

  it('shows nothing when there is no older copy or the listing fails', async () => {
    for (const list of [async () => [], async () => { throw new Error('No handler'); }]) {
      const { deps } = fakes(list);
      await createOlderCopyNotice(deps)();
      expect(deps.notify).not.toHaveBeenCalled();
    }
  });
});
