import { describe, expect, it } from "vitest";
import { indexBatch } from "./batch";
import { describe as describeRange, indexPage } from "./lookup";
import { sentenceSpans } from "./segment";
import type { Glyph, RawItem, RawPage } from "./types";

function line(text: string, x: number, y: number, size = 10): RawItem {
  let edge = x;
  const glyphs: Glyph[] = [...text].map((char, index) => {
    const start = edge;
    edge += char === "W" ? 9 : char === "i" ? 3 : 5;
    return [index, index + 1, start, y - 2, edge, y + 8];
  });
  return {
    text,
    matrix: [size, 0, 0, size, x, y],
    box: [x, y - 2, edge, y + 8],
    width: edge - x,
    height: size,
    eol: true,
    font: "serif",
    direction: "ltr",
    glyphs,
  };
}

function sheet(page: number, items: RawItem[]): RawPage {
  return { page, items, bounds: [0, 0, 612, 792], fonts: {}, notes: [] };
}

describe("document analysis", () => {
  it("assigns the same order, text and IDs with different display geometry", () => {
    const pages = [
      sheet(1, [
        line("Title for the document", 60, 730, 20),
        line("Right first sentence.", 340, 610),
        line("Right second sentence.", 340, 598),
        line("Left first sentence.", 50, 610),
        line("Left second sentence.", 50, 598),
      ]),
    ];
    const resized = pages.map((page) => ({
      ...page,
      items: page.items.map((item, i) => ({
        ...item,
        box: [
          20 * i,
          900 - 70 * i,
          450 + 20 * i,
          920 - 70 * i,
        ] as RawItem["box"],
        glyphs:
          i % 2
            ? []
            : item.glyphs.map(([a, b, x1, y1, x2, y2]): Glyph => [
                a,
                b,
                x1 * 1.5,
                y1 * 1.5,
                x2 * 1.5,
                y2 * 1.5,
              ]),
      })),
    }));
    const run = (pages: RawPage[]) =>
      indexBatch(
        { pages, start: 1, end: 1, total: 1, carry: [], references: false },
        new Set(),
        new Set(),
        "digest:v2",
      ).paragraphs;
    expect(run(pages).length).toBeGreaterThan(0);
    expect(run(resized)).toEqual(run(pages));
  });

  it("keeps academic names, decimals, citations, quotations and ellipses inside their sentences", () => {
    const sentences = [
      "Dr. Reed, et al. measured 3.14 and used Eq. 2 (see Fig. 1). [12]",
      'Prof. Lee asked, "Is release 2.1 ready?"',
      "Mr. Cruz said it varies ... across runs, i.e. across all trials.",
      "Really!",
    ];
    const text = sentences.join(" ");
    expect(
      sentenceSpans(text).map(([left, right]) => text.slice(left, right)),
    ).toEqual(sentences);
  });

  it("recovers geometric order and preserves cross-page sentences independently of batch boundaries", () => {
    const left = [
      "Left alpha starts reading here.",
      "Left beta describes the method.",
      "Left gamma closes the column.",
    ];
    const right = [
      "Right alpha opens the column.",
      "Right beta gives the results.",
      "Right gamma ends the report.",
    ];
    const first = sheet(1, [
      ...right.map((text, i) => line(text, 325, 640 - i * 15)).reverse(),
      line("A title spanning both columns of this proof", 60, 715, 20),
      ...left.map((text, i) => line(text, 55, 640 - i * 15)).reverse(),
      line("This sentence continues across pages and is", 55, 102),
    ]);
    const second = sheet(2, [
      line("on the next page, with the same ID.", 55, 700),
      line("Another sentence follows.", 55, 685),
    ]);
    const evidence = new Set<string>();
    const single = indexBatch(
      {
        pages: [first, second],
        start: 1,
        end: 2,
        total: 2,
        carry: [],
        references: false,
      },
      evidence,
      evidence,
      "sha:v1",
    );
    const a = indexBatch(
      {
        pages: [first],
        start: 1,
        end: 1,
        total: 2,
        carry: [],
        references: false,
      },
      evidence,
      evidence,
      "sha:v1",
    );
    const b = indexBatch(
      {
        pages: [first, second],
        start: 2,
        end: 2,
        total: 2,
        carry: a.carry,
        references: a.references,
      },
      evidence,
      evidence,
      "sha:v1",
    );
    expect([...a.paragraphs, ...b.paragraphs]).toEqual(single.paragraphs);
    const full = single.paragraphs.map((paragraph) => paragraph.text).join(" ");
    expect(full.indexOf(left[2]!)).toBeLessThan(full.indexOf(right[0]!));
    expect(full).toContain(
      "This sentence continues across pages and is on the next page, with the same ID.",
    );
  });

  it("maps joined text back to both raw lines and keeps a compound and repeated occurrences", () => {
    const page = sheet(1, [
      line("WWW and iii approach the infor-", 54, 700),
      line("mation with a state-of-the-art approach and ﬁles.", 54, 685),
    ]);
    const { paragraphs } = indexBatch(
      {
        pages: [page],
        start: 1,
        end: 1,
        total: 1,
        carry: [],
        references: false,
      },
      new Set(),
      new Set(),
      "sha:v1",
    );
    const paragraph = paragraphs[0]!;
    expect(paragraph.text).toBe(
      "WWW and iii approach the information with a state-of-the-art approach and files.",
    );
    const words = paragraph.words.filter(
      (word) => paragraph.text.slice(word.from, word.to) === "approach",
    );
    expect(new Set(words.map((word) => word.id)).size).toBe(2);
    const info = paragraph.words.find(
      (word) => paragraph.text.slice(word.from, word.to) === "information",
    )!;
    const mapped = describeRange(paragraph, info, new Map([[1, page]]));
    expect(mapped.original).toBe("infor-\nmation");
    expect(mapped.regions).toHaveLength(2);
    expect(mapped.sources.map((part) => part[3])).toEqual([0, 1]);
    const hits = indexPage(
      { page: 1, status: "ready", raw: [page], paragraphs },
      1,
    );
    expect(hits.at({ x: 55, y: 701 })?.word.id).toBe(paragraph.words[0]?.id);
    expect(hits.at({ x: 400, y: 701 })).toBeNull();
    expect(mapped.id).toMatch(/^sha:v1:w:/);
  });
});
