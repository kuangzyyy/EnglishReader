import { X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { toAppError } from "../../shared/ipc";
import { contains, union } from "../analysis/geometry";
import type { Box } from "../analysis/types";
import { usePageHit } from "../analysis/usePageHit";
import { useTextGestures } from "../analysis/text-gesture";
import type { TextGesture } from "../analysis/text-gesture";
import type { Viewer } from "../reader/viewer";
import { DefinitionContents } from "./DefinitionContents";
import { placeDefinition } from "./placement";
import { dictionaryApi } from "./service";
import type { Lookup } from "./service";
import { useSpeech } from "./speech";
import { translationApi } from "../translation/api";
import type { Description } from "../reader/reading-translation";
import { FavoriteControl } from "../vocabulary/FavoriteControl";

type Hit = NonNullable<Awaited<ReturnType<ReturnType<typeof usePageHit>>>>;
type Picked = Hit & {
  point: TextGesture["point"];
  clickedAt: number;
  arbitrationMs: number;
};
type Request = {
  word: string;
  started: number;
  result?: Lookup;
  error: string;
  pending: boolean;
};

function screenBoxes(viewer: Viewer | null, picked: Picked) {
  return picked.word.regions.flatMap((region) => {
    const box = viewer?.clientBox(region.page, region.box);
    return box && box[3] >= 0 && box[1] <= innerHeight ? [box] : [];
  });
}

export function DictionaryLayer({
  id,
  page,
  viewer,
  scroll,
  clickEnabled,
  contextEnabled,
  manual,
  onManualClose,
  onWordSentence,
  onEmpty,
  onQuote,
}: {
  id: number;
  page: number;
  viewer: RefObject<Viewer | null>;
  scroll: RefObject<HTMLDivElement | null>;
  clickEnabled: boolean;
  contextEnabled: boolean;
  manual: boolean;
  onManualClose: () => void;
  onWordSentence?: (sentence: Description) => void;
  onEmpty?: () => void;
  onQuote?: (word: Description, sentence: Description | null) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const serial = useRef(0);
  const [picked, setPicked] = useState<Picked>();
  const [request, setRequest] = useState<Request>();
  const [context, setContext] = useState<{ id: string; meaning: string }>();
  const [input, setInput] = useState("");
  const speech = useSpeech();
  const stop = speech.stop;
  const findHit = usePageHit(id, page, viewer, clickEnabled);

  const dismiss = useCallback(() => {
    serial.current++;
    setPicked(undefined);
    setRequest(undefined);
    stop();
    onManualClose();
  }, [stop, onManualClose]);

  const lookup = useCallback(
    (word: string, started = performance.now()) => {
      const ticket = ++serial.current;
      stop();
      setRequest({ word, started, error: "", pending: true });
      void dictionaryApi.lookup(word).then(
        (result) => {
          if (ticket === serial.current)
            setRequest({ word, started, result, error: "", pending: false });
        },
        (error: unknown) => {
          if (ticket === serial.current)
            setRequest({
              word,
              started,
              error: toAppError(error).message,
              pending: false,
            });
        },
      );
    },
    [stop],
  );

  const inspect = useCallback(
    (gesture: TextGesture) => {
      void findHit(gesture.point)
        .then((hit) => {
          if (!gesture.current()) return;
          if (!hit) {
            onEmpty?.();
            return;
          }
          if (gesture.mode === "sentence") {
            if (hit.sentence)
              scroll.current?.dispatchEvent(
                new CustomEvent("reader-sentence-hit", {
                  bubbles: true,
                  detail: { occurrenceId: hit.word.id, sentence: hit.sentence },
                }),
              );
            return;
          }
          if (!/\p{L}/u.test(hit.word.text)) return;
          if (hit.sentence) onWordSentence?.(hit.sentence);
          setPicked({
            ...hit,
            point: gesture.point,
            clickedAt: gesture.clickedAt,
            arbitrationMs: gesture.arbitrationMs,
          });
          lookup(hit.word.text, gesture.clickedAt);
        })
        .catch((error: unknown) => {
          if (gesture.current()) console.warn("Local word hit failed", error);
        });
    },
    [findHit, lookup, onEmpty, onWordSentence, scroll],
  );
  useTextGestures(scroll, clickEnabled, inspect, dismiss);
  const occurrence = picked?.word.id;
  useEffect(() => {
    if (!contextEnabled || !occurrence) return;
    let current = true;
    void translationApi.cached(id, occurrence, "word").then(
      (meaning) => {
        if (current && meaning) setContext({ id: occurrence, meaning });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [id, occurrence, contextEnabled]);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  useEffect(() => {
    if (manual) field.current?.focus();
  }, [manual]);

  const visible = manual || Boolean(picked);
  useEffect(() => {
    if (!visible) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (
        target instanceof Element &&
        !panel.current?.contains(target) &&
        !target.closest("#reader-dictionary") &&
        !scroll.current?.contains(target)
      )
        dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [visible, dismiss, scroll]);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || !visible) return;
    const card = node;
    function position() {
      const target = document
        .getElementById("reader-dictionary")
        ?.getBoundingClientRect();
      if (!picked && !target) return;
      const boxes = picked ? screenBoxes(viewer.current, picked) : [];
      const point = picked?.point;
      const anchor: Box =
        boxes.length &&
        boxes.some((box) => point && contains(box, point.x, point.y))
          ? boxes.reduce(union)
          : point
            ? [point.x, point.y - 10, point.x + 4, point.y + 10]
            : [target!.left, target!.top, target!.right, target!.bottom];
      const result = placeDefinition(
        anchor,
        innerWidth,
        innerHeight,
        card.offsetWidth,
        Math.min(460, card.scrollHeight),
      );
      card.style.left = result.left + "px";
      card.style.top = result.top + "px";
      card.style.maxHeight = Math.min(460, result.maxHeight) + "px";
    }
    position();
    if (request && !request.pending)
      card.dataset.openMs = String(performance.now() - request.started);
    else delete card.dataset.openMs;
    const observer = new ResizeObserver(position);
    observer.observe(card);
    return () => observer.disconnect();
  }, [visible, picked, request, viewer]);

  if (!visible) return null;
  return createPortal(
    <>
      {picked &&
        screenBoxes(viewer.current, picked).map(([x1, y1, x2, y2], index) => (
          <span
            className="dictionary-mark"
            aria-hidden="true"
            key={index}
            style={{ left: x1, top: y1, width: x2 - x1, height: y2 - y1 }}
          />
        ))}
      <section
        ref={panel}
        role="dialog"
        aria-label={manual ? "查词典" : "单词释义"}
        className="dictionary-popover panel"
        data-occurrence={picked?.word.id}
        data-sentence={picked?.sentence?.id}
        data-arbitration-ms={picked?.arbitrationMs}
        data-query-ms={request?.result?.queryMs}
        data-dictionary-open-ms={request?.result?.openMs}
      >
        <header className="dictionary-heading">
          <div>
            <h2>
              {manual ? "查词典" : picked?.word.original || picked?.word.text}
            </h2>
            {picked && picked.word.original !== picked.word.text && (
              <p>{picked.word.text}</p>
            )}
          </div>
          <div className="flex items-center gap-1">
            {request?.result && (
              <FavoriteControl
                key={request.started}
                choices={request.result.favoriteChoices}
              />
            )}
            {picked && onQuote && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  onQuote(picked.word, picked.sentence);
                  dismiss();
                }}
              >
                向 AI 提问
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="关闭查词"
              onClick={dismiss}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </header>
        {manual && (
          <form
            className="dictionary-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (input.trim()) lookup(input);
            }}
          >
            <input
              type="text"
              className="field"
              ref={field}
              maxLength={80}
              value={input}
              onChange={(event) => setInput(event.currentTarget.value)}
              aria-label="词典搜索"
              placeholder="输入英文单词"
              spellCheck={false}
            />
            <button type="submit" className="button" disabled={!input.trim()}>
              查询
            </button>
          </form>
        )}
        {!manual && occurrence && context?.id === occurrence && (
          <section
            className="definition-context rounded-md border border-line bg-surface p-3"
            aria-label="AI 当前语境释义"
          >
            <h3 className="mb-1 text-sm text-accent">AI 当前语境释义</h3>
            <p>{context.meaning}</p>
          </section>
        )}
        <h3 className="mt-3 text-sm text-muted">本地英汉词典</h3>
        <DefinitionContents
          {...(request?.result ? { result: request.result } : {})}
          pending={request?.pending ?? false}
          error={request?.error ?? ""}
          speech={speech}
          onSuggestion={(suggestion) => {
            if (manual) setInput(suggestion);
            lookup(suggestion);
          }}
        />
      </section>
    </>,
    document.body,
  );
}
