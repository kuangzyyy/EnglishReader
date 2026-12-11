import type {
  Box,
  Glyph,
  Line,
  Mapping,
  Paragraph,
  RawItem,
  RawPage,
  Region,
  TextRange,
} from "./types";

/** PDF.js text matrix and font metrics, independent of measured display glyphs. */
export function logicalBox(item: RawItem): Box {
  const [a, b, c, d, x, y] = item.matrix;
  const axis = Math.hypot(a, b) || 1;
  const height = Math.hypot(c, d) || Math.abs(item.height) || 1;
  const advance = Math.abs(item.width);
  const dx = advance * (a / axis || (b === 0 ? 1 : 0));
  const dy = (advance * b) / axis;
  return [
    Math.min(x, x + dx),
    Math.min(y, y + dy) - height * 0.23,
    Math.max(x, x + dx),
    Math.max(y, y + dy) + height * 0.81,
  ];
}

export function union(a: Box, b: Box): Box {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

export function contains(box: Box, x: number, y: number) {
  return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
}

export function slicedMappings(
  source: Mapping[],
  from: number,
  to: number,
): Mapping[] {
  // Ranges are sorted by their output offsets.
  let low = 0;
  let high = source.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (source[middle]![1] <= from) low = middle + 1;
    else high = middle;
  }
  const slices: Mapping[] = [];
  for (let index = low; index < source.length; index++) {
    const part = source[index]!;
    if (part[0] >= to) break;
    const start = Math.max(from, part[0]);
    const end = Math.min(to, part[1]);
    const direct = part[1] - part[0] === part[5] - part[4];
    slices.push([
      start,
      end,
      part[2],
      part[3],
      direct ? part[4] + start - part[0] : part[4],
      direct ? part[5] - (part[1] - end) : part[5],
    ]);
  }
  return slices;
}

function glyphBox(glyph: Glyph): Box {
  return [glyph[2], glyph[3], glyph[4], glyph[5]];
}

export function glyphsFor(
  paragraph: Paragraph,
  range: TextRange,
  pages: Map<number, RawPage>,
) {
  return slicedMappings(paragraph.source, range.from, range.to).flatMap(
    (part) => {
      const item = pages.get(part[2])?.items[part[3]];
      return (item?.glyphs ?? [])
        .filter((glyph) => glyph[0] < part[5] && glyph[1] > part[4])
        .map((glyph) => ({
          page: part[2],
          item: part[3],
          box: glyphBox(glyph),
        }));
    },
  );
}

export function regionsFor(
  paragraph: Paragraph,
  range: TextRange,
  pages: Map<number, RawPage>,
): Region[] {
  const glyphs = glyphsFor(paragraph, range, pages);
  const remaining = new Map<string, Box[]>();
  for (const glyph of glyphs) {
    const key = `${glyph.page}:${glyph.item}`;
    const boxes = remaining.get(key) ?? [];
    boxes.push(glyph.box);
    remaining.set(key, boxes);
  }
  return paragraph.lines.flatMap((line: Line) => {
    const boxes = line.items.flatMap(
      (item) => remaining.get(`${line.page}:${item}`) ?? [],
    );
    return boxes.length ? [{ page: line.page, box: boxes.reduce(union) }] : [];
  });
}

export function originalFor(
  paragraph: Paragraph,
  range: TextRange,
  pages: Map<number, RawPage>,
) {
  const parts = slicedMappings(paragraph.source, range.from, range.to);
  let previous: Mapping | undefined;
  let result = "";
  for (const part of parts) {
    const item = pages.get(part[2])?.items[part[3]];
    if (!item) continue;
    if (previous) {
      const old = pages.get(previous[2])?.items[previous[3]];
      if (previous[2] === part[2] && previous[3] === part[3]) {
        result += item.text.slice(previous[5], Math.max(previous[5], part[4]));
      } else {
        const sameLine = paragraph.lines.some(
          (line) =>
            line.page === part[2] &&
            part[2] === previous?.[2] &&
            line.items.includes(part[3]) &&
            line.items.includes(previous[3]),
        );
        result +=
          (old?.text.slice(previous[5]) ?? "") +
          (sameLine ? " " : "\n") +
          item.text.slice(0, part[4]);
      }
    }
    const start =
      previous?.[2] === part[2] && previous[3] === part[3]
        ? Math.max(previous[5], part[4])
        : part[4];
    result += item.text.slice(start, part[5]);
    previous = part;
  }
  return result;
}
