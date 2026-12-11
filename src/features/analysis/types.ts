export const ANALYZER_VERSION = 2;

export type Box = [number, number, number, number];
export type TextMatrix = [number, number, number, number, number, number];

// All integer offsets refer to UTF-16 positions in the PDF.js strings.
export interface Glyph extends Array<number> {
  0: number;
  1: number;
  2: number;
  3: number;
  4: number;
  5: number;
  length: 6;
}

export interface RawItem {
  text: string;
  matrix: TextMatrix;
  width: number;
  height: number;
  font: string;
  direction: string;
  eol: boolean;
  box: Box;
  glyphs: Glyph[];
}

export interface RawPage {
  page: number;
  bounds: Box;
  fonts: Record<
    string,
    {
      family: string;
      ascent: number | null;
      descent: number | null;
      vertical: boolean;
    }
  >;
  items: RawItem[];
  notes: string[];
}

export type ContentKind =
  | "body"
  | "title"
  | "heading"
  | "abstract"
  | "header"
  | "footer"
  | "page-number"
  | "caption"
  | "footnote"
  | "table"
  | "formula"
  | "reference"
  | "unknown";

export interface Line {
  page: number;
  items: number[];
  box: Box;
  size: number;
  column: number;
  kind: ContentKind;
  uncertain: boolean;
  preview: string;
}

export interface RawParagraph {
  lines: Line[];
  kind: ContentKind;
  notes: string[];
}

// Output start/end, source page, raw item index, raw start/end.
export type Mapping = [number, number, number, number, number, number];

export interface TextRange {
  id: string;
  from: number;
  to: number;
  pageFrom: number;
  pageTo: number;
}

export interface Sentence extends TextRange {
  index: number;
}

export interface Word extends TextRange {
  sentenceId: string;
}

export interface Paragraph {
  id: string;
  kind: ContentKind;
  pageFrom: number;
  pageTo: number;
  text: string;
  source: Mapping[];
  lines: Line[];
  notes: string[];
  sentences: Sentence[];
  words: Word[];
}

export interface Region {
  page: number;
  box: Box;
}

export interface AnalysisStats {
  id: number;
  pages: number;
  extracted: number;
  indexed: number;
  status: "queued" | "extracting" | "indexing" | "ready" | "scan" | "failed";
  error: string | null;
  characters: number;
  paragraphs: number;
  sentences: number;
  words: number;
  elapsedMs: number;
}

export interface AnalysisJob extends AnalysisStats {
  hash: string;
  bytes: number;
  carry: string | null;
  references: boolean;
}

export interface PageIndex {
  page: number;
  status: AnalysisStats["status"];
  raw: RawPage[];
  paragraphs: Paragraph[];
}
