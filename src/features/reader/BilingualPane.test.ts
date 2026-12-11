import { describe, expect, it } from "vitest";
import { matchParagraph } from "./BilingualPane";
import type { BilingualPage } from "./reading-translation";

const page: BilingualPage = {
  page: 2,
  scanned: false,
  paragraphs: [
    {
      id: "left",
      kind: "body",
      box: null,
      preserved: null,
      sentences: [
        {
          id: "a",
          pageFrom: 2,
          pageTo: 2,
          translation: "相同文字",
          text: null,
          box: [15, 110, 180, 130],
        },
        {
          id: "b",
          pageFrom: 2,
          pageTo: 3,
          translation: "相同文字",
          text: null,
          box: [15, 280, 180, 320],
        },
      ],
    },
    {
      id: "right",
      kind: "body",
      box: [440, 280, 610, 320],
      preserved: null,
      sentences: [],
    },
  ],
};

describe("projecting indexed bilingual anchors", () => {
  it("uses the visible PDF position to distinguish equal translations", () => {
    const viewport = { left: 0, top: 180, width: 420, height: 400 } as DOMRect;
    expect(matchParagraph(page, viewport, (_, box) => box)).toBe("b");
    expect(matchParagraph(page, { ...viewport, top: 8 }, (_, box) => box)).toBe(
      "a",
    );
  });

  it("falls back when no indexed geometry can be projected", () => {
    expect(matchParagraph(page, {} as DOMRect, () => null)).toBeUndefined();
  });
});
