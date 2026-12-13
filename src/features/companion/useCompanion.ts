import { useCallback, useEffect, useRef, useState } from "react";
import { toAppError } from "../../shared/ipc";
import { companion, companionMessage } from "./api";
import type {
  Citation,
  FullEstimate,
  ReferenceMode,
  SendAction,
  Thread,
  Turn,
} from "./api";

export type DraftCitation = Citation & { key: number; pending?: boolean };
export type LiveAnswer = { answer: number; text: string };
type Run = { thread: number; nonce: string; start?: Promise<unknown> };

export function useCompanion(document: number, open: boolean) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [model, setModel] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState("");
  const [citations, setCitations] = useState<DraftCitation[]>([]);
  const [mode, setMode] = useState<ReferenceMode>("none");
  const [full, setFull] = useState<{
    question: string;
    estimate?: FullEstimate;
    error?: string;
  }>();
  const [supplement, setSupplement] = useState(true);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<LiveAnswer>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const current = useRef<number | null>(null);
  const active = useRef<Run | undefined>(undefined);
  const initialized = useRef(false);
  const serial = useRef(0);
  const citeKey = useRef(0);
  const mounted = useRef(true);

  const reportError = useCallback((failure: unknown) => {
    if (mounted.current) setError(toAppError(failure).message);
  }, []);

  const stopRun = useCallback(
    async (run: Run) => {
      await run.start;
      await companion.stop(document, run.thread, run.nonce);
    },
    [document],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const run = active.current;
      active.current = undefined;
      if (run) void stopRun(run).catch(() => {});
    };
  }, [stopRun]);

  const refresh = useCallback(async () => {
    const results = await companion.list(document);
    if (mounted.current) {
      setThreads(results.threads);
      setModel(results.model);
    }
    return results.threads;
  }, [document]);

  const load = useCallback(
    async (thread: number, before: number | null = null) => {
      const version = ++serial.current;
      setLoading(true);
      try {
        const result = await companion.read(document, thread, before);
        if (
          !mounted.current ||
          current.current !== thread ||
          serial.current !== version
        )
          return;
        setTurns((prior) =>
          before === null ? result.turns : [...result.turns, ...prior],
        );
        setMore(result.more);
      } catch (failure) {
        if (current.current === thread && serial.current === version)
          reportError(failure);
      } finally {
        if (mounted.current && serial.current === version) setLoading(false);
      }
    },
    [document, reportError],
  );

  const select = useCallback(
    (thread: number | null) => {
      if (current.current === thread) return;
      const running = active.current;
      active.current = undefined;
      if (running) void stopRun(running).catch(() => {});
      serial.current++;
      current.current = thread;
      setSelected(thread);
      setLive(undefined);
      setBusy(false);
      setError("");
      setLoading(false);
      setDraft("");
      setCitations([]);
      setMode("none");
      setTurns([]);
      setMore(false);
      if (thread !== null) void load(thread);
    },
    [load, stopRun],
  );

  useEffect(() => {
    if (!open) return;
    let valid = true;
    void refresh()
      .then((items) => {
        if (!valid || initialized.current) return;
        initialized.current = true;
        const first = items[0];
        if (first && current.current === null) {
          current.current = first.id;
          setSelected(first.id);
          void load(first.id);
        }
      })
      .catch(reportError);
    return () => {
      valid = false;
    };
  }, [open, refresh, load, reportError]);

  function add(citation: Citation, enrichment?: Promise<Partial<Citation>>) {
    setMode("selected");
    window.dispatchEvent(new Event("tour-quote"));
    const id = ++citeKey.current;
    setCitations((items) => [
      ...items,
      { ...citation, key: id, pending: Boolean(enrichment) },
    ]);
    if (enrichment)
      void enrichment
        .catch(() => ({}))
        .then((context) => {
          if (mounted.current)
            setCitations((items) =>
              items.map((item) =>
                item.key === id
                  ? { ...item, ...context, pending: false }
                  : item,
              ),
            );
        });
  }

  useEffect(() => {
    if (!open || mode !== "full") return;
    let current = true;
    const timer = window.setTimeout(() => {
      void companion.fullEstimate(document, draft).then(
        (estimate) => {
          if (current) setFull({ question: draft, estimate });
        },
        (failure: unknown) => {
          if (current)
            setFull({ question: draft, error: toAppError(failure).message });
        },
      );
    }, 230);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [document, draft, mode, open]);

  async function newThread() {
    try {
      const thread = await companion.create(document);
      if (!mounted.current) return;
      select(thread);
      await refresh();
    } catch (failure) {
      reportError(failure);
    }
  }

  async function send(action: SendAction) {
    if (active.current) return;
    const initialThread = current.current;
    const run: Run = { thread: initialThread ?? 0, nonce: crypto.randomUUID() };
    active.current = run;
    setError("");
    setBusy(true);
    setLive(undefined);
    let finished = false;
    const owns = () => mounted.current && active.current === run;
    try {
      if (run.thread === 0) {
        run.thread = await companion.create(document);
        if (!owns()) return;
        current.current = run.thread;
        setSelected(run.thread);
      }
      const pending = companion.start(
        document,
        run.thread,
        run.nonce,
        action,
        (event) => {
          if (!owns()) return;
          if (event.type === "delta") {
            setLive((prior) => ({
              answer: event.answer,
              text:
                (prior?.answer === event.answer ? prior.text : "") + event.text,
            }));
          } else {
            finished = true;
            const finish = async () => {
              await run.start;
              if (!owns()) return;
              if (event.error) setError(companionMessage(event.error));
              await load(run.thread);
              if (!owns()) return;
              active.current = undefined;
              setLive(undefined);
              setBusy(false);
              await refresh();
            };
            void finish().catch(reportError);
          }
        },
      );
      run.start = pending;
      await pending;
      if (!owns()) return;
      if (action.type === "send") {
        setDraft("");
        setCitations([]);
      }
      if (!finished) void load(run.thread);
    } catch (failure) {
      if (!owns()) return;
      active.current = undefined;
      setBusy(false);
      reportError(failure);
      void refresh().catch(reportError);
    }
  }

  return {
    threads,
    model,
    selected,
    turns,
    more,
    draft,
    setDraft,
    citations,
    mode,
    setMode,
    full: full?.question === draft ? full : undefined,
    supplement,
    setSupplement,
    busy,
    live,
    error,
    loading,
    select,
    newThread,
    add,
    send,
    clear: () => setCitations([]),
    remove: (key: number) =>
      setCitations((items) => items.filter((item) => item.key !== key)),
    stop: () => {
      if (active.current) void stopRun(active.current).catch(reportError);
    },
    loadOlder: () => {
      if (selected !== null && turns[0]) void load(selected, turns[0].id);
    },
    rename: async (thread: number, title: string) => {
      try {
        await companion.rename(document, thread, title);
        await refresh();
        return true;
      } catch (failure) {
        reportError(failure);
        return false;
      }
    },
    delete: async (thread: number) => {
      try {
        await companion.remove(document, thread);
        if (current.current === thread) select(null);
        await refresh();
        return true;
      } catch (failure) {
        reportError(failure);
        return false;
      }
    },
  };
}
