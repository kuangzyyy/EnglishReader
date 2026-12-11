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
  if (documentRoute(hash)) return "reader";
  const page = hash.slice(1);
  return hash.startsWith("#") && Object.hasOwn(pages, page)
    ? (page as Page)
    : "library";
}

export function documentRoute(hash: string) {
  const match = /^#(reader|preview|translation)\/(\d+)$/.exec(hash);
  const id = Number(match?.[2]);
  return match && Number.isSafeInteger(id) && id > 0
    ? { id, mode: match[1] }
    : null;
}
