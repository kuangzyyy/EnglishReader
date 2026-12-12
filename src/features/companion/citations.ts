import type {
  Description,
  SentenceTranslation,
} from "../reader/reading-translation";
import type { Citation } from "./api";

export function fromDescription(item: Description, title: string): Citation {
  const box = item.regions.find((region) => region.page === item.pageFrom)?.box;
  return {
    text: item.original.trim() || item.text,
    pageFrom: item.pageFrom,
    pageTo: item.pageTo,
    pdfX: box?.[0] ?? null,
    pdfY: box?.[3] ?? null,
    documentTitle: title,
    context: null,
    translation: null,
  };
}

export function sentenceContext(
  sentence: Description,
  detail: SentenceTranslation | undefined,
  selected: string,
) {
  const original = sentence.original.trim() || sentence.text;
  return {
    context: original === selected ? null : original,
    translation: detail?.translation ?? null,
  };
}
