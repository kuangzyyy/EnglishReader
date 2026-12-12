import { Download, Plus, Square, Trash2, Volume2 } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { toAppError } from "../../shared/ipc";
import { positionLabel } from "../dictionary/DefinitionContents";
import { dictionaryApi } from "../dictionary/service";
import type { Lookup } from "../dictionary/service";
import { useSpeech } from "../dictionary/speech";
import { useVocabularyRevision, vocabulary } from "./api";
import type { Filter, Order, Word } from "./api";
import { ExportForm } from "./ExportForm";
import { FavoriteControl } from "./FavoriteControl";

const PAGE_SIZE = 24;
const sources: Record<string, string> = {
  wikt: "中文维基词典",
  enwikt: "英文维基词典",
  wordnet: "Princeton WordNet",
  cow: "Chinese Open Wordnet",
  cedict: "CC-CEDICT",
};
const orders: { value: Order; label: string }[] = [
  { value: "newest", label: "最新收藏" },
  { value: "oldest", label: "最早收藏" },
  { value: "word_asc", label: "字母升序" },
  { value: "word_desc", label: "字母降序" },
];

function AddWord({ report }: { report: (text: string) => void }) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Lookup>();
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="vocabulary-form panel"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setResult(undefined);
        report("");
        void (async () => {
          try {
            const match = await dictionaryApi.lookup(input);
            const [choice] = match.favoriteChoices;
            if (choice && match.favoriteChoices.length === 1) {
              await vocabulary.set(choice, true);
              setInput("");
              report(`已收藏 ${choice.display}。`);
            } else {
              setResult(match);
            }
          } catch (error) {
            report(toAppError(error).message);
          } finally {
            setBusy(false);
          }
        })();
      }}
    >
      <input
        aria-label="添加英文单词"
        className="field"
        maxLength={80}
        placeholder="输入英文单词或词组"
        spellCheck={false}
        value={input}
        disabled={busy}
        onChange={(event) => {
          setInput(event.currentTarget.value);
          setResult(undefined);
        }}
      />
      <button
        className="button button-primary"
        disabled={busy || !input.trim()}
      >
        添加
      </button>
      {result && (
        <div className="flex items-center gap-2">
          <p>选择要收藏的原形</p>
          <FavoriteControl choices={result.favoriteChoices} />
        </div>
      )}
    </form>
  );
}

