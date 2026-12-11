import type { Box } from "../analysis/types";

export function placeDefinition(
  anchor: Box,
  viewportWidth: number,
  viewportHeight: number,
  width: number,
  height: number,
) {
  const padding = 8;
  const gap = 10;
  const [x1, y1, , y2] = anchor;
  const below = viewportHeight - y2 - gap - padding;
  const above = y1 - gap - padding;
  const bottom = below >= height || below >= above;
  const available = Math.max(0, bottom ? below : above);
  const left = Math.max(padding, Math.min(x1, viewportWidth - width - padding));
  const top = bottom ? y2 + gap : y1 - gap - Math.min(height, available);
  return { left, top: Math.max(padding, top), maxHeight: available };
}
