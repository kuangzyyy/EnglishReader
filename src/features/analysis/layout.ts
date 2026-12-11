import { logicalBox, union } from "./geometry";
import type {
  ContentKind,
  Line,
  RawItem,
  RawPage,
  RawParagraph,
} from "./types";

const width = (item: { box: number[] }) => item.box[2]! - item.box[0]!;
const fontSize = (item: RawItem) =>
  Math.hypot(item.matrix[2], item.matrix[3]) || item.height || 10;
const median = (values: number[], fallback: number) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? fallback;

export interface Evidence {
  edges: string[];
  complete: string[];
}

function edgeKey(part: "top" | "bottom", text: string) {
  return (
    part +
    ":" +
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/^\d+\s+|\s+\d+$/g, "")
      .replace(/\d+/g, "#")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function bandItems(page: RawPage) {
  const ordered = page.items
    .map((item, index) => ({ item: { ...item, box: logicalBox(item) }, index }))
    .filter(({ item }) => item.text.trim().length)
    .sort(
      (a, b) =>
        b.item.matrix[5] - a.item.matrix[5] ||
        a.item.box[0] - b.item.box[0] ||
        a.index - b.index,
    );
  const normal = median(
    ordered.map(({ item }) => fontSize(item)),
    10,
  );
  const rows: { baseline: number; pieces: typeof ordered }[] = [];
  for (const piece of ordered) {
    const baseline = piece.item.matrix[5];
    const current = rows.at(-1);
    if (
      current &&
      current.baseline - baseline <= Math.max(2.2, normal * 0.37)
    ) {
      current.pieces.push(piece);
    } else {
      rows.push({ baseline, pieces: [piece] });
    }
  }
  return { rows, normal };
}

function rowText(pieces: { item: RawItem }[]) {
  return [...pieces]
    .sort((a, b) => a.item.box[0] - b.item.box[0])
    .map(({ item }) => item.text)
    .join(" ")
    .trim();
}

export function collectEvidence(page: RawPage): Evidence {
  const { rows } = bandItems(page);
  const [, , , top] = page.bounds;
  const height = top - page.bounds[1];
  const edges = rows.flatMap((row) => {
    const position = (row.baseline - page.bounds[1]) / height;
    const text = rowText(row.pieces);
    return text.length > 2 && (position < 0.085 || position > 0.915)
      ? [edgeKey(position > 0.915 ? "top" : "bottom", text)]
      : [];
  });
  const complete = new Set<string>();
  for (const item of page.items) {
    for (const match of item.text
      .normalize("NFKC")
      .matchAll(/\b[a-zA-Z]{2,}(?:-[a-zA-Z]{2,})*\b/g)) {
      const end = match.index + match[0].length;
      if (item.text[end] !== "-" || end < item.text.length - 1)
        complete.add(match[0].toLowerCase());
    }
  }
  return { edges: [...new Set(edges)], complete: [...complete] };
}

function rowSegments(page: RawPage) {
  const { rows, normal } = bandItems(page);
  // Narrow typeset gutters can be only 14 PDF pt. Merge inside a column
  // after identifying the gutter, rather than merging through it up front.
  const threshold = Math.max(8, normal * 0.82);
  const segments = rows.map(({ baseline, pieces }) => {
    const sorted = pieces.sort(
      (a, b) => a.item.box[0] - b.item.box[0] || a.index - b.index,
    );
    const groups: (typeof sorted)[] = [];
    let previous = -Infinity;
    for (const piece of sorted) {
      if (piece.item.box[0] - previous > threshold || groups.length === 0)
        groups.push([]);
      groups.at(-1)!.push(piece);
      previous = Math.max(previous, piece.item.box[2]);
    }
    return {
      baseline,
      groups: groups.map((group) => ({
        box: group.map(({ item }) => item.box).reduce(union),
        items: group.map(({ index }) => index),
        preview: rowText(group),
      })),
    };
  });
  return { segments, normal };
}

type Row = ReturnType<typeof rowSegments>["segments"][number];

function gutters(rows: Row[], page: RawPage, normal: number) {
  const [left, , right] = page.bounds;
  const span = right - left;
  const candidates: { x: number; score: number; support: number }[] = [];
  for (let x = left + span * 0.23; x <= right - span * 0.23; x += 2) {
    let support = 0;
    let score = 0;
    for (const row of rows) {
      if (row.groups.some((part) => part.box[0] < x && part.box[2] > x)) {
        score -= 0.45;
        continue;
      }
      const a = row.groups.filter((part) => part.box[2] <= x).at(-1);
      const b = row.groups.find((part) => part.box[0] >= x);
      if (a && b && width(a) > normal * 3 && width(b) > normal * 3) {
        const gap = b.box[0] - a.box[2];
        const distance = Math.abs(x - (a.box[2] + b.box[0]) / 2);
        support++;
        score += 2 - distance / gap;
      }
    }
    if (support >= 3 && score > 2) candidates.push({ x, score, support });
  }
  const best: number[] = [];
  for (const candidate of candidates.sort(
    (a, b) => b.score - a.score || b.support - a.support || a.x - b.x,
  )) {
    if (best.every((x) => Math.abs(x - candidate.x) > span * 0.2))
      best.push(candidate.x);
    if (best.length >= 2) break;
  }
  return best.sort((a, b) => a - b);
}

function classify(
  line: Line,
  page: RawPage,
  normal: number,
  repeated: Set<string>,
): ContentKind {
  const text = line.preview.trim();
  const height = page.bounds[3] - page.bounds[1];
  const at = ((line.box[1] + line.box[3]) / 2 - page.bounds[1]) / height;
  if (/^(?:[ivxlc]{1,6}|\d{1,5})$/i.test(text) && (at < 0.1 || at > 0.94))
    return "page-number";
  if (at > 0.9 && repeated.has(edgeKey("top", text))) return "header";
  if (at < 0.1 && repeated.has(edgeKey("bottom", text))) return "footer";
  const caption = /^(?:fig(?:ure)?\.?|table|图|表)\s*\d+(?:\.\d+)*/iu.exec(
    text,
  );
  if (caption && /^(?:\s*[:.–-]|\s+[A-Z])/u.test(text.slice(caption[0].length)))
    return "caption";
  if (/^abstract\s*(?:$|[—:-])/i.test(text)) return "abstract";
  if (/^(?:references|bibliography|works cited)$/i.test(text)) return "heading";
  if (
    /[=∑∫√≤≥∞±]/u.test(text) &&
    text.split(/\s+/).filter((token) => /\p{L}{3,}/u.test(token)).length <= 3
  )
    return "formula";
  if (
    at < 0.24 &&
    line.size <= normal * 0.85 &&
    /^(?:\d{1,2}[ .]|[*†‡]|https?:)/.test(text)
  )
    return "footnote";
  if (
    line.size >= normal * 1.2 &&
    at > 0.76 &&
    width(line) > 160 &&
    text.length <= 185
  )
    return "title";
  if (line.size >= normal * 1.36 && text.length <= 185)
    return at > 0.68 && line.size >= normal * 1.59 ? "title" : "heading";
  if (
    text.length < 85 &&
    /^\d+(?:\.\d+)*\s+[A-Z]/.test(text) &&
    !/[.!?]$/.test(text) &&
    text.split(/\s+/).length <= 10
  )
    return "heading";
  return "body";
}

function orientedLines(page: RawPage, repeated: Set<string>) {
  const { segments, normal } = rowSegments(page);
  const split = gutters(segments, page, normal);
  const ordered: Line[] = [];
  const zone: Line[] = [];
  const separator = "\u2022";

  function flush() {
    ordered.push(
      ...zone.sort(
        (a, b) =>
          a.column - b.column || b.box[3] - a.box[3] || a.box[0] - b.box[0],
      ),
    );
    zone.length = 0;
  }

  function make(
    groups: Row["groups"],
    column: number,
    kind?: ContentKind,
  ): Line {
    const items = groups.flatMap((group) => group.items);
    const line: Line = {
      page: page.page,
      items,
      box: groups.map((group) => group.box).reduce(union),
      column,
      size: median(
        items.map((index) => fontSize(page.items[index]!)),
        normal,
      ),
      kind: "body",
      preview: groups.map((group) => group.preview).join(" "),
      uncertain: items.some((index) => {
        const item = page.items[index]!;
        return (
          item.direction === "rtl" ||
          Math.abs(item.matrix[1]) > Math.abs(item.matrix[0]) * 0.35 ||
          (!item.width && item.text.trim().length > 1)
        );
      }),
    };
    line.kind = kind ?? classify(line, page, normal, repeated);
    return line;
  }

  let previousBaseline = Infinity;
  for (const row of segments) {
    if (previousBaseline - row.baseline > normal * 2.65) flush();
    previousBaseline = row.baseline;
    const { groups } = row;
    const edge = groups.length === 1 ? make(groups, -1) : undefined;
    if (edge && ["header", "footer", "page-number"].includes(edge.kind)) {
      flush();
      ordered.push(edge);
      continue;
    }
    const crossing = groups.some(({ box }) =>
      split.some((x) => box[0] < x - 4 && box[2] > x + 4),
    );
    const tabular =
      groups.length >= 3 &&
      groups.filter(({ preview }) =>
        /^(?:[✓✗]|[-+−]?\d+(?:[.,]\d+)*%?)$/u.test(preview.trim()),
      ).length >= 2;
    if (!split.length || crossing || tabular) {
      flush();
      const line = make(groups, 0, tabular ? "table" : undefined);
      if (tabular || (groups.length > 1 && !crossing && !split.length)) {
        line.uncertain = true;
        if (
          line.kind === "body" &&
          /[:=\d]/.test(groups.map((group) => group.preview).join(separator))
        )
          line.kind = "unknown";
      }
      line.column = split.length ? -1 : 0;
      ordered.push(line);
      continue;
    }
    const byColumn = new Map<number, Row["groups"]>();
    for (const group of groups) {
      const column = split.filter((x) => group.box[0] >= x).length;
      const parts = byColumn.get(column) ?? [];
      parts.push(group);
      byColumn.set(column, parts);
    }
    for (const [column, groups] of byColumn) {
      const line = make(groups, column);
      if (
        byColumn.size === 1 &&
        (line.kind === "title" || line.kind === "abstract") &&
        row.baseline > page.bounds[3] * 0.68
      ) {
        flush();
        ordered.push({ ...line, column: -1 });
      } else zone.push(line);
    }
  }
  flush();
  return { ordered, normal };
}

function breakParagraph(old: RawParagraph, next: Line, normal: number) {
  const previous = old.lines.at(-1)!;
  if (previous.column !== next.column || previous.kind !== next.kind)
    return true;
  if (
    ["title", "heading", "page-number", "formula", "header", "footer"].includes(
      next.kind,
    )
  )
    return true;
  const gap = previous.box[1] - next.box[3];
  if (gap > normal * 0.82 || next.box[3] > previous.box[3] + normal * 0.35)
    return true;
  const first = old.lines[0]!;
  const indent =
    next.box[0] - Math.min(...old.lines.map((line) => line.box[0]));
  return (
    old.lines.length > 1 &&
    indent > normal * 0.8 &&
    Math.abs(next.box[0] - previous.box[0]) > normal * 0.8 &&
    (/[.!?]["')\]]?$/.test(previous.preview) ||
      next.box[0] > first.box[0] + normal)
  );
}

export function layoutPage(
  page: RawPage,
  repeated: Set<string>,
  inReferences: boolean,
) {
  const { ordered, normal } = orientedLines(page, repeated);
  const paragraphs: RawParagraph[] = [];
  let references = inReferences;
  let abstractColumn: number | undefined;
  for (const line of ordered) {
    if (/^(?:references|bibliography|works cited)$/i.test(line.preview))
      references = true;
    if (line.kind === "abstract") abstractColumn = line.column;
    else if (line.kind === "heading" || line.column !== abstractColumn)
      abstractColumn = undefined;
    if (line.kind === "body") {
      if (references) line.kind = "reference";
      else if (abstractColumn !== undefined) line.kind = "abstract";
    }
    const previous = paragraphs.at(-1);
    if (!previous || breakParagraph(previous, line, normal)) {
      paragraphs.push({
        lines: [line],
        kind: line.kind,
        notes: line.uncertain ? ["layout-uncertain"] : [],
      });
    } else {
      previous.lines.push(line);
      if (line.uncertain && !previous.notes.length)
        previous.notes.push("layout-uncertain");
    }
  }
  return { paragraphs, references };
}

const bodyKind = (paragraph: RawParagraph) =>
  paragraph.kind === "body" || paragraph.kind === "abstract";

export function mergePage(
  carry: RawParagraph[],
  next: RawParagraph[],
  page: number,
  lastPage: boolean,
) {
  const previous = carry.find(bodyKind);
  const following = next.find(bodyKind);
  if (previous && following) {
    const tail = previous.lines.at(-1)!;
    const head = following.lines[0]!;
    const adjacent = tail.page === page - 1 && head.page === page;
    const shortContinuation = page - previous.lines[0]!.page <= 5;
    if (
      adjacent &&
      shortContinuation &&
      previous.kind === following.kind &&
      !/[.!?][\]"')]*$/.test(tail.preview.trimEnd()) &&
      (/^[a-z(,]/.test(head.preview) || /[,;:-]$/.test(tail.preview))
    ) {
      const merged = {
        ...previous,
        lines: [...previous.lines, ...following.lines],
        notes: [...new Set([...previous.notes, ...following.notes])],
      };
      carry = carry.map((part) => (part === previous ? merged : part));
      next = next.map((part) => (part === following ? merged : part));
      carry = carry.filter((part) => part !== merged);
    }
  }
  if (lastPage) return { ready: [...carry, ...next], carry: [] };
  let trailing = next.length - 1;
  while (trailing >= 0 && !bodyKind(next[trailing]!)) trailing--;
  if (trailing < 0) return { ready: [...carry, ...next], carry: [] };
  return {
    ready: [...carry, ...next.slice(0, trailing)],
    carry: next.slice(trailing),
  };
}
