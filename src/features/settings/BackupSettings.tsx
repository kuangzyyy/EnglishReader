import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { desktopCommand, toAppError } from "../../shared/ipc";

type Progress = { completed: number; total: number };

export function BackupSettings() {
  const [operation, setOperation] = useState<"export" | "restore">();
  const [progress, setProgress] = useState<Progress>();
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen<Progress>("backup-progress", (event) =>
      setProgress(event.payload),
    );
    return () => {
      void subscription.then((stop) => stop());
    };
  }, []);
  async function run(kind: "export" | "restore") {
    if (
      kind === "restore" &&
      !window.confirm(
        "恢复会替换当前书架、PDF、缓存、阅读记录、对话、收藏及普通设置。请先导出当前数据的备份。确认恢复？",
      )
    )
      return;
    setMessage("");
    setFailed(false);
    setProgress(undefined);
    setOperation(kind);
    try {
      if (
        await desktopCommand<boolean>("library_backup", {
          operation: kind,
          confirmed: kind === "restore",
        })
      ) {
        if (kind === "restore") {
          location.replace("#library");
          location.reload();
        } else {
          setMessage("备份已保存。");
        }
      }
    } catch (error) {
      setFailed(true);
      setMessage(toAppError(error).message);
    } finally {
      setOperation(undefined);
    }
  }
  return (
    <section className="panel grid gap-3 p-6" aria-labelledby="backup-title">
      <h2 id="backup-title">备份与恢复</h2>
      <p className="text-muted">
        备份包含本地阅读数据和普通设置。更换电脑后，请重新配置 API 密钥。
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className="button"
          type="button"
          disabled={Boolean(operation)}
          onClick={() => void run("export")}
        >
          导出备份
        </button>
        <button
          className="button"
          type="button"
          disabled={Boolean(operation)}
          onClick={() => void run("restore")}
        >
          恢复备份
        </button>
      </div>
      {operation && (
        <p role="status">
          {progress
            ? `已处理 ${progress.completed} / ${progress.total} 份 PDF`
            : "正在处理备份…"}
        </p>
      )}
      {message && <p role={failed ? "alert" : "status"}>{message}</p>}
    </section>
  );
}
