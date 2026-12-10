import { BookOpen, Library, Notebook, Settings } from "lucide-react";

export const pages = {
  library: { label: "本地书架", icon: Library },
  reader: { label: "PDF 阅读器", icon: BookOpen },
  vocabulary: { label: "生词本", icon: Notebook },
  settings: { label: "软件设置", icon: Settings },
} as const;

export type Page = keyof typeof pages;
export const pageIds = Object.keys(pages) as Page[];

export function pageFromHash(hash: string): Page {
  if (readerIdFromHash(hash) !== null) return "reader";
  const page = hash.slice(1);
  return hash.startsWith("#") && Object.hasOwn(pages, page)
    ? (page as Page)
    : "library";
}

export function readerIdFromHash(hash: string): number | null {
  const match = /^#reader\/(\d+)$/.exec(hash);
  const id = Number(match?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
