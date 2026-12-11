import { desktopCommand } from "../../shared/ipc";
import type { Box, ContentKind } from "../analysis/types";
import { describe } from "../analysis/lookup";

export type Description = ReturnType<typeof describe>;

interface BilingualSentence {
  id: string;
  translation: string | null;
  text: string | null;
  pageFrom: number;
  pageTo: number;
  box: Box | null;
}

export interface BilingualParagraph {
  id: string;
  kind: ContentKind;
  box: Box | null;
  sentences: BilingualSentence[];
  preserved: string | null;
}

export interface BilingualPage {
  page: number;
  scanned: boolean;
  paragraphs: BilingualParagraph[];
}

export interface SentenceTranslation {
  translation: string | null;
  chapter: string | null;
  previous: string | null;
  next: string | null;
}

export const readerTranslation = {
  page: (document: number, page: number) =>
    desktopCommand<BilingualPage>("read_local_translation", {
      request: { action: "page", document, page },
    }),
  sentence: (document: number, id: string) =>
    desktopCommand<SentenceTranslation>("read_local_translation", {
      request: { action: "sentence", document, id },
    }),
};

export const kindLabels: Record<ContentKind, string> = {
  title: "标题",
  heading: "章节",
  abstract: "摘要",
  body: "正文",
  header: "页眉",
  footer: "页脚",
  "page-number": "页码",
  caption: "图表说明",
  footnote: "脚注",
  table: "表格文字",
  formula: "公式",
  reference: "参考文献",
  unknown: "段落",
};
