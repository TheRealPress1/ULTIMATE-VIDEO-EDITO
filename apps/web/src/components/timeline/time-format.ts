/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { DEFAULT_FRAME_RATE } from '@diffusionstudio/runtime/frame-rate';
import { formatFrameTimecode, timecodeBase, timecodeNumber } from '@diffusionstudio/runtime/timecode';

import type { Rational } from '@diffusionstudio/runtime/frame-rate';

export type TimeFormat = 'standard' | 'timecode' | 'frames';

export const TIME_FORMAT_OPTIONS: { value: TimeFormat; label: string; example: string }[] = [
  { value: 'standard', label: 'Standard', example: 'MM:SS:CS' },
  { value: 'timecode', label: 'Timecode', example: 'HH:MM:SS:FF' },
  { value: 'frames', label: 'Frames', example: '30f' },
];

function pad(value: number) {
  return Math.floor(value).toString().padStart(2, '0');
}

/**
 * Formats a frame position into a display string according to the
 * selected {@link TimeFormat}.
 *
 * - `standard`: minutes, seconds and centiseconds (`MM:SS:CS`) of the
 *   timecode, as the ruler and the monitor count them: at 23.976, where
 *   timecode runs 0.1% behind the wall, frame 86400 reads 60:00 under all
 *   three, not the wall's 60:03
 * - `timecode`: the project's timecode, `HH:MM:SS:FF` (`HH:MM:SS;FF` in drop-frame)
 * - `frames`: the raw frame count (e.g. `30f`)
 */
export function formatFrames(frame: number, rate: Rational, format: TimeFormat) {
  const safeRate = rate.num > 0 && rate.den > 0 && Number.isFinite(rate.num / rate.den) ? rate : DEFAULT_FRAME_RATE;
  const safeFrame = Number.isFinite(frame) ? Math.max(0, frame) : 0;

  switch (format) {
    case 'frames':
      return `${Math.round(safeFrame)}f`;
    case 'timecode':
      return formatFrameTimecode(Math.floor(safeFrame), safeRate);
    case 'standard':
    default: {
      // Counted in labels, as the ruler is, keeping the playhead's share of its frame.
      const whole = Math.floor(safeFrame);
      const t = (timecodeNumber(whole, safeRate) + (safeFrame - whole)) / timecodeBase(safeRate);
      const minutes = Math.floor(t / 60);
      const seconds = Math.floor(t % 60);
      const centiseconds = Math.floor((t % 1) * 100);
      return `${pad(minutes)}:${pad(seconds)}:${pad(centiseconds)}`;
    }
  }
}