function WordRow({
  word,
  selected,
  select,
  remove,
  speech,
}: {
  word: Word;
  selected: boolean;
  select: () => void;
  remove: () => void;
  speech: ReturnType<typeof useSpeech>;
}) {
  const playing = speech.state?.word === word.display ? speech.state : null;
  return (
    <li
      className="vocabulary-row"
      aria-label={word.display}
      data-word-id={word.id}
    >
      <input
        type="checkbox"
        aria-label={`选择 ${word.display}`}
        checked={selected}
        onChange={select}
      />
      <div className="vocabulary-word">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 lang="en">{word.display}</h2>
          <span className="text-sm text-muted">
            {word.positions.length
              ? [...new Set(word.positions.map(positionLabel))].join(" · ")
              : "暂无词性"}
          </span>
        </div>
        <div className="vocabulary-voices">
          {(["gb", "us"] as const).map((voice) => {
            const label = voice === "gb" ? "英式" : "美式";
            return (
              <span key={voice}>
                <button
                  type="button"
                  className="button"
                  aria-label={`${label}发音 ${word.display}`}
                  onClick={() => void speech.play(word.display, voice)}
                >
                  <Volume2 size={14} aria-hidden /> {label}
                </button>
                {word[voice].join(" · ") || "暂无音标"}
              </span>
            );
          })}
          {playing && (
            <button
              type="button"
              className="button"
              data-voice={playing.voice}
              data-audio-ms={playing.elapsed}
              onClick={speech.stop}
            >
              <Square size={12} aria-hidden /> 停止播放
            </button>
          )}
        </div>
        {word.meanings.length ? (
          <ol className="vocabulary-meanings">
            {word.meanings.map((meaning, index) => (
              <li key={index}>
                <span className="text-muted">
                  {positionLabel(meaning.pos)}{" "}
                </span>
                {meaning.gloss}{" "}
                <small className="text-muted">{sources[meaning.source]}</small>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted">暂无中文词典释义</p>
        )}
        {word.forms.length > 0 && (
          <details className="text-sm text-muted">
            <summary>词形</summary>
            <span lang="en">{word.forms.join(" · ")}</span>
          </details>
        )}
      </div>
      <button
        type="button"
        className="icon-button"
        onClick={remove}
        title={`取消收藏 ${word.display}`}
        aria-label={`取消收藏 ${word.display}`}
      >
        <Trash2 size={17} aria-hidden />
      </button>
    </li>
  );
}

export function VocabularyPage() {
  const revision = useVocabularyRevision();
  const speech = useSpeech();
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [order, setOrder] = useState<Order>("newest");
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState<{
    result: Awaited<ReturnType<typeof vocabulary.list>>;
    filter: Filter;
    page: number;
    revision: number;
  }>();
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [form, setForm] = useState<"add" | "export" | "delete">();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const filter = useMemo(
    () => ({ search: deferredSearch, order }),
    [deferredSearch, order],
  );

  useEffect(() => {
    let current = true;
    void vocabulary.list(filter, page).then(
      (result) => {
        if (current) setLoaded({ result, filter, page, revision });
      },
      (failure: unknown) => {
        if (current) setError(toAppError(failure).message);
      },
    );
    return () => {
      current = false;
    };
  }, [filter, page, revision]);

  function perform(action: () => Promise<void>) {
    setWorking(true);
    setError("");
    void action()
      .catch((failure: unknown) => setError(toAppError(failure).message))
      .finally(() => setWorking(false));
  }
  function remove(ids: number[]) {
    perform(async () => {
      await vocabulary.remove(ids);
      setSelection((previous) => {
        const next = new Set(previous);
        for (const id of ids) next.delete(id);
        return next;
      });
      if (form === "delete") setForm(undefined);
      setNotice(`已移除 ${ids.length} 个生词。`);
    });
  }
  function exportFilter(scope: "all" | "search" | "selection"): Filter {
    if (scope === "all") return { search: "", order };
    if (scope === "selection")
      return { search: "", order, ids: [...selection] };
    return { search, order };
  }

  const data = loaded?.result;
  const total = data?.total ?? 0;
  const matched = data?.matched ?? 0;
  const pages = Math.max(1, Math.ceil(matched / PAGE_SIZE));
  const visiblePage = Math.min(page, pages - 1);
  const current =
    loaded?.filter === filter &&
    loaded.page === page &&
    loaded.revision === revision &&
    deferredSearch === search;
  return (
    <section className="vocabulary" aria-label="本地生词">
      <div className="vocabulary-toolbar">
        <p role="status" data-testid="vocabulary-count">
          共 {total.toLocaleString("zh-CN")} 个生词
        </p>
        <input
          className="field"
          type="search"
          aria-label="搜索生词"
          placeholder="搜索单词或中文释义"
          maxLength={180}
          disabled={working}
          value={search}
          onChange={(event) => {
            setSearch(event.currentTarget.value);
            setPage(0);
            setSelection(new Set());
          }}
        />
        <select
          className="field"
          aria-label="生词排序"
          value={order}
          onChange={(event) => {
            setOrder(event.currentTarget.value as Order);
            setPage(0);
          }}
        >
          {orders.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="button"
          aria-expanded={form === "add"}
          onClick={() => setForm(form === "add" ? undefined : "add")}
        >
          <Plus size={16} aria-hidden /> 手动添加
        </button>
        <button
          type="button"
          className="button"
          disabled={!total}
          aria-expanded={form === "export"}
          onClick={() => setForm(form === "export" ? undefined : "export")}
        >
          <Download size={16} aria-hidden /> 导出
        </button>
      </div>
      {form === "add" && <AddWord report={setNotice} />}
      {form === "export" && (
        <ExportForm
          filter={exportFilter}
          selected={selection.size}
          matched={current ? matched : 0}
          total={total}
          report={setNotice}
        />
      )}
      <div className="vocabulary-selection">
        <button
          type="button"
          className="button"
          disabled={!matched || working || !current}
          onClick={() =>
            perform(async () => {
              setSelection(new Set(await vocabulary.ids(filter)));
            })
          }
        >
          全选{search.trim() ? "搜索结果" : ""}
        </button>
        {selection.size > 0 && (
          <>
            <span>已选 {selection.size} 个</span>
            <button
              type="button"
              className="button"
              onClick={() => setSelection(new Set())}
            >
              清除选择
            </button>
          </>
        )}
        <button
          type="button"
          className="button"
          disabled={!selection.size || working}
          aria-expanded={form === "delete"}
          onClick={() => setForm("delete")}
        >
          批量删除
        </button>
        {search.trim() && (
          <span role="status" data-testid="vocabulary-matches">
            {current ? `匹配 ${matched} 个` : "正在筛选…"}
          </span>
        )}
      </div>
      {form === "delete" && selection.size > 0 && (
        <div
          role="group"
          aria-label="确认批量删除"
          className="vocabulary-form panel"
        >
          <p>移除已选的 {selection.size} 个生词？</p>
          <button
            type="button"
            className="button button-danger"
            disabled={working}
            onClick={() => remove([...selection])}
          >
            确认删除
          </button>
          <button
            type="button"
            className="button"
            disabled={working}
            onClick={() => setForm(undefined)}
          >
            取消
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {(error || speech.error) && <p role="alert">{error || speech.error}</p>}
      {!data && !error && <p role="status">正在读取生词…</p>}
      {data && !matched && (
        <p className="vocabulary-empty">
          {total
            ? "没有匹配的生词。"
            : "暂无生词。可以手动添加，也可以在查词时点击星形收藏。"}
        </p>
      )}
      {matched > 0 && (
        <ul
          className="vocabulary-list"
          aria-label="生词列表"
          aria-busy={!current}
        >
          {data?.words.map((word) => (
            <WordRow
              key={word.id}
              word={word}
              speech={speech}
              selected={selection.has(word.id)}
              remove={() => remove([word.id])}
              select={() =>
                setSelection((previous) => {
                  const next = new Set(previous);
                  if (next.has(word.id)) next.delete(word.id);
                  else next.add(word.id);
                  return next;
                })
              }
            />
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="vocabulary-pagination" aria-label="生词分页">
          <button
            type="button"
            className="button"
            disabled={!current || !visiblePage}
            onClick={() => setPage(visiblePage - 1)}
          >
            上一页
          </button>
          <span>
            第 {visiblePage + 1} / {pages} 页
          </span>
          <button
            type="button"
            className="button"
            disabled={!current || visiblePage + 1 >= pages}
            onClick={() => setPage(visiblePage + 1)}
          >
            下一页
          </button>
        </nav>
      )}
    </section>
  );
}
