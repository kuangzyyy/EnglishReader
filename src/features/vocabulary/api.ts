import { useSyncExternalStore } from "react";
import { desktopCommand } from "../../shared/ipc";
import type { FavoriteChoice } from "../dictionary/service";

export type Order = "word_asc" | "word_desc" | "oldest" | "newest";
export type Filter = { search: string; order: Order; ids?: number[] };
export type Format = "csv" | "xlsx" | "print";

export interface Word {
  id: number;
  key: string;
  display: string;
  savedAt: number;
  savedLabel: string;
  meanings: { pos: string; gloss: string; source: string }[];
  positions: string[];
  gb: string[];
  us: string[];
  forms: string[];
}

export interface Sheet {
  rows: string[][];
  count: number;
  parts: number;
  notices: string[];
}

const command = <T>(request: Record<string, unknown>) =>
  desktopCommand<T>("vocabulary_request", { request });
let revision = 0;
const listeners = new Set<() => void>();
const getRevision = () => revision;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  revision++;
  listeners.forEach((listener) => listener());
}

export const useVocabularyRevision = () =>
  useSyncExternalStore(subscribe, getRevision);

export const vocabulary = {
  list: (filter: Filter, page: number) =>
    command<{ total: number; matched: number; words: Word[] }>({
      action: "list",
      filter,
      page,
    }),
  ids: (filter: Filter) => command<number[]>({ action: "ids", filter }),
  status: (keys: string[]) => command<string[]>({ action: "status", keys }),
  async set(choice: FavoriteChoice, saved: boolean) {
    await command({ action: "set", ...choice, saved });
    notify();
  },
  async remove(ids: number[]) {
    await command({ action: "delete", ids });
    notify();
  },
  export: (filter: Filter, format: Format, withDate: boolean) =>
    format === "print"
      ? command<null>({ action: "preview", filter, with_date: withDate })
      : command<boolean>({
          action: "export",
          filter,
          format,
          with_date: withDate,
        }),
  sheet: (part = 0, full = false) =>
    desktopCommand<Sheet>("vocabulary_preview", { part, full }),
  print: (
    action:
      | "preview"
      | "system"
      | "begin_pdf"
      | "part_pdf"
      | "finish_pdf"
      | "abort_pdf",
    part?: number,
  ) => desktopCommand<boolean>("vocabulary_print", { action, part }),
};
