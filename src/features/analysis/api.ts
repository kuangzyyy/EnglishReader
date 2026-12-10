import { desktopCommand } from "../../shared/ipc";
import type { Evidence } from "./layout";
import type {
  AnalysisJob,
  AnalysisStats,
  PageIndex,
  Paragraph,
  RawPage,
  RawParagraph,
} from "./types";

function run<T>(action: string, args: Record<string, unknown> = {}) {
  return desktopCommand<T>("parse_analysis", { request: { action, ...args } });
}

export const analysisApi = {
  statuses: () => run<AnalysisStats[]>("statuses"),
  next: () => run<AnalysisJob | null>("next"),
  extract: (
    id: number,
    pages: {
      page: number;
      characters: number;
      raw: RawPage;
      evidence: Evidence;
    }[],
    elapsedMs: number,
  ) => run<void>("extract", { id, pages, elapsedMs }),
  evidence: (id: number) =>
    run<{ repeated: string[]; complete: string[] }>("evidence", { id }),
  raw: (id: number, start: number, end: number) =>
    run<RawPage[]>("raw", { id, start, end }),
  index: (
    id: number,
    start: number,
    end: number,
    paragraphs: Paragraph[],
    carry: RawParagraph[],
    references: boolean,
    elapsedMs: number,
  ) =>
    run<void>("index", {
      id,
      start,
      end,
      paragraphs,
      carry,
      references,
      elapsedMs,
    }),
  fail: (id: number, error: string) => run<void>("fail", { id, error }),
  retry: (id: number) => run<void>("retry", { id }),
  page: (id: number, page: number) => run<PageIndex>("page", { id, page }),
  target: (id: number, target: string) =>
    run<PageIndex>("target", { id, target }),
  export: (id: number, start: number, end: number) =>
    run<PageIndex>("export", { id, start, end }),
};
