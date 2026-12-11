import { useCallback, useEffect, useMemo } from "react";
import type { RefObject } from "react";
import type { ScreenPoint } from "../reader/coordinates";
import type { Viewer } from "../reader/viewer";
import { analysisApi } from "./api";
import { describe, indexPage, liveTextAt } from "./lookup";
import { useAnalysisStatus } from "./status";

export function usePageHit(
  id: number,
  page: number,
  viewer: RefObject<Viewer | null>,
  enabled: boolean,
) {
  const indexed = useAnalysisStatus(id)?.indexed ?? 0;
  const cache = useMemo(() => {
    const pages = new Map<number, Promise<ReturnType<typeof indexPage>>>();
    return {
      get: (page: number) => {
        const existing = pages.get(page);
        if (existing) return existing;
        const request = analysisApi
          .page(id, page)
          .then((packet) => indexPage(packet, page));
        pages.set(page, request);
        if (pages.size > 5) pages.delete(pages.keys().next().value!);
        void request.catch(() => {
          if (pages.get(page) === request) pages.delete(page);
        });
        return request;
      },
      indexed,
    };
  }, [id, indexed]);
  useEffect(() => {
    if (enabled && page <= cache.indexed) void cache.get(page).catch(() => {});
  }, [cache, enabled, page]);
  return useCallback(
    async (point: ScreenPoint) => {
      const instance = viewer.current;
      const under = instance?.pointAt(point);
      if (!instance || !under || under.page > cache.indexed) return null;
      const index = await cache.get(under.page);
      const livePosition = instance.pointAt(point);
      if (viewer.current !== instance || livePosition?.page !== under.page)
        return null;
      const raw = index.pages.get(under.page);
      const layer = instance.textLayerFor(under.page);
      if (!raw || !layer) return null;
      const hit = index.at(livePosition.pdf, liveTextAt(layer, raw, point));
      if (!hit) return null;
      const range = hit.paragraph.sentences.find(
        (sentence) => sentence.id === hit.word.sentenceId,
      );
      return {
        word: describe(hit.paragraph, hit.word, index.pages),
        sentence: range ? describe(hit.paragraph, range, index.pages) : null,
      };
    },
    [viewer, cache],
  );
}
