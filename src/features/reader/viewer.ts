import { AnnotationEditorType, AnnotationMode } from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type {
  Progress,
  ReadingMode,
  ReadingPosition,
  ZoomMode,
} from "../../shared/library-api";
import { pdfToScreen, screenToPdf } from "./coordinates";
import type { Box } from "../analysis/types";
import type { ScreenPoint } from "./coordinates";

export type OutlineNode = Omit<
  Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>[number],
  "items"
> & { items: OutlineNode[] };

export interface FindState {
  total: number;
  current: number;
  pages: { page: number; count: number }[];
}

interface ViewCallbacks {
  ready(): void;
  changed(progress: Progress): void;
  results(results: FindState): void;
  error(error: unknown): void;
}

export async function createViewer(
  container: HTMLDivElement,
  element: HTMLDivElement,
  document: PDFDocumentProxy,
  initial: Progress | null,
  callbacks: ViewCallbacks,
  signal: AbortSignal,
) {
  const {
    EventBus,
    PDFViewer,
    PDFLinkService,
    PDFFindController,
    ScrollMode,
    GenericL10n,
  } = await import("pdfjs-dist/web/pdf_viewer.mjs");
  signal.throwIfAborted();

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  linkService.externalLinkEnabled = false;
  const findController = new PDFFindController({ eventBus, linkService });
  // The bundled PDF.js supports abortSignal even though its option declaration omits it.
  const viewerOptions = {
    container,
    viewer: element,
    eventBus,
    linkService,
    findController,
    l10n: new GenericL10n("zh-CN"),
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    enableAutoLinking: false,
    imagesRightClickMinSize: -1,
    removePageBorders: true,
    maxCanvasPixels: 4 * 1024 * 1024,
    minDurationToUpdateCanvas: 120,
    abortSignal: signal,
  };
  const viewer = new PDFViewer(viewerOptions);
  linkService.setViewer(viewer);
  linkService.setDocument(document);

  let ready = false;
  let lastLocation: ReadingPosition | null = null;
  let width = container.clientWidth;
  let height = container.clientHeight;
  let resizeFrame = 0;
  let releaseTimer: number | undefined;
  const resize = new ResizeObserver(() => {
    if (width === container.clientWidth && height === container.clientHeight)
      return;
    width = container.clientWidth;
    height = container.clientHeight;
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      if (!ready || signal.aborted) return;
      const fit = viewer.currentScaleValue;
      if (fit === "page-fit" || fit === "page-width")
        viewer.currentScaleValue = fit;
    });
  });
  resize.observe(container);
  function snapshot(): Progress | null {
    if (!ready || signal.aborted) return null;
    const page = viewer.currentPageNumber;
    const location =
      lastLocation?.page === page
        ? lastLocation
        : { page, pdfX: null, pdfY: null };
    const zoom = viewer.currentScaleValue;
    return {
      ...location,
      scale: viewer.currentScale,
      zoomMode: zoom === "page-width" || zoom === "page-fit" ? zoom : "custom",
      readingMode:
        viewer.scrollMode === ScrollMode.PAGE ? "single" : "continuous",
      rotation: viewer.pagesRotation,
    };
  }

  function notify() {
    const state = snapshot();
    if (state) callbacks.changed(state);
  }

  function releaseDistantPages() {
    if (signal.aborted) return;
    const visible = container.getBoundingClientRect();
    const selection = window.getSelection();
    const padding = Math.max(container.clientHeight, 240);
    for (const view of viewer.getCachedPageViews()) {
      if (
        !view.canvas ||
        view.id === viewer.currentPageNumber ||
        (selection &&
          !selection.isCollapsed &&
          selection.containsNode(view.div, true))
      )
        continue;
      const bounds = view.div.getBoundingClientRect();
      if (
        !view.div.isConnected ||
        bounds.bottom < visible.top - padding ||
        bounds.top > visible.bottom + padding
      ) {
        view.destroy();
      }
    }
  }

  function goTo(position: ReadingPosition) {
    const pageNumber = Math.min(document.numPages, Math.max(1, position.page));
    lastLocation = { ...position, page: pageNumber };
    viewer.scrollPageIntoView({
      pageNumber,
      destArray:
        position.pdfX === null || position.pdfY === null
          ? undefined
          : [null, { name: "XYZ" }, position.pdfX, position.pdfY, null],
      ignoreDestinationZoom: true,
      allowNegativeOffset: true,
    });
    notify();
  }

  const options = { signal };
  eventBus.on(
    "pagesinit",
    () => {
      void (async () => {
        try {
          if (initial) {
            const target = Math.min(initial.page, document.numPages);
            const view = viewer.getPageView(target - 1);
            if (view && !view.pdfPage) {
              const page = await document.getPage(target);
              signal.throwIfAborted();
              if (!view.pdfPage) view.setPdfPage(page);
            }
            viewer.scrollMode =
              initial.readingMode === "single"
                ? ScrollMode.PAGE
                : ScrollMode.VERTICAL;
            viewer.pagesRotation = initial.rotation;
            viewer.currentScaleValue =
              initial.zoomMode === "custom"
                ? String(initial.scale)
                : initial.zoomMode;
            goTo(initial);
          } else viewer.currentScaleValue = "page-width";
          ready = true;
          viewer.update();
          callbacks.ready();
          notify();
        } catch (error) {
          if (!signal.aborted) callbacks.error(error);
        }
      })();
    },
    options,
  );

  eventBus.on(
    "updateviewarea",
    ({
      location,
    }: {
      location: { pageNumber: number; left: number; top: number };
    }) => {
      lastLocation = {
        page: location.pageNumber,
        pdfX: location.left,
        pdfY: location.top,
      };
      window.clearTimeout(releaseTimer);
      releaseTimer = window.setTimeout(releaseDistantPages, 500);
      notify();
    },
    options,
  );
  eventBus.on("pagechanging", notify, options);
  eventBus.on("scalechanging", notify, options);
  eventBus.on("scrollmodechanged", notify, options);
  eventBus.on("rotationchanging", notify, options);
  eventBus.on(
    "pagerendered",
    ({ error }: { error?: unknown }) => {
      if (error) callbacks.error(error);
    },
    options,
  );

  const searchUpdate = ({
    matchesCount,
  }: {
    matchesCount: { total: number; current: number };
  }) => {
    const pages: FindState["pages"] = [];
    findController.pageMatches?.forEach((matches: number[], index) => {
      if (matches?.length)
        pages.push({ page: index + 1, count: matches.length });
    });
    callbacks.results({ ...matchesCount, pages });
  };
  eventBus.on("updatefindmatchescount", searchUpdate, options);
  eventBus.on("updatefindcontrolstate", searchUpdate, options);
  viewer.setDocument(document);

  return {
    snapshot,
    goTo,
    setZoom(mode: ZoomMode, factor?: number) {
      viewer.currentScaleValue =
        mode === "custom"
          ? String(Math.min(5, Math.max(0.25, factor ?? viewer.currentScale)))
          : mode;
      notify();
    },
    zoomBy(factor: number) {
      this.setZoom("custom", viewer.currentScale * factor);
    },
    setMode(mode: ReadingMode) {
      viewer.scrollMode =
        mode === "single" ? ScrollMode.PAGE : ScrollMode.VERTICAL;
      notify();
    },
    rotate() {
      viewer.pagesRotation = (viewer.pagesRotation + 90) % 360;
      notify();
    },
    find(query: string, again = false, previous = false) {
      eventBus.dispatch("find", {
        source: container,
        type: again ? "again" : "",
        query,
        highlightAll: true,
        entireWord: false,
        caseSensitive: false,
        matchDiacritics: false,
        findPrevious: previous,
      });
    },
    outline(destination: NonNullable<OutlineNode["dest"]>) {
      return linkService.goToDestination(destination);
    },
    async locate(position: ReadingPosition, current = () => true) {
      const view = viewer.getPageView(position.page - 1);
      if (view && !view.pdfPage) {
        const page = await document.getPage(position.page);
        signal.throwIfAborted();
        if (!view.pdfPage) view.setPdfPage(page);
      }
      if (!current()) return;
      if (!view || position.pdfX === null || position.pdfY === null) {
        goTo(position);
        return;
      }
      const [x, y] = view.viewport.convertToViewportPoint(
        position.pdfX,
        position.pdfY,
      );
      const [pdfX, pdfY] = view.viewport.convertToPdfPoint(
        Math.max(0, x - container.clientWidth / 3),
        Math.max(0, y - container.clientHeight / 2),
      );
      goTo({ page: position.page, pdfX, pdfY });
    },
    textLayerFor(page: number) {
      const div = viewer.getPageView(page - 1)?.div as
        HTMLDivElement | undefined;
      return div?.isConnected
        ? div.querySelector<HTMLElement>(".textLayer")
        : null;
    },
    clientBox(page: number, box: Box): Box | null {
      const view = viewer.getPageView(page - 1);
      if (!view?.div.isConnected || !view.pdfPage) return null;
      const bounds = view.div.getBoundingClientRect();
      const a = pdfToScreen({ x: box[0], y: box[1] }, bounds, view.viewport);
      const b = pdfToScreen({ x: box[2], y: box[3] }, bounds, view.viewport);
      return [
        Math.min(a.x, b.x),
        Math.min(a.y, b.y),
        Math.max(a.x, b.x),
        Math.max(a.y, b.y),
      ];
    },
    clientUnderline(page: number, [left, bottom, right, top]: Box) {
      const view = viewer.getPageView(page - 1);
      if (!view?.div.isConnected || !view.pdfPage) return null;
      const bounds = view.div.getBoundingClientRect();
      const project = (x: number, y: number) =>
        pdfToScreen({ x, y }, bounds, view.viewport);
      const start = project(left, bottom);
      const end = project(right, bottom);
      const upper = project(left, top);
      return {
        ...start,
        length: Math.hypot(end.x - start.x, end.y - start.y),
        angle: (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI,
        height: Math.hypot(upper.x - start.x, upper.y - start.y),
      };
    },
    pdfAt(page: number, screen: ScreenPoint): ScreenPoint | null {
      const view = viewer.getPageView(page - 1);
      if (!view?.div.isConnected || !view.pdfPage) return null;
      return screenToPdf(
        screen,
        view.div.getBoundingClientRect(),
        view.viewport,
      );
    },
    pointAt(screen: ScreenPoint): { page: number; pdf: ScreenPoint } | null {
      const hit = window.document
        .elementFromPoint(screen.x, screen.y)
        ?.closest<HTMLElement>(".page[data-page-number]");
      if (!hit || !element.contains(hit)) return null;
      const page = Number(hit.dataset.pageNumber);
      const view = viewer.getPageView(page - 1);
      if (!view?.pdfPage) return null;
      return {
        page,
        pdf: screenToPdf(screen, hit.getBoundingClientRect(), view.viewport),
      };
    },
    destroy() {
      window.clearTimeout(releaseTimer);
      cancelAnimationFrame(resizeFrame);
      resize.disconnect();
      // PDFViewer removes page elements when clearing its document. Release
      // their backing canvases before it drops the page-view buffer.
      for (const view of viewer.getCachedPageViews()) view.destroy();
      viewer.setDocument(null);
      linkService.setDocument(null);
    },
  };
}

export type Viewer = Awaited<ReturnType<typeof createViewer>>;
