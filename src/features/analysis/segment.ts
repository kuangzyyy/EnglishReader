import { logicalBox, slicedMappings } from "./geometry";
import type {
  Mapping,
  Paragraph,
  RawPage,
  RawParagraph,
  TextRange,
} from "./types";

const abbreviation = new Set([
  "mr",
  "mrs",
  "ms",
  "mx",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "al",
  "fig",
  "figs",
  "eq",
  "eqs",
  "sec",
  "secs",
  "chap",
  "vol",
  "no",
  "nos",
  "pp",
  "e.g",
  "i.e",
  "cf",
  "ref",
  "refs",
  "ed",
  "eds",
  "approx",
  "inc",
  "dept",
  "rev",
]);
const compoundStart =
  /^(?:self|well|cross|high|low|real|time|long|short|open|two|three|pre|post|anti|non|state|part|full|cost|user|co|re)$/i;
const typicalContinuation =
  /^(?:mation|tion|sion|tions|ment|ments|gories|ical|icity|ability|ibility|duction|nition|formance|ficient|guage|tween|tional|sis|ture|view|ware|gram|rithm)/i;
const punctuation = /[.!?]/;
const letter = /\p{L}/u;
const digit = /\d/;
const token =
  /(?:\b(?:[A-Za-z]\.){2,})|(?:[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:(?:['-](?=[\p{L}\p{N}])|\.(?=\d))[\p{L}\p{N}\p{M}]+)*)/gu;

export function sentenceSpans(text: string): [number, number][] {
  const result: [number, number][] = [];
  let beginning = 0;
  let nesting = 0;
  function append(end: number) {
    while (beginning < end && /\s/.test(text[beginning]!)) beginning++;
    if (beginning < end) result.push([beginning, end]);
    beginning = end;
  }
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (character === "(" || character === "[" || character === "{") nesting++;
    if (character === ")" || character === "]" || character === "}")
      nesting = Math.max(0, nesting - 1);
    if (!punctuation.test(character)) continue;

    let end = index + 1;
    while (end < text.length && punctuation.test(text[end]!)) end++;
    const mark = text.slice(index, end);
    const before = text[index - 1] ?? "";
    const after = text[end] ?? "";
    if (
      mark === "." &&
      ((digit.test(before) && digit.test(after)) ||
        (letter.test(before) && letter.test(after)))
    )
      continue;
    const preceding = text
      .slice(Math.max(beginning, index - 28), index)
      .match(/([A-Za-z.]+)$/)?.[1];
    if (mark === "." && preceding) {
      const name = preceding.replace(/^\.+/, "");
      if (
        abbreviation.has(name.toLowerCase()) ||
        /^(?:[A-Z]\.)+[A-Z]$/.test(name) ||
        (/^[A-Z]$/.test(name) && /^[\s'"]+[A-Z]/.test(text.slice(end)))
      )
        continue;
    }
    while (end < text.length && /["')\]}]/.test(text[end]!)) end++;
    if (nesting && !/[)\]}]$/.test(text.slice(index, end))) continue;
    const citations = text
      .slice(end)
      .match(/^(?:\s*\[\d+(?:\s*[,;–-]\s*\d+)*\])+/);
    if (citations) end += citations[0].length;
    const lookahead = text.slice(end).trimStart();
    if (
      lookahead &&
      /^[a-z,;:]/.test(lookahead) &&
      (mark === "..." || /["']$/.test(text.slice(index, end)))
    ) {
      index = end - 1;
      continue;
    }
    if (
      text[end] &&
      !/\s/.test(text[end]!) &&
      text[end] !== '"' &&
      text[end] !== "'"
    )
      continue;
    append(end);
    index = end - 1;
  }
  append(text.trimEnd().length);
  return result;
}

function clean(character: string) {
  return character
    .normalize("NFKC")
    .replace(/[\u00ad\u200b\ufeff]/g, "")
    .replace(/[‘’‚‛ʼ]/gu, "'")
    .replace(/[“”„‟]/gu, '"')
    .replace(/[‐‑−]/gu, "-")
    .replace(/…/g, "...")
    .replace(/\s/gu, " ");
}

export function normalizeParagraph(
  draft: RawParagraph,
  pages: Map<number, RawPage>,
  known: Set<string>,
) {
  let text = "";
  const source: Mapping[] = [];
  const notes = new Set(draft.notes);
  let pendingSpace:
    { page: number; item: number; start: number; end: number } | undefined;
  let wantsSpace = false;

  function append(value: string, location?: typeof pendingSpace) {
    const from = text.length;
    text += value;
    if (!location) return;
    const previous = source.at(-1);
    const width = location.end - location.start;
    if (
      previous &&
      previous[1] === from &&
      previous[2] === location.page &&
      previous[3] === location.item &&
      previous[5] === location.start &&
      previous[1] - previous[0] === previous[5] - previous[4] &&
      width === value.length
    ) {
      previous[1] = text.length;
      previous[5] = location.end;
    } else {
      source.push([
        from,
        text.length,
        location.page,
        location.item,
        location.start,
        location.end,
      ]);
    }
  }

  for (const [lineIndex, line] of draft.lines.entries()) {
    const page = pages.get(line.page);
    const lastLine = draft.lines[lineIndex - 1];
    const previousItem =
      lastLine && pages.get(lastLine.page)?.items[lastLine.items.at(-1)!];
    if (lineIndex > 0) {
      const firstWord = line.preview
        .match(/^\s*([a-zA-Z]+)/)?.[1]
        ?.toLowerCase();
      const lastWord = text
        .match(/([a-zA-Z]+(?:-[a-zA-Z]+)*)-$/)?.[1]
        ?.toLowerCase();
      if (firstWord && lastWord) {
        const simple = lastWord + firstWord;
        const compound = lastWord + "-" + firstWord;
        if (
          !lastWord.includes("-") &&
          !known.has(compound) &&
          (known.has(simple) ||
            (!compoundStart.test(lastWord) &&
              typicalContinuation.test(firstWord)))
        ) {
          text = text.slice(0, -1);
          const last = source.at(-1);
          if (last && last[1] > text.length) {
            if (last[0] === text.length) source.pop();
            else {
              last[1]--;
              last[5]--;
            }
          }
        } else if (
          !known.has(compound) &&
          !lastWord.includes("-") &&
          !compoundStart.test(lastWord)
        ) {
          notes.add("hyphen-uncertain");
        }
        wantsSpace = false;
      } else wantsSpace = !previousItem?.text.trimEnd().endsWith("\u00ad");
      pendingSpace = undefined;
    }

    let previousIndex: number | undefined;
    for (const index of line.items) {
      const item = page?.items[index];
      if (!item) continue;
      const previous =
        previousIndex === undefined ? undefined : page?.items[previousIndex];
      const gap = previous ? logicalBox(item)[0] - logicalBox(previous)[2] : 0;
      const letterBoundary =
        /[\p{L}\p{N}.!?,;:)\]]$/u.test(text) &&
        /^[\p{L}\p{N}([]/u.test(item.text);
      if (previous && gap >= Math.max(1.2, line.size * 0.13) && letterBoundary)
        wantsSpace = true;
      let offset = 0;
      for (const character of item.text) {
        const position = {
          page: line.page,
          item: index,
          start: offset,
          end: offset + character.length,
        };
        offset = position.end;
        const value = clean(character);
        if (!value) continue;
        if (/^ +$/.test(value)) {
          wantsSpace = true;
          pendingSpace ??= position;
        } else {
          if (wantsSpace && text.length) append(" ", pendingSpace);
          pendingSpace = undefined;
          wantsSpace = false;
          append(value, position);
        }
      }
      previousIndex = index;
    }
  }
  return { text, source, notes: [...notes] };
}

function indexedRange(
  prefix: string,
  symbol: string,
  source: Mapping[],
  from: number,
  to: number,
  fallbackPage: number,
): TextRange {
  const parts = slicedMappings(source, from, to);
  const first = parts[0];
  const last = parts.at(-1);
  return {
    id: `${prefix}:${symbol}:${first?.[2] ?? fallbackPage}.${first?.[3] ?? 0}.${first?.[4] ?? from}.${from}`,
    from,
    to,
    pageFrom: first?.[2] ?? fallbackPage,
    pageTo: last?.[2] ?? fallbackPage,
  };
}

export function indexParagraph(
  draft: RawParagraph,
  pages: Map<number, RawPage>,
  known: Set<string>,
  prefix: string,
): Paragraph {
  const { text, source, notes } = normalizeParagraph(draft, pages, known);
  const first = draft.lines[0]!;
  const sentences =
    draft.kind === "page-number"
      ? []
      : sentenceSpans(text).map(([from, to], index) => ({
          ...indexedRange(prefix, "s", source, from, to, first.page),
          index,
        }));
  const words = sentences.flatMap((sentence) =>
    [...text.slice(sentence.from, sentence.to).matchAll(token)].map((match) => {
      const from = sentence.from + match.index;
      return {
        ...indexedRange(
          prefix,
          "w",
          source,
          from,
          from + match[0].length,
          first.page,
        ),
        sentenceId: sentence.id,
      };
    }),
  );
  return {
    id: `${prefix}:p:${first.page}.${first.items[0] ?? 0}`,
    kind: draft.kind,
    pageFrom: first.page,
    pageTo: draft.lines.at(-1)!.page,
    text,
    source,
    notes,
    lines: draft.lines,
    sentences,
    words,
  };
}
