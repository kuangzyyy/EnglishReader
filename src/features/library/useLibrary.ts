import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { toAppError } from "../../shared/ipc";
import { libraryApi } from "../../shared/library-api";
import type { LibraryDocument } from "../../shared/library-api";
import { pdfErrorMessage } from "../pdf/errors";
import { scheduleAnalysis } from "../analysis/queue";

export function useLibrary() {
  const [documents, setDocuments] = useState<LibraryDocument[]>([]);
  const [loading, setLoading] = useState(isTauri);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const draining = useRef(false);
  const rerun = useRef(false);

  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setDocuments(await libraryApi.list());
      setError("");
    } catch (failure) {
      setError(toAppError(failure).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const drain = useCallback(
    async function processQueue() {
      if (draining.current) {
        rerun.current = true;
        return;
      }
      draining.current = true;
      let added = 0;
      let duplicates = 0;
      const failures: string[] = [];
      try {
        let candidate = await libraryApi.nextImport();
        while (candidate) {
          setImporting(true);
          if (candidate.kind === "duplicate") {
            duplicates++;
          } else if (candidate.kind === "failed") {
            failures.push(
              `${candidate.fileName}：${toAppError(candidate.error).message}`,
            );
          } else {
            const { ticket, byteSize, fileName } = candidate;
            let loadingTask:
              ReturnType<typeof import("../pdf/document").loadPdf> | undefined;
            try {
              const { loadPdf, readPdfMetadata } =
                await import("../pdf/document");
              loadingTask = loadPdf({ kind: "staged", id: ticket }, byteSize);
              const metadata = await readPdfMetadata(await loadingTask.promise);
              await loadingTask.destroy();
              if (await libraryApi.commitImport(ticket, metadata)) {
                added++;
                scheduleAnalysis();
              } else duplicates++;
            } catch (error) {
              failures.push(`${fileName}：${pdfErrorMessage(error)}`);
            } finally {
              await loadingTask?.destroy();
              await libraryApi.discardImport(ticket).catch(() => {});
            }
          }
          candidate = await libraryApi.nextImport();
        }
      } catch (failure) {
        failures.push(toAppError(failure).message);
      } finally {
        if (added || duplicates || failures.length) {
          setNotice(
            `已导入 ${added} 份，重复 ${duplicates} 份，失败 ${failures.length} 份。`,
          );
          setIssues(failures);
          await refresh();
        }
        draining.current = false;
        setImporting(false);
        if (rerun.current) {
          rerun.current = false;
          void processQueue();
        }
      }
    },
    [refresh],
  );

  useEffect(() => {
    if (!isTauri()) return;
    void refresh();
    const unlisten = libraryApi.listenForDrop(() => void drain());
    void unlisten.then(
      () => drain(),
      () => {},
    );
    return () =>
      void unlisten.then(
        (stop) => stop(),
        () => {},
      );
  }, [drain, refresh]);

  async function pick() {
    setImporting(true);
    try {
      if (await libraryApi.pick()) await drain();
    } catch (failure) {
      setError(toAppError(failure).message);
    } finally {
      if (!draining.current) setImporting(false);
    }
  }

  return {
    documents,
    refresh,
    loading,
    importing,
    pick,
    error,
    notice,
    issues,
  };
}

export type LibraryState = ReturnType<typeof useLibrary>;
