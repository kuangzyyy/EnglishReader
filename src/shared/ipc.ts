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
  | "internal";

const errorMessages: Record<AppErrorCode, string> = {
  desktop_required: "请在桌面应用中查看本地存储状态。",
  storage_unavailable: "无法创建本地数据目录，请检查目录权限后重试。",
  database_unavailable: "无法打开本地数据库，请重试。",
  database_too_new: "本地数据库需要较新版本的软件。",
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

export async function getStorageStatus(): Promise<StorageStatus> {
  if (!isTauri()) throw new AppError("desktop_required");

  try {
    return await invoke<StorageStatus>("storage_status");
  } catch (error) {
    throw toAppError(error);
  }
}
