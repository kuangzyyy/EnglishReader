import {
  contains,
  glyphsFor,
  originalFor,
  regionsFor,
  slicedMappings,
  union,
} from "./geometry";
import type {
  Box,
  PageIndex,
  Paragraph,
  RawPage,
  Region,
  TextRange,
  Word,
} from "./types";
import type { ScreenPoint } from "../reader/coordinates";

interface LexicalHit {
  word: Word;
  paragraph: Paragraph;
}

type SpanHit = { item: number; offset: number };
const tile = 32;

export function indexPage(packet: PageIndex, page: number) {
  const pages = new Map(packet.raw.map((raw) => [raw.page, raw]));
  const cells = new Map<string, { hit: LexicalHit; box: Box }[]>();
  const items = new Map<
    number,
    { hit: LexicalHit; start: number; end: number }[]
  >();
  for (const paragraph of packet.paragraphs) {
    for (const word of paragraph.words) {
      if (word.pageFrom > page || word.pageTo < page) continue;
      const hit = { word, paragraph };
      for (const range of slicedMappings(
        paragraph.source,
        word.from,
        word.to,
      )) {
        if (range[2] !== page) continue;
        const slots = items.get(range[3]) ?? [];
        slots.push({ hit, start: range[4], end: range[5] });
        items.set(range[3], slots);
      }
      for (const glyph of glyphsFor(paragraph, word, pages)) {
        if (glyph.page !== page) continue;
        const box = glyph.box;
        for (
          let x = Math.floor(box[0] / tile);
          x <= Math.floor(box[2] / tile);
          x++
        ) {
          for (
            let y = Math.floor(box[1] / tile);
            y <= Math.floor(box[3] / tile);
            y++
          ) {
            const key = `${x}:${y}`;
            const bucket = cells.get(key) ?? [];
            bucket.push({ hit, box });
            cells.set(key, bucket);
          }
        }
      }
    }
  }
  return {
    pages,
    at(point: ScreenPoint, live?: SpanHit | null): LexicalHit | null {
      if (live === null) return null;
      if (live)
        return (
          items
            .get(live.item)
            ?.find(
              (word) => word.start <= live.offset && word.end > live.offset,
            )?.hit ?? null
        );
      const key = `${Math.floor(point.x / tile)}:${Math.floor(point.y / tile)}`;
      const candidates = cells
        .get(key)
        ?.filter(({ box }) => contains(box, point.x, point.y));
      return (
        (candidates ?? []).sort(
          (a, b) =>
            (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) -
            (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]),
        )[0]?.hit ?? null
      );
    },
  };
}

const spanMaps = new WeakMap<HTMLElement, WeakMap<Element, number>>();

function textItems(layer: HTMLElement, page: RawPage) {
  const cached = spanMaps.get(layer);
  if (cached) return cached;
  const elements = [
    ...layer.querySelectorAll('span[role="presentation"]:not(.markedContent)'),
  ].filter((span) => span.textContent);
  const items = page.items
    .map((item, index) => ({ text: item.text, index }))
    .filter((item) => item.text);
  if (
    elements.length !== items.length ||
    elements.some((span, index) => span.textContent !== items[index]?.text)
  )
    return undefined;
  const map = new WeakMap(
    elements.map((span, index) => [span, items[index]!.index]),
  );
  spanMaps.set(layer, map);
  return map;
}

/** Use the live PDF.js text layer even when find highlights split a span into nested nodes. */
export function liveTextAt(
  layer: HTMLElement,
  page: RawPage,
  screen: ScreenPoint,
): SpanHit | null | undefined {
  const map = textItems(layer, page);
  if (!map) return undefined;
  const caret = document.caretRangeFromPoint(screen.x, screen.y);
  const node = caret?.startContainer;
  const span = node?.parentElement?.closest(
    'span[role="presentation"]:not(.markedContent)',
  );
  if (
    !span ||
    !layer.contains(span) ||
    !node ||
    node.nodeType !== Node.TEXT_NODE
  )
    return null;
  const item = map.get(span);
  if (item === undefined) return undefined;
  const prefix = document.createRange();
  prefix.selectNodeContents(span);
  prefix.setEnd(node, 0);
  const base = prefix.toString().length;
  const value = node.nodeValue ?? "";
  for (const index of [caret.startOffset, caret.startOffset - 1]) {
    if (index < 0 || index >= value.length || !value[index]?.trim()) continue;
    const probe = document.createRange();
    probe.setStart(node, index);
    probe.setEnd(node, index + 1);
    if (
      [...probe.getClientRects()].some((rect) =>
        contains(
          [rect.left, rect.top, rect.right, rect.bottom],
          screen.x,
          screen.y,
        ),
      )
    ) {
      return { item, offset: base + index };
    }
  }
  return null;
}

export function describe(
  paragraph: Paragraph,
  range: TextRange,
  pages: Map<number, RawPage>,
) {
  return {
    ...range,
    paragraphId: paragraph.id,
    kind: paragraph.kind,
    text: paragraph.text.slice(range.from, range.to),
    original: originalFor(paragraph, range, pages),
    sources: slicedMappings(paragraph.source, range.from, range.to),
    regions: regionsFor(paragraph, range, pages),
  };
}

export function paragraphRange(paragraph: Paragraph): TextRange {
  return {
    id: paragraph.id,
    pageFrom: paragraph.pageFrom,
    pageTo: paragraph.pageTo,
    from: 0,
    to: paragraph.text.length,
  };
}

export function resolveIndexedText(packet: PageIndex, id: string) {
  const pages = new Map(packet.raw.map((page) => [page.page, page]));
  const allSentences = packet.paragraphs.flatMap((paragraph) =>
    paragraph.sentences.map((sentence) => ({
      id: sentence.id,
      paragraphId: paragraph.id,
      text: paragraph.text.slice(sentence.from, sentence.to),
    })),
  );
  for (const paragraph of packet.paragraphs) {
    const word = paragraph.words.find((word) => word.id === id);
    const sentence = paragraph.sentences.find(
      (sentence) => sentence.id === (word?.sentenceId ?? id),
    );
    const range =
      word ??
      sentence ??
      (paragraph.id === id ? paragraphRange(paragraph) : null);
    if (!range) continue;
    const index = allSentences.findIndex(
      (entry) => entry.id === (sentence?.id ?? paragraph.sentences[0]?.id),
    );
    return {
      type: word
        ? ("word" as const)
        : sentence
          ? ("sentence" as const)
          : ("paragraph" as const),
      item: describe(paragraph, range, pages),
      paragraph: describe(paragraph, paragraphRange(paragraph), pages),
      sentence: sentence ? describe(paragraph, sentence, pages) : null,
      previous: index > 0 ? (allSentences[index - 1] ?? null) : null,
      next: index >= 0 ? (allSentences[index + 1] ?? null) : null,
    };
  }
  return null;
}

export function boundsForLine(page: RawPage, items: number[]): Region[] {
  const boxes = items.flatMap((id) =>
    page.items[id]?.box ? [page.items[id]!.box] : [],
  );
  return boxes.length ? [{ page: page.page, box: boxes.reduce(union) }] : [];
}
