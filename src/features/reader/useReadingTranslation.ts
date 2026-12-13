import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { toAppError } from "../../shared/ipc";
import type {
  ReaderPreferences,
  ReadingPosition,
} from "../../shared/library-api";
import { analysisApi } from "../analysis/api";
import { resolveIndexedText } from "../analysis/lookup";
import type { Box } from "../analysis/types";
import type { Viewer } from "./viewer";
import { readerTranslation } from "./reading-translation";
import type { Description } from "./reading-translation";
import type { SentenceSelection } from "./SentencePanel";
import { matchParagraph } from "./BilingualPane";
import type { PageFocus, ParallelTarget } from "./BilingualPane";
import type { BilingualPage } from "./reading-translation";

function pdfAnchor(page: number, box?: Box | null): ReadingPosition {
  return { page, pdfX: box?.[0] ?? null, pdfY: box?.[3] ?? null };
}

function firstRegion(item: Description): ReadingPosition {
  const region = item.regions.find((region) => region.page === item.pageFrom);
  return pdfAnchor(item.pageFrom, region?.box);
}

export function useReadingTranslation({
  id,
  initialPage,
  ready,
  formal,
  viewer,
  scroll,
  preferences,
  update,
  notify,
  onOriginalSentence,
}: {
  id: number;
  initialPage: number;
  ready: boolean;
  formal: boolean;
  viewer: RefObject<Viewer | null>;
  scroll: RefObject<HTMLDivElement | null>;
  preferences: ReaderPreferences;
  update: (value: Partial<ReaderPreferences>) => void;
  notify: (message: string) => void;
  onOriginalSentence: () => void;
}) {
  const revision = useRef(0);
  const navigation = useRef(0);
  const leader = useRef<"pdf" | "translated">("pdf");
  const trackingPdf = useRef(true);
  const lastRight = useRef("");
  const [focus, setFocus] = useState<PageFocus>(() => ({
    ...pdfAnchor(preferences.anchor?.page ?? initialPage),
    ...(preferences.anchor?.id && { id: preferences.anchor.id }),
    revision: 0,
  }));
  const [selection, setSelection] = useState<SentenceSelection>();
  const [activeTarget, setActiveTarget] = useState<Description>();
  const [selected, setSelected] = useState<string>();
  const bilingual = formal && preferences.mode === "bilingual";
  const showPanel = formal && !bilingual && preferences.sentencePanel;

  const reveal = useCallback((position: ReadingPosition, key?: string) => {
    setFocus({
      ...position,
      ...(key && { id: key }),
      revision: ++revision.current,
    });
  }, []);
  const takePdf = useCallback(() => {
    leader.current = "pdf";
    navigation.current++;
    trackingPdf.current = true;
  }, []);
  const takeRight = useCallback(() => {
    if (leader.current !== "translated") navigation.current++;
    leader.current = "translated";
  }, []);

  function followPdf(position: ReadingPosition) {
    if (bilingual && preferences.synchronized) {
      trackingPdf.current = false;
      reveal(position);
    }
  }

  const position = useCallback(
    (packet: BilingualPage) => {
      const root = scroll.current;
      const current = viewer.current;
      if (root && current)
        return matchParagraph(
          packet,
          root.getBoundingClientRect(),
          current.clientBox,
        );
    },
    [scroll, viewer],
  );

  useEffect(() => {
    const root = scroll.current;
    if (!root || !ready || !bilingual) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    function changed() {
      if (
        !preferences.synchronized ||
        leader.current !== "pdf" ||
        timeout !== undefined
      )
        return;
      timeout = setTimeout(() => {
        timeout = undefined;
        if (leader.current !== "pdf" || !trackingPdf.current) return;
        const next = viewer.current?.snapshot();
        if (next) reveal(next);
      }, 80);
    }
    root.addEventListener("scroll", changed, { passive: true });
    root.addEventListener("wheel", takePdf, { passive: true });
    root.addEventListener("pointerdown", takePdf);
    root.addEventListener("keydown", takePdf);
    return () => {
      clearTimeout(timeout);
      root.removeEventListener("scroll", changed);
      root.removeEventListener("wheel", takePdf);
      root.removeEventListener("pointerdown", takePdf);
      root.removeEventListener("keydown", takePdf);
    };
  }, [
    bilingual,
    preferences.synchronized,
    ready,
    reveal,
    scroll,
    takePdf,
    viewer,
  ]);

  const lookup = useCallback(
    (key: string, original?: Description, jump = false) => {
      const serial = ++navigation.current;
      const current = () => serial === navigation.current;
      const started = performance.now();
      if (original) {
        setActiveTarget(original);
        setSelection({ item: original });
      }
      setSelected(key);
      void Promise.all([
        analysisApi.target(id, key),
        readerTranslation.sentence(id, key),
      ]).then(
        ([packet, detail]) => {
          if (!current()) return;
          const match = resolveIndexedText(packet, key);
          const item = match?.type === "sentence" ? match.item : original;
          if (!item) return;
          setSelection({
            item,
            detail,
            ...(detail.previous && { previous: detail.previous }),
            ...(detail.next && { next: detail.next }),
          });
          setActiveTarget(item);
          performance.clearMeasures("reader-sentence-local");
          performance.measure("reader-sentence-local", {
            start: started,
            end: performance.now(),
          });
          if (jump)
            void viewer.current
              ?.locate(firstRegion(item), current)
              .catch(() => {
                if (current()) notify("无法定位这句话。");
              });
        },
        (error: unknown) => {
          if (!current()) return;
          const message = toAppError(error).message;
          if (original) setSelection({ item: original, error: message });
          else notify(message);
        },
      );
    },
    [id, notify, viewer],
  );

  useEffect(() => {
    const root = scroll.current;
    if (!root || !formal || !ready) return;
    function hit(event: Event) {
      const { sentence } = (event as CustomEvent<{ sentence: Description }>)
        .detail;
      const nativeSelection = window.getSelection();
      if (
        nativeSelection?.anchorNode &&
        root?.contains(nativeSelection.anchorNode)
      )
        nativeSelection.removeAllRanges();
      if (bilingual) {
        takePdf();
        trackingPdf.current = false;
        reveal(firstRegion(sentence), sentence.id);
      } else {
        onOriginalSentence();
        update({ sentencePanel: true });
      }
      lookup(sentence.id, sentence);
    }
    root.addEventListener("reader-sentence-hit", hit);
    return () => root.removeEventListener("reader-sentence-hit", hit);
  }, [
    bilingual,
    formal,
    lookup,
    onOriginalSentence,
    ready,
    reveal,
    scroll,
    takePdf,
    update,
  ]);

  const word = useCallback(
    (item: Description) => {
      if (bilingual) {
        takePdf();
        trackingPdf.current = false;
        setSelected(item.id);
        reveal(firstRegion(item), item.id);
      }
    },
    [bilingual, reveal, takePdf],
  );

  const pick = useCallback(
    (target: ParallelTarget) => {
      takeRight();
      setSelected(target.id);
      if (target.kind === "sentence") {
        lookup(target.id, undefined, true);
        return;
      }
      const serial = ++navigation.current;
      const current = () => serial === navigation.current;
      void analysisApi.target(id, target.id).then(
        (packet) => {
          const match = resolveIndexedText(packet, target.id);
          if (!current() || !match) return;
          setActiveTarget(match.item);
          void viewer.current
            ?.locate(pdfAnchor(target.page, target.box), current)
            .catch(() => {
              if (current()) notify("无法定位这个段落。");
            });
        },
        () => {
          if (current()) notify("无法定位这个段落。");
        },
      );
    },
    [id, lookup, notify, takeRight, viewer],
  );

  const report = useCallback(
    (target: ParallelTarget) => {
      const key = `${target.page}/${target.id}`;
      if (key === lastRight.current) return;
      lastRight.current = key;
      update({ anchor: { page: target.page, id: target.id } });
      if (preferences.synchronized && leader.current === "translated") {
        const serial = ++navigation.current;
        void viewer.current
          ?.locate(
            pdfAnchor(target.page, target.box),
            () =>
              serial === navigation.current && leader.current === "translated",
          )
          .catch(() => {});
      }
    },
    [preferences.synchronized, update, viewer],
  );

  const close = useCallback(() => {
    navigation.current++;
    setActiveTarget(undefined);
    setSelected(undefined);
    update({ sentencePanel: false });
  }, [update]);

  const miss = useCallback(() => {
    navigation.current++;
    setActiveTarget(undefined);
    setSelected(undefined);
    setSelection((previous) =>
      previous?.detail || previous?.error ? previous : undefined,
    );
  }, []);

  function mode(value: ReaderPreferences["mode"]) {
    if (value === preferences.mode) return;
    takePdf();
    const current = viewer.current?.snapshot();
    if (current && value === "bilingual")
      reveal(
        current,
        activeTarget?.pageFrom === current.page ? activeTarget.id : undefined,
      );
    trackingPdf.current = false;
    update({ mode: value });
  }

  function toggleSync(value: boolean) {
    update({ synchronized: value });
    if (value) {
      takePdf();
      const current = viewer.current?.snapshot();
      if (current) reveal(current);
    }
  }

  return {
    bilingual,
    showPanel,
    focus,
    selection,
    selected,
    underlines: activeTarget?.regions,
    close,
    miss,
    word,
    takePdf,
    takeRight,
    followPdf,
    pick,
    position,
    report,
    mode,
    toggleSync,
    navigate: (key: string) => {
      takePdf();
      lookup(key, undefined, true);
    },
    locate: () => {
      if (selection) {
        takePdf();
        void viewer.current
          ?.locate(firstRegion(selection.item))
          .catch(() => notify("无法定位这句话。"));
      }
    },
    toggle: () => {
      if (showPanel) close();
      else update({ mode: "original", sentencePanel: true });
    },
  };
}
