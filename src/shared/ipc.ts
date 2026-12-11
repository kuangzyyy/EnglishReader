import { invoke, isTauri } from "@tauri-apps/api/core";

export interface StorageStatus {
  dataDirectory: string;
  schemaVersion: number;
}

export type AppErrorCode =
  | "desktop_required"
  | "storage_unavailable"
  | "database_unavailable"
  | "database_too_new"
  | "storage_in_use"
  | "disk_full"
  | "file_unavailable"
  | "invalid_pdf"
  | "missing_document"
  | "invalid_document"
  | "invalid_word"
  | "dictionary_unavailable"
  | "pronunciation_unavailable"
  | "internal";

const errorMessages: Record<AppErrorCode, string> = {
  desktop_required: "请在桌面应用中查看本地存储状态。",
  storage_unavailable: "无法创建本地数据目录，请检查目录权限后重试。",
  database_unavailable: "无法打开本地数据库，请重试。",
  database_too_new: "本地数据库需要较新版本的软件。",
  storage_in_use: "另一个 EnglishReader 窗口正在使用此书架，请关闭它后重试。",
  disk_full: "磁盘空间不足，无法保存此文件。",
  file_unavailable: "无法读取或保存本地文件，请检查文件和目录权限。",
  invalid_pdf: "这个文件不是有效的 PDF，或文件已损坏。",
  missing_document: "找不到此文档或本地 PDF 副本。",
  invalid_document: "文档数据无效，请检查输入后重试。",
  invalid_word: "请输入英文单词或词组。",
  dictionary_unavailable: "随附的本地词典无法读取。",
  pronunciation_unavailable: "选定口音的离线语音资源无法播放。",
  internal: "暂时无法读取本地存储状态，请重试。",
};

export class AppError extends Error {
  constructor(readonly code: AppErrorCode) {
    super(errorMessages[code]);
    this.name = "AppError";
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (typeof error === "object" && error !== null && "code" in error) {
    if (
      typeof error.code === "string" &&
      Object.hasOwn(errorMessages, error.code)
    ) {
      return new AppError(error.code as AppErrorCode);
    }
  }
  return new AppError("internal");
}

export async function desktopCommand<T>(
  name: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauri()) throw new AppError("desktop_required");

  try {
    return await invoke<T>(name, args);
  } catch (error) {
    throw toAppError(error);
  }
}

export function getStorageStatus(): Promise<StorageStatus> {
  return desktopCommand("storage_status");
}
