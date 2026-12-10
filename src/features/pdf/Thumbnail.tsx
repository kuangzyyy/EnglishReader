import { FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { libraryApi } from "../../shared/library-api";

const waiters: (() => void)[] = [];
let activeJobs = 0;

async function limit<T>(job: () => Promise<T>): Promise<T> {
  if (activeJobs >= 2)
    await new Promise<void>((resolve) => waiters.push(resolve));
  else activeJobs++;
  try {
    return await job();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else activeJobs--;
  }
}

async function makeThumbnail(
  id: number,
  pageNumber: number,
  bytes: number,
  signal: AbortSignal,
  readDocument?: PDFDocumentProxy,
): Promise<Blob> {
  const cached = await libraryApi.thumbnail(id, pageNumber);
  signal.throwIfAborted();
  if (cached.byteLength) return new Blob([cached], { type: "image/png" });

  const owned = readDocument
    ? undefined
    : (await import("./document")).loadPdf({ kind: "document", id }, bytes);
  if (signal.aborted) {
    await owned?.destroy();
    signal.throwIfAborted();
  }
  const abort = () => void owned?.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const document = readDocument ?? (await owned!.promise);
    signal.throwIfAborted();
    const page = await document.getPage(pageNumber);
    signal.throwIfAborted();
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: Math.min(160 / base.width, 220 / base.height),
    });
    const canvas = window.document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const render = page.render({ canvas, viewport });
    const cancel = () => render.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await render.promise;
      const png = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) =>
          blob ? resolve(blob) : reject(new Error("thumbnail")),
        );
      });
      signal.throwIfAborted();
      if (png.size <= 256 * 1024) {
        await libraryApi
          .saveThumbnail(
            id,
            pageNumber,
            new Uint8Array(await png.arrayBuffer()),
          )
          .catch(() => {});
      }
      return png;
    } finally {
      signal.removeEventListener("abort", cancel);
      canvas.width = canvas.height = 0;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await owned?.destroy();
  }
}

interface ThumbnailProps {
  id: number;
  page: number;
  bytes: number;
  pdf?: PDFDocumentProxy;
}

export function Thumbnail({ id, page, bytes, pdf }: ThumbnailProps) {
  const host = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let task: AbortController | undefined;
    let currentUrl = "";
    function release() {
      task?.abort();
      task = undefined;
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = "";
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) {
          release();
          setUrl("");
          return;
        }
        if (task) return;
        const controller = new AbortController();
        task = controller;
        void limit(async () => {
          controller.signal.throwIfAborted();
          return makeThumbnail(id, page, bytes, controller.signal, pdf);
        })
          .then((blob) => {
            if (controller.signal.aborted) return;
            currentUrl = URL.createObjectURL(blob);
            setUrl(currentUrl);
          })
          .catch(() => {});
      },
      { rootMargin: "100px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      release();
    };
  }, [id, page, bytes, pdf]);

  return (
    <span ref={host} className="pdf-thumbnail" aria-hidden="true">
      {url ? (
        <img alt="" src={url} draggable={false} />
      ) : (
        <FileText size={30} strokeWidth={1.35} />
      )}
    </span>
  );
}
