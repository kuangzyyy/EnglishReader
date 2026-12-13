import { Channel } from "@tauri-apps/api/core";
import { aiMessage, desktopCommand } from "../../shared/ipc";

export function companionMessage(code: string) {
  return code === "ai_rate"
    ? "当前达到服务商限流，请稍后手动重试。"
    : aiMessage(code);
}

export interface Citation {
  text: string;
  pageFrom: number;
  pageTo: number;
  pdfX: number | null;
  pdfY: number | null;
  documentTitle: string;
  context: string | null;
  translation: string | null;
}

export interface Thread {
  id: number;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Answer {
  id: number;
  model: string;
  content: string;
  state: "running" | "complete" | "stopped" | "failed";
  error: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cost: number | null;
  elapsedMs: number | null;
  contextMs: number;
}

export interface Turn {
  id: number;
  question: string;
  citations: Citation[];
  createdAt: number;
  answers: Answer[];
}

export type ReferenceMode = "none" | "selected" | "full";
export type FullEstimate = { tokens: number; capacity: number; fits: boolean };

type StreamEvent =
  | { type: "delta"; answer: number; text: string }
  | { type: "finished"; answer: number; error: string | null };

export type SendAction =
  | {
      type: "send";
      question: string;
      citations: Citation[];
      supplement: boolean;
      mode?: ReferenceMode;
    }
  | { type: "regenerate"; turn: number };

function local<T>(
  action: string,
  document: number,
  fields: Record<string, unknown> = {},
) {
  return desktopCommand<T>("companion_local", {
    request: { action, document, ...fields },
  });
}

export const companion = {
  fullEstimate: (document: number, question: string) =>
    local<FullEstimate>("full_estimate", document, { question }),
  list: (document: number) =>
    local<{ threads: Thread[]; model: string | null }>("list", document),
  create: (document: number) => local<number>("create", document),
  read: (document: number, thread: number, before: number | null = null) =>
    local<{ turns: Turn[]; more: boolean }>("read", document, {
      thread,
      before,
    }),
  rename: (document: number, thread: number, title: string) =>
    local<void>("rename", document, { thread, title }),
  remove: (document: number, thread: number) =>
    local<void>("delete", document, { thread }),
  start: (
    document: number,
    thread: number,
    nonce: string,
    action: SendAction,
    onEvent: (event: StreamEvent) => void,
  ) => {
    const events = new Channel<StreamEvent>(onEvent);
    return desktopCommand<{ answer: number; turn: number }>("companion_start", {
      request: { document, thread, nonce, action },
      events,
    });
  },
  stop: (document: number, thread: number, nonce: string) =>
    desktopCommand<void>("companion_stop", { document, thread, nonce }),
};
