import { desktopCommand } from "../../shared/ipc";

export type Voice = "gb" | "us";
interface Sense {
  pos: string;
  gloss: string;
  language: string;
  labels: string;
  source: "wikt" | "enwikt" | "wordnet" | "cow" | "cedict";
  english: string;
}

export interface Entry {
  headword: string;
  matched: "exact" | "attested" | "irregular" | "rule";
  senses: Sense[];
  pronunciations: {
    accent: Voice | "general";
    ipa: string;
    source: "wikt" | "cmudict" | "espeak";
  }[];
  forms: { spelling: string; tags: string }[];
  collocations: string[];
}

export interface Lookup {
  normalized: string;
  favoriteChoices: FavoriteChoice[];
  entries: Entry[];
  suggestions: string[];
  openMs: number | null;
  queryMs: number;
}

export interface FavoriteChoice {
  key: string;
  display: string;
}

export const dictionaryApi = {
  lookup: (text: string) => desktopCommand<Lookup>("lookup_word", { text }),
  pronounce: (word: string, voice: Voice) =>
    desktopCommand<ArrayBuffer>("pronounce_word", { word, voice }),
};
