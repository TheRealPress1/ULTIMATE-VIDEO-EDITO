import { layoutMetrics } from "./tokens";

// The geometry of a one-, two- or four-up layout, not a component: place each
// source as its own `<video>` (or `<image>`) at a slot, so every clip stays an
// element of its own that can be trimmed, moved and resized by hand. A grid
// rendered from a list is one element in the file for all its clips, and the
// editor refuses to edit them one by one. See `compositions/product-tour.tsx`.

export type Slot = {
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
};

export function mediaGridSlots(width: number, height: number, count: number): Slot[] {
  if (count !== 1 && count !== 2 && count !== 4) {
    throw new Error(`A media grid has 1, 2, or 4 slots; asked for ${count}.`);
  }

  if (count === 1) {
    return [{ x: 0, y: 0, width, height, cornerRadius: 0 }];
  }

  const { margin, gap, cornerRadius } = layoutMetrics(width, height);
  const availableWidth = width - margin * 2;
  const availableHeight = height - margin * 2;

  if (count === 2) {
    const isPortrait = height > width;
    const size = isPortrait
      ? Math.min(availableWidth, (availableHeight - gap) / 2)
      : Math.min((availableWidth - gap) / 2, availableHeight);
    const gridWidth = isPortrait ? size : size * 2 + gap;
    const gridHeight = isPortrait ? size * 2 + gap : size;
    const left = (width - gridWidth) / 2;
    const top = (height - gridHeight) / 2;

    return [
      { x: left, y: top, width: size, height: size, cornerRadius },
      {
        x: isPortrait ? left : left + size + gap,
        y: isPortrait ? top + size + gap : top,
        width: size,
        height: size,
        cornerRadius,
      },
    ];
  }

  const size = Math.min((availableWidth - gap) / 2, (availableHeight - gap) / 2);
  const gridSize = size * 2 + gap;
  const left = (width - gridSize) / 2;
  const top = (height - gridSize) / 2;

  return [
    { x: left, y: top, width: size, height: size, cornerRadius },
    { x: left + size + gap, y: top, width: size, height: size, cornerRadius },
    { x: left, y: top + size + gap, width: size, height: size, cornerRadius },
    {
      x: left + size + gap,
      y: top + size + gap,
      width: size,
      height: size,
      cornerRadius,
    },
  ];
}
