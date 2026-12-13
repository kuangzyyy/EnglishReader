import { desktopCommand } from "../../shared/ipc";

export type Voice = "gb" | "us";

const positions: Readonly<Partial<Record<string, string>>> = {
  noun: "n.",
  verb: "v.",
  adj: "adj.",
  adv: "adv.",
  name: "prop. n.",
  pron: "pron.",
  contraction: "contr.",
  det: "det.",
  prep: "prep.",
  conj: "conj.",
  phrase: "phr.",
  prep_phrase: "prep. phr.",
  proverb: "prov.",
  abbrev: "abbr.",
  abbreviation: "abbr.",
  interj: "interj.",
  intj: "interj.",
  num: "num.",
  article: "art.",
  prefix: "pref.",
  suffix: "suff.",
  infix: "inf.",
  interfix: "interf.",
  particle: "part.",
  character: "char.",
  symbol: "sym.",
};

export const positionLabel = (pos: string) =>
  (Object.hasOwn(positions, pos) && positions[pos]) || "词性未注明";

interface Sense {
  pos: string;
  gloss: string;
  language: string;
  labels: string;
  source: "wikt" | "enwikt" | "wordnet" | "cow" | "cedict";
  english: string;
}

export interface Entry {
  key: string;
  headword: string;
  matched: "exact" | "attested" | "irregular" | "rule";
  senses: Sense[];
  pronunciations: {
    accent: Voice | "general";
    ipa: string;
    source: "wikt" | "cmudict" | "espeak";
  }[];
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
