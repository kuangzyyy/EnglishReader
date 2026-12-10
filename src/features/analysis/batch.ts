import { layoutPage, mergePage } from "./layout";
import { indexParagraph } from "./segment";
import type { Paragraph, RawPage, RawParagraph } from "./types";

export interface Batch {
  pages: RawPage[];
  start: number;
  end: number;
  total: number;
  carry: RawParagraph[];
  references: boolean;
}

export interface LayoutResult {
  paragraphs: Paragraph[];
  carry: RawParagraph[];
  references: boolean;
}

export function indexBatch(
  batch: Batch,
  repeated: Set<string>,
  known: Set<string>,
  prefix: string,
): LayoutResult {
  const pages = new Map(batch.pages.map((page) => [page.page, page]));
  let { carry, references } = batch;
  const paragraphs: Paragraph[] = [];
  for (let index = batch.start; index <= batch.end; index++) {
    const page = pages.get(index);
    if (!page) throw new Error("Missing staged page");
    const result = layoutPage(page, repeated, references);
    references = result.references;
    const merged = mergePage(
      carry,
      result.paragraphs,
      index,
      index === batch.total,
    );
    paragraphs.push(
      ...merged.ready.map((draft) =>
        indexParagraph(draft, pages, known, prefix),
      ),
    );
    carry = merged.carry;
  }
  return { paragraphs, carry, references };
}
