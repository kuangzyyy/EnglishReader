import { Database } from "lucide-react";
import { useEffect, useState } from "react";
import { getStorageStatus, toAppError } from "../../shared/ipc";
import type { AppError, StorageStatus } from "../../shared/ipc";
import { AiSettings } from "./AiSettings";
import { BackupSettings } from "./BackupSettings";
import { isTauri } from "@tauri-apps/api/core";
import type { Theme } from "./preferences";

type State =
  | { kind: "loading" }
  | { kind: "ready"; storage: StorageStatus }
  | { kind: "error"; error: AppError };

export function SettingsPage({
  theme,
  setTheme,
  replay,
  preferenceError,
}: {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  replay: () => void;
  preferenceError: string;
}) {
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
      <AiSettings />
      <section className="panel grid gap-3 p-6" aria-labelledby="display-title">
        <h2 id="display-title">外观和帮助</h2>
        <label className="grid max-w-xs gap-1">
          主题
          <select
            className="field"
            value={theme}
            onChange={(event) => setTheme(event.target.value as Theme)}
            disabled={!isTauri()}
          >
            <option value="system">跟随 Windows 系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select>
        </label>
        {preferenceError && <p role="alert">{preferenceError}</p>}
        <button
          className="button justify-self-start"
          type="button"
          onClick={replay}
          disabled={!isTauri()}
        >
          重新查看新手引导
        </button>
        <details>
          <summary>快捷键</summary>
          <ul className="mt-2 list-inside list-disc">
            <li>Ctrl+O 导入 PDF</li>
            <li>Ctrl+F 搜索当前 PDF</li>
            <li>Ctrl+C 复制所选原文</li>
            <li>Ctrl++ 或 Ctrl+- 放大或缩小</li>
            <li>Ctrl+D 添加书签</li>
            <li>F11 切换全屏，Esc 退出全屏或关闭临时面板</li>
          </ul>
        </details>
      </section>
      {isTauri() && <BackupSettings />}
    </div>
  );
}
