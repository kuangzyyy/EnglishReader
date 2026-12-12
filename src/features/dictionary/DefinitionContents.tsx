import { Square, Volume2 } from "lucide-react";
import type { Entry, Lookup, Voice } from "./service";
import type { useSpeech } from "./speech";

const positions: Record<string, string> = {
  noun: "名词",
  verb: "动词",
  adj: "形容词",
  adv: "副词",
  name: "专有名词",
  pron: "代词",
  contraction: "缩合词",
  det: "限定词",
  prep: "介词",
  conj: "连词",
  phrase: "词组",
  abbreviation: "缩写",
  interj: "感叹词",
  intj: "感叹词",
  num: "数词",
  article: "冠词",
  prefix: "前缀",
  suffix: "后缀",
  particle: "小品词",
};
export const positionLabel = (pos: string) => positions[pos] ?? "词性未注明";
const matchLabels = {
  exact: "精确词条",
  attested: "词典原形",
  irregular: "不规则原形",
  rule: "可能的原形",
};
const voices = { gb: "英式", us: "美式" } as const;
const sources = {
  wikt: "中文维基词典",
  enwikt: "英文维基词典",
  wordnet: "Princeton WordNet",
  cow: "Chinese Open Wordnet",
  cedict: "CC-CEDICT 对译",
};

function PronunciationControls({
  entry,
  speech,
}: {
  entry: Entry;
  speech: ReturnType<typeof useSpeech>;
}) {
  const general = entry.pronunciations.filter(
    (item) => item.accent === "general",
  );
  return (
    <>
      <div className="definition-voices">
        {(Object.keys(voices) as Voice[]).map((voice) => {
          const ipa = entry.pronunciations.filter(
            (item) => item.accent === voice,
          );
          return (
            <div key={voice}>
              <button
                type="button"
                className="button definition-voice"
                aria-label={voices[voice] + "发音 " + entry.headword}
                onClick={() => void speech.play(entry.headword, voice)}
              >
                <Volume2 size={14} aria-hidden="true" /> {voices[voice]}
              </button>
              <span>
                {ipa.length
                  ? ipa
                      .map(
                        (item) =>
                          item.ipa +
                          (item.source === "cmudict"
                            ? "（CMUdict 转写）"
                            : item.source === "espeak"
                              ? "（算法生成）"
                              : ""),
                      )
                      .join(" · ")
                  : "暂无音标"}
              </span>
            </div>
          );
        })}
      </div>
      {general.length > 0 && (
        <p className="definition-source">
          未标注口音的音标 {general.map((item) => item.ipa).join(" · ")}
        </p>
      )}
    </>
  );
}

function DictionaryEntry({
  entry,
  speech,
  primary,
}: {
  entry: Entry;
  speech: ReturnType<typeof useSpeech>;
  primary: boolean;
}) {
  const byPosition = new Map<string, Entry["senses"]>();
  for (const sense of entry.senses) {
    const group = byPosition.get(sense.pos);
    if (group) group.push(sense);
    else byPosition.set(sense.pos, [sense]);
  }
  const forms = [...new Set(entry.forms.map((form) => form.spelling))];
  return (
    <section className="definition-entry" aria-label={entry.headword}>
      <header>
        <h3>{entry.headword}</h3>
        <span className="definition-match">{matchLabels[entry.matched]}</span>
      </header>
      {!primary && <PronunciationControls entry={entry} speech={speech} />}
      {[...byPosition].map(([pos, senses]) => (
        <div key={pos} className="definition-senses">
          <h4>{positionLabel(pos)}</h4>
          <ol>
            {senses.map((sense) => (
              <li
                key={sense.language + ":" + sense.gloss}
                lang={sense.language === "en" ? "en" : undefined}
              >
                {sense.language === "en" && <small>英文释义 </small>}
                {sense.gloss}
                {sense.english && (
                  <span className="definition-english" lang="en">
                    {sense.english}
                  </span>
                )}
                <small className="definition-source">
                  {" "}
                  {sources[sense.source]}
                </small>
              </li>
            ))}
          </ol>
        </div>
      ))}
      {forms.length > 0 && (
        <p className="definition-forms">
          <strong>词形</strong> {forms.join(" · ")}
        </p>
      )}
      {entry.collocations.length > 0 && (
        <p className="definition-forms">
          <strong>收录的词组与搭配</strong> {entry.collocations.join(" · ")}
        </p>
      )}
    </section>
  );
}

export function DefinitionContents({
  result,
  error,
  pending,
  speech,
  onSuggestion,
}: {
  result?: Lookup;
  error: string;
  pending: boolean;
  speech: ReturnType<typeof useSpeech>;
  onSuggestion: (suggestion: string) => void;
}) {
  if (pending) return <p role="status">正在查词…</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!result) return null;
  if (!result.entries.length)
    return (
      <>
        <p role="status">本地词典未收录这个词。</p>
        {result.suggestions.length > 0 && (
          <div className="definition-suggestions">
            <p>相同前缀的词条</p>
            {result.suggestions.map((word) => (
              <button
                className="button"
                key={word}
                type="button"
                onClick={() => onSuggestion(word)}
              >
                {word}
              </button>
            ))}
          </div>
        )}
      </>
    );
  const baseForms = result.entries.filter((entry) => entry.matched !== "exact");
  const primary =
    baseForms.find((entry) =>
      entry.senses.some(
        (sense) => sense.source === "cow" || sense.source === "wordnet",
      ),
    ) ??
    baseForms[0] ??
    result.entries[0]!;
  return (
    <>
      <p className="definition-source">
        发音词 <strong>{primary.headword}</strong> · eSpeak NG 离线合成
      </p>
      <PronunciationControls entry={primary} speech={speech} />
      {speech.state && (
        <button
          type="button"
          className="button definition-voice"
          onClick={speech.stop}
          data-voice={speech.state.voice}
          data-audio-ms={speech.state.elapsed}
        >
          <Square size={12} aria-hidden="true" /> 停止播放
        </button>
      )}
      {speech.error && <p role="alert">{speech.error}</p>}
      {result.entries.map((entry) => (
        <DictionaryEntry
          key={entry.headword}
          entry={entry}
          primary={entry === primary}
          speech={speech}
        />
      ))}
      <footer className="definition-source">
        第三方资源授权随安装包提供。
      </footer>
    </>
  );
}
