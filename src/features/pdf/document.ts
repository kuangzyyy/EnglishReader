import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
} from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { AppError } from "../../shared/ipc";
import { libraryApi } from "../../shared/library-api";
import type { PdfSource } from "../../shared/library-api";

const rangeSize = 64 * 1024;
const maxIpcSize = 2 * 1024 * 1024;

GlobalWorkerOptions.workerSrc = workerUrl;

class DesktopPdfTransport extends PDFDataRangeTransport {
  private stopped = false;

  constructor(
    size: number,
    private readonly source: PdfSource,
    private readonly fail: (error: unknown) => void,
  ) {
    super(size, null, true);
  }

  override requestDataRange(begin: number, end: number): void {
    void this.read(begin, end).catch((error: unknown) => {
      if (!this.stopped) this.fail(error);
    });
  }

  override abort(): void {
    this.stopped = true;
  }

  private async read(begin: number, end: number) {
    const data = new Uint8Array(end - begin);
    for (
      let offset = begin;
      offset < end && !this.stopped;
      offset += maxIpcSize
    ) {
      const size = Math.min(maxIpcSize, end - offset);
      const part = new Uint8Array(
        await libraryApi.readPart(this.source, offset, size),
      );
      if (part.byteLength !== size) throw new AppError("file_unavailable");
      data.set(part, offset - begin);
    }
    if (!this.stopped) this.onDataRange(begin, data);
  }
}

export function loadPdf(
  source: PdfSource,
  byteSize: number,
  onReadError?: (error: unknown) => void,
) {
  let stopped = false;
  let rejectRead: (error: unknown) => void = () => {};
  const readFailure = new Promise<never>((_, reject) => {
    rejectRead = reject;
  });
  const range = new DesktopPdfTransport(byteSize, source, (error) => {
    if (stopped) return;
    rejectRead(error);
    onReadError?.(error);
    void destroy();
  });
  const assets = new URL("pdf-assets/", window.location.origin).href;
  const task = getDocument({
    range,
    rangeChunkSize: rangeSize,
    disableAutoFetch: true,
    disableStream: true,
    stopAtErrors: true,
    cMapUrl: assets + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: assets + "standard_fonts/",
    wasmUrl: assets + "wasm/",
    iccUrl: assets + "iccs/",
    enableXfa: false,
  });

  async function destroy() {
    if (stopped) return;
    stopped = true;
    range.abort();
    await task.destroy().catch(() => {});
  }

  return { promise: Promise.race([task.promise, readFailure]), destroy };
}

export async function readPdfMetadata(document: PDFDocumentProxy) {
  await document.getPage(1);
  const { info } = await document.getMetadata();
  const values = info as Record<string, unknown>;
  return {
    title: typeof values.Title === "string" ? values.Title : null,
    author: typeof values.Author === "string" ? values.Author : null,
    pageCount: document.numPages,
  };
}
