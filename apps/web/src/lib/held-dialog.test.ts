import { describe, expect, it } from 'vitest';
import { createHeldDialog } from './held-dialog';

describe('a held dialog', () => {
  it('keeps what it shows while it closes, and shows the next value it is opened with', () => {
    const dialog = createHeldDialog<{ rate: number }>();
    expect([dialog.open(), dialog.content()]).toEqual([false, null]);

    dialog.show({ rate: 24 });
    expect([dialog.open(), dialog.content()]).toEqual([true, { rate: 24 }]);

    // Closed, it fades out showing what it showed.
    dialog.close();
    expect([dialog.open(), dialog.content()]).toEqual([false, { rate: 24 }]);

    dialog.show({ rate: 60 });
    expect([dialog.open(), dialog.content()]).toEqual([true, { rate: 60 }]);
  });
});
