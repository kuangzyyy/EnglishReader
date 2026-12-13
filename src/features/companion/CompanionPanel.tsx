import { History, Plus, Send, Square, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { AnswerMarkdown, CopyText } from "./AnswerMarkdown";
import { companionMessage } from "./api";
import type { Answer, Citation, ReferenceMode, Turn } from "./api";
import type { LiveAnswer, useCompanion } from "./useCompanion";

function Reference({
  item,
  locate,
  remove,
}: {
  item: Citation;
  locate: (item: Citation) => void;
  remove?: (() => void) | undefined;
}) {
  const label =
    item.pageFrom === item.pageTo
      ? "第 " + item.pageFrom + " 页"
      : "第 " + item.pageFrom + "–" + item.pageTo + " 页";
  const contents = (
    <>
      <blockquote lang="en" data-quote-text>
        {item.text}
      </blockquote>
      {(item.context || item.translation) && (
        <details>
          <summary>补充上下文</summary>
          {item.context && <p lang="en">{item.context}</p>}
          {item.translation && <p>本地译文 · {item.translation}</p>}
        </details>
      )}
    </>
  );
  return (
    <div className="chat-reference">
      <div className="chat-reference-heading">
        <button
          type="button"
          className="chat-source"
          onClick={() => locate(item)}
        >
          {item.documentTitle} · {label}
        </button>
        {remove && (
          <button
            type="button"
            className="icon-button"
            aria-label="删除此引用"
            onClick={remove}
          >
            <X size={15} />
          </button>
        )}
      </div>
      {item.text.length > 180 ? (
        <details>
          <summary>展开引用</summary>
          {contents}
        </details>
      ) : (
        contents
      )}
    </div>
  );
}

function Reply({
  answer,
  live,
}: {
  answer: Answer;
  live: LiveAnswer | undefined;
}) {
  const text =
    answer.id === live?.answer && answer.state === "running"
      ? live.text
      : answer.content;
  return (
    <div
      className="chat-answer"
      data-answer-id={answer.id}
      data-state={answer.state}
    >
      <div className="chat-answer-heading">
        <strong>{answer.model}</strong>
        <small>
          {answer.state === "running"
            ? "正在生成"
            : answer.state === "stopped"
              ? "已停止"
              : answer.state === "failed"
                ? "回答未完成"
                : "已完成"}
        </small>
      </div>
      {text && <AnswerMarkdown text={text} />}
      {answer.error && (
        <p className="text-error">{companionMessage(answer.error)}</p>
      )}
      {answer.state !== "running" && (
        <div className="chat-answer-meta">
          {text && <CopyText text={text} label="复制回答" />}
          <small>
            {answer.inputTokens === null || answer.outputTokens === null
              ? "用量未知"
              : "输入 " +
                answer.inputTokens +
                " · 输出 " +
                answer.outputTokens +
                " Token"}
            {answer.cost !== null && " · 费用 " + answer.cost.toPrecision(3)}
            {answer.elapsedMs !== null &&
              " · " + (answer.elapsedMs / 1000).toFixed(2) + " 秒"}
          </small>
        </div>
      )}
    </div>
  );
}

function ConversationTurn({
  turn,
  live,
  locate,
  retry,
  busy,
}: {
  turn: Turn;
  live: LiveAnswer | undefined;
  locate: (item: Citation) => void;
  retry?: (() => void) | undefined;
  busy: boolean;
}) {
  const latest = turn.answers.at(-1);
  const preferred =
    latest?.state === "complete"
      ? undefined
      : turn.answers.filter((answer) => answer.state === "complete").at(-1);
  const older = turn.answers.filter(
    (answer) => answer !== latest && answer !== preferred,
  );
  return (
    <article className="chat-turn" data-turn-id={turn.id}>
      <div className="chat-question">
        <div>
          <strong>你</strong>
          <CopyText text={turn.question} label="复制问题" />
        </div>
        <p>{turn.question}</p>
        {turn.citations.length > 0 && (
          <details>
            <summary>历史引用（{turn.citations.length}）</summary>
            {turn.citations.map((item, index) => (
              <Reference item={item} key={index} locate={locate} />
            ))}
          </details>
        )}
      </div>
      {preferred && <Reply answer={preferred} live={undefined} />}
      {latest && <Reply answer={latest} live={live} />}
      {older.length > 0 && (
        <details className="chat-alternatives">
          <summary>其他回答（{older.length}）</summary>
          {older.map((answer) => (
            <Reply key={answer.id} answer={answer} live={undefined} />
          ))}
        </details>
      )}
      {retry && latest && latest.state !== "running" && (
        <button
          type="button"
          className="button chat-retry"
          disabled={busy}
          onClick={retry}
        >
          {latest.state === "failed" ? "重试回答" : "重新生成"}
        </button>
      )}
    </article>
  );
}

export function CompanionPanel({
  chat,
  close,
  locate,
  focus,
  tabs,
}: {
  chat: ReturnType<typeof useCompanion>;
  close: () => void;
  locate: (item: Citation) => void;
  focus: number;
  tabs?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [historyOpen, showHistory] = useState(false);
  const [renaming, setRenaming] = useState<number>();
  const [title, setTitle] = useState("");
  const [deleting, setDeleting] = useState<number>();

  useLayoutEffect(() => {
    field.current?.focus();
  }, [focus, chat.selected]);
  useLayoutEffect(() => {
    pinned.current = true;
  }, [chat.selected]);
  useLayoutEffect(() => {
    if (pinned.current && timeline.current)
      timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [chat.turns, chat.live, chat.selected]);

  const canSend =
    Boolean(chat.draft.trim()) &&
    !chat.busy &&
    (chat.mode !== "full" || Boolean(chat.full?.estimate?.fits)) &&
    (chat.mode !== "selected" ||
      !chat.supplement ||
      !chat.citations.some((item) => item.pending));
  function submit() {
    if (!canSend) return;
    pinned.current = true;
    const citations = chat.citations.map(({ key, pending, ...item }) => {
      void key;
      void pending;
      return item;
    });
    void chat.send({
      type: "send",
      question: chat.draft,
      supplement: chat.supplement,
      mode: chat.mode,
      citations,
    });
  }
  function keys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      submit();
    }
  }
  const draftLive =
    chat.live &&
    !chat.turns.some((turn) =>
      turn.answers.some((entry) => entry.id === chat.live?.answer),
    );
  return (
    <aside className="reading-pane chat-panel" aria-label="AI 伴读">
      {tabs}
      <header className="reading-pane-heading chat-heading">
        <div>
          <h2>AI 伴读</h2>
          <small className="text-muted">{chat.model || "尚未设置模型"}</small>
        </div>
        <div className="chat-tools">
          <button
            type="button"
            className="icon-button"
            aria-label="新建对话"
            title="新建对话"
            onClick={() => void chat.newThread()}
          >
            <Plus size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="历史对话"
            title="历史对话"
            aria-expanded={historyOpen}
            onClick={() => showHistory((value) => !value)}
          >
            <History size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭 AI 伴读"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
      </header>
      {historyOpen && (
        <div className="chat-history" aria-label="历史对话列表">
          {!chat.threads.length && <p className="text-muted">暂无历史对话。</p>}
          {chat.threads.map((thread) => (
            <div key={thread.id} className="chat-history-row">
              {renaming === thread.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void chat.rename(thread.id, title).then((ok) => {
                      if (ok) setRenaming(undefined);
                    });
                  }}
                >
                  <input
                    className="field"
                    aria-label="对话名称"
                    value={title}
                    maxLength={100}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                  <button className="button" type="submit">
                    保存
                  </button>
                  <button
                    className="button"
                    type="button"
                    onClick={() => setRenaming(undefined)}
                  >
                    取消
                  </button>
                </form>
              ) : (
                <>
                  <button
                    className="chat-thread"
                    type="button"
                    aria-current={thread.id === chat.selected}
                    onClick={() => {
                      chat.select(thread.id);
                      showHistory(false);
                    }}
                  >
                    {thread.title}
                  </button>
                  <button
                    className="button"
                    type="button"
                    aria-label={"重命名 " + thread.title}
                    onClick={() => {
                      setRenaming(thread.id);
                      setTitle(thread.title);
                    }}
                  >
                    重命名
                  </button>
                  <button
                    className="button"
                    type="button"
                    aria-label={"删除 " + thread.title}
                    onClick={() => setDeleting(thread.id)}
                  >
                    删除
                  </button>
                </>
              )}
              {deleting === thread.id && (
                <div className="chat-delete">
                  <p>删除此对话及全部本地消息？</p>
                  <button
                    className="button"
                    type="button"
                    onClick={() =>
                      void chat.delete(thread.id).then((ok) => {
                        if (ok) setDeleting(undefined);
                      })
                    }
                  >
                    确认删除
                  </button>
                  <button
                    className="button"
                    type="button"
                    onClick={() => setDeleting(undefined)}
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div
        className="chat-timeline"
        ref={timeline}
        aria-label="对话消息"
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 72;
        }}
      >
        {chat.more && (
          <button
            className="button"
            type="button"
            disabled={chat.loading}
            onClick={chat.loadOlder}
          >
            加载更早的消息
          </button>
        )}
        {!chat.turns.length && !chat.busy && (
          <p className="text-muted">输入问题，或从 PDF 添加引用。</p>
        )}
        {chat.turns.map((turn, index) => (
          <ConversationTurn
            key={turn.id}
            turn={turn}
            live={chat.live}
            locate={locate}
            busy={chat.busy}
            retry={
              index === chat.turns.length - 1
                ? () => {
                    pinned.current = true;
                    void chat.send({ type: "regenerate", turn: turn.id });
                  }
                : undefined
            }
          />
        ))}
        {draftLive && chat.live && (
          <div className="chat-answer" data-state="running">
            <AnswerMarkdown text={chat.live.text} />
          </div>
        )}
        {chat.busy && !chat.live?.text && (
          <p className="text-muted" role="status">
            正在等待回答…
          </p>
        )}
      </div>
      <form
        className="chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {chat.error && (
          <p className="text-error" role="alert">
            {chat.error}
          </p>
        )}
        <label className="grid gap-1" data-tour="reference-mode">
          引用模式
          <select
            className="field"
            value={chat.mode}
            onChange={(event) =>
              chat.setMode(event.target.value as ReferenceMode)
            }
            disabled={chat.busy}
          >
            <option value="none">不引用文档</option>
            <option value="selected">引用选中内容</option>
            <option value="full">引用全文</option>
          </select>
        </label>
        {chat.mode === "full" && (
          <p role="status" className="text-sm text-muted">
            {chat.full?.error ??
              (chat.full?.estimate
                ? `预计输入至少 ${chat.full.estimate.tokens.toLocaleString("zh-CN")} Token，当前可用 ${chat.full.estimate.capacity.toLocaleString("zh-CN")}。 ${chat.full.estimate.fits ? "每次发送会重新附上全文。" : "全文超出容量，请调整模型设置或改用选中引用。"}`
                : "正在估算全文用量…")}
          </p>
        )}
        {chat.mode === "selected" && chat.citations.length === 0 && (
          <p className="text-sm text-muted">
            在 PDF 中选中文字后点击「向 AI 提问」。
          </p>
        )}
        {chat.mode === "selected" && chat.citations.length > 0 && (
          <section className="chat-draft-citations" aria-label="当前引用">
            <div className="chat-reference-heading">
              <strong>当前引用</strong>
              <button className="button" type="button" onClick={chat.clear}>
                清除引用
              </button>
            </div>
            {chat.citations.map((item) => (
              <Reference
                item={item}
                key={item.key}
                locate={locate}
                remove={() => chat.remove(item.key)}
              />
            ))}
            <label className="chat-supplement">
              <input
                type="checkbox"
                checked={chat.supplement}
                onChange={(event) => chat.setSupplement(event.target.checked)}
              />
              自动补充上下文
            </label>
          </section>
        )}
        <textarea
          className="field"
          ref={field}
          aria-label="输入问题"
          value={chat.draft}
          maxLength={64000}
          onChange={(event) => chat.setDraft(event.target.value)}
          onKeyDown={keys}
          placeholder="输入你的问题"
          rows={2}
        />
        <div className="chat-composer-actions">
          <small className="text-muted">
            发送会提交问题、引用及必要的对话历史。
          </small>
          {chat.busy ? (
            <button className="button" type="button" onClick={chat.stop}>
              <Square size={15} />
              停止生成
            </button>
          ) : (
            <button
              className="button primary"
              type="submit"
              disabled={!canSend}
            >
              <Send size={15} />
              发送
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
