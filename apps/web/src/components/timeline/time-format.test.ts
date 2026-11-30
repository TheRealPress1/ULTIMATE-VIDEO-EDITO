import { describe, expect, it } from 'vitest';

import { Store } from '@/lib/store';
import { LEGACY_TIME_FORMAT_KEY, TIME_FORMAT_KEY, formatFrames, initialTimeFormat, timeFormatSetting } from './time-format';

/** A store over storage holding `entries`, as the app's (`cutroom.ui`) keeps them. */
function storeWith(entries: Record<string, unknown> = {}) {
  const items = new Map(Object.entries(entries).map(([key, value]) => [`cutroom.ui.${key}`, JSON.stringify({ value })]));
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  } as unknown as Storage;
  return { items, store: new Store('cutroom.ui', storage) };
}

describe("the timeline clock's format", () => {
  it('reads as the program monitor does for someone who never picked one: the same timecode', () => {
    // Never opened a timeline, or opened one and left the default the old setting stored.
    for (const stored of [{}, { [LEGACY_TIME_FORMAT_KEY]: 'standard' }]) {
      const { items, store } = storeWith(stored);
      expect(timeFormatSetting(store).value).toBe('timecode');
      // Nothing is stored until someone picks.
      expect(items.has(`cutroom.ui.${TIME_FORMAT_KEY}`)).toBe(false);
    }
    // At 23.976, 2 s and 2 frames read 00:02:08 in the old default, and as the monitor reads them now.
    const rate = { num: 24000, den: 1001 };
    expect(formatFrames(50, rate, 'standard')).toBe('00:02:08');
    expect(formatFrames(50, rate, initialTimeFormat(undefined, 'standard'))).toBe(formatFrames(50, rate, 'timecode'));
    expect(formatFrames(50, rate, 'timecode')).toBe('00:00:02:02');
  });

  it('keeps a format someone picked', () => {
    // Only a pick could have put these in the old setting, whose default was 'standard'.
    expect(timeFormatSetting(storeWith({ [LEGACY_TIME_FORMAT_KEY]: 'frames' }).store).value).toBe('frames');
    expect(timeFormatSetting(storeWith({ [LEGACY_TIME_FORMAT_KEY]: 'timecode' }).store).value).toBe('timecode');
    // A pick since, Standard among them, wins over the old setting.
    expect(timeFormatSetting(storeWith({ [TIME_FORMAT_KEY]: 'standard', [LEGACY_TIME_FORMAT_KEY]: 'frames' }).store).value).toBe('standard');
  });

  it('stores a pick where only a pick writes, and leaves the old setting as it was', () => {
    const { items, store } = storeWith({ [LEGACY_TIME_FORMAT_KEY]: 'standard' });
    timeFormatSetting(store).value = 'standard';
    expect(items.get(`cutroom.ui.${TIME_FORMAT_KEY}`)).toBe(JSON.stringify({ value: 'standard' }));
    expect(items.get(`cutroom.ui.${LEGACY_TIME_FORMAT_KEY}`)).toBe(JSON.stringify({ value: 'standard' }));
    expect(timeFormatSetting(store).value).toBe('standard');
  });

  it('reads timecode when what is stored is no format', () => {
    expect(initialTimeFormat('smpte', 42)).toBe('timecode');
    expect(initialTimeFormat(null, null)).toBe('timecode');
  });
});
