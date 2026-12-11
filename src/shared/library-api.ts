import { listen } from "@tauri-apps/api/event";
import { desktopCommand } from "./ipc";

export interface LibraryDocument {
  id: number;
  fileName: string;
  title: string;
  originalTitle: string | null;
  author: string | null;
  pageCount: number;
  byteSize: number;
  importedAt: number;
  lastReadAt: number | null;
  lastPage: number | null;
  translationStatus: string;
}

export interface ReadingPosition {
  page: number;
  pdfX: number | null;
  pdfY: number | null;
}

export type ZoomMode = "custom" | "page-width" | "page-fit";
export type ReadingMode = "continuous" | "single";

export interface Progress extends ReadingPosition {
  scale: number;
  zoomMode: ZoomMode;
  readingMode: ReadingMode;
  rotation: number;
}

export interface Bookmark extends ReadingPosition {
  id: number;
  label: string;
}

export interface ReadingDocument {
  document: LibraryDocument;
  progress: Progress | null;
  bookmarks: Bookmark[];
  preferences: ReaderPreferences;
}

export interface TranslationAnchor {
  page: number;
  id: string;
}

export interface ReaderPreferences {
  mode: "original" | "bilingual";
  navigation: boolean;
  width: number;
  synchronized: boolean;
  fontSize: number;
  anchor: TranslationAnchor | null;
  sentencePanel: boolean;
}

export type ImportCandidate =
  | { kind: "staged"; ticket: number; fileName: string; byteSize: number }
  | { kind: "duplicate"; fileName: string }
  | { kind: "failed"; fileName: string; error: unknown };

export interface PdfSource {
  kind: "document" | "staged";
  id: number;
}

export interface PdfMetadata {
  title: string | null;
  author: string | null;
  pageCount: number;
}

export const libraryApi = {
  list: () => desktopCommand<LibraryDocument[]>("list_documents"),
  pick: () => desktopCommand<number>("pick_documents"),
  listenForDrop: (callback: () => void) => listen("library-drop", callback),
  nextImport: () => desktopCommand<ImportCandidate | null>("next_import"),
  commitImport: (ticket: number, metadata: PdfMetadata) =>
    desktopCommand<boolean>("commit_import", { ticket, metadata }),
  discardImport: (ticket: number) =>
    desktopCommand<void>("discard_import", { ticket }),
  readPart: (source: PdfSource, offset: number, length: number) =>
    desktopCommand<ArrayBuffer>("read_pdf_part", { source, offset, length }),
  rename: (id: number, title: string) =>
    desktopCommand<void>("rename_document", { id, title }),
  delete: (id: number) => desktopCommand<void>("delete_document", { id }),
  open: (id: number) =>
    desktopCommand<ReadingDocument>("open_document", { id }),
  saveProgress: (id: number, progress: Progress) =>
    desktopCommand<void>("save_reading_progress", { id, progress }),
  savePreferences: (id: number, preferences: ReaderPreferences) =>
    desktopCommand<void>("save_reader_preferences", { id, preferences }),
  addBookmark: (id: number, position: ReadingPosition, label: string) =>
    desktopCommand<Bookmark[]>("add_bookmark", { id, position, label }),
  deleteBookmark: (id: number, bookmark: number) =>
    desktopCommand<Bookmark[]>("delete_bookmark", { id, bookmark }),
  thumbnail: (id: number, page: number) =>
    desktopCommand<ArrayBuffer>("get_thumbnail", { id, page }),
  saveThumbnail: (id: number, page: number, png: Uint8Array) =>
    desktopCommand<void>("save_thumbnail", { id, page, png: Array.from(png) }),
};
