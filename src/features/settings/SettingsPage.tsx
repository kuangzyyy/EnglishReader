import { Database } from "lucide-react";
import { useEffect, useState } from "react";
import { getStorageStatus, toAppError } from "../../shared/ipc";
import type { AppError, StorageStatus } from "../../shared/ipc";

type State =
  | { kind: "loading" }
  | { kind: "ready"; storage: StorageStatus }
  | { kind: "error"; error: AppError };

export function SettingsPage() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getStorageStatus().then(
      (storage) => {
        if (active) setState({ kind: "ready", storage });
      },
      (error: unknown) => {
        if (active) setState({ kind: "error", error: toAppError(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  return (
    <div className="grid gap-4">
      <section aria-labelledby="storage-title" className="panel p-6">
        <div className="mb-5 flex items-center gap-3">
          <Database aria-hidden="true" className="text-accent" size={21} />
          <h2 id="storage-title">本地存储</h2>
        </div>
        {state.kind === "loading" && (
          <p role="status" className="text-muted">
            正在读取存储状态…
          </p>
        )}
        {state.kind === "ready" && (
          <dl className="storage-details">
            <div>
              <dt>数据库状态</dt>
              <dd>已就绪</dd>
            </div>
            <div>
              <dt>数据库版本</dt>
              <dd>{state.storage.schemaVersion}</dd>
            </div>
            <div>
              <dt>应用数据目录</dt>
              <dd className="break-all">{state.storage.dataDirectory}</dd>
            </div>
          </dl>
        )}
        {state.kind === "error" && (
          <div className="grid justify-items-start gap-3">
            <p role="alert" className="text-error">
              {state.error.message}
            </p>
            {state.error.code !== "desktop_required" && (
              <button
                className="button"
                type="button"
                onClick={() => {
                  setState({ kind: "loading" });
                  setAttempt((value) => value + 1);
                }}
              >
                重试
              </button>
            )}
          </div>
        )}
      </section>
      <section aria-labelledby="service-title" className="panel p-6">
        <h2 id="service-title">AI 服务</h2>
        <p className="mt-2 text-muted">接口配置将在后续阶段开放。</p>
      </section>
    </div>
  );
}
