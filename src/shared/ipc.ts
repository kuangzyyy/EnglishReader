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
  | "vocabulary_export"
  | "vocabulary_print"
  | "vocabulary_empty"
  | "vocabulary_preview_open"
  | keyof typeof aiErrors
  | "internal";

const aiErrors = {
  ai_config:
    "请检查 AI 服务地址、模型和高级参数。明文 HTTP 仅适用于已允许的本机地址。",
  ai_credentials: "无法访问 Windows 凭据管理器。",
  ai_auth: "API 密钥缺失、无效或无权调用该模型。",
  ai_model: "模型不存在，或该地址未提供 Chat Completions 接口。",
  ai_quota: "服务商额度不足，请检查余额及计费设置。",
  ai_rate: "达到服务商限流，程序将按服务器建议等待后重试。",
  ai_timeout: "请求超时，远端可能已经计费。",
  ai_network: "连接中断或无法建立安全连接，请检查网络和服务地址。",
  ai_tls: "无法验证服务商的 TLS 证书，请检查域名、证书和系统时间。",
  ai_server: "服务商暂时无法处理请求。",
  ai_context: "模型上下文或输出限制过小，请检查高级参数。",
  ai_sensitive: "文档文本包含当前 API 密钥。请移除文档中的密钥后再试。",
  ai_provider: "服务商拒绝了请求，请检查模型及 Chat Completions 兼容性。",
  ai_redirect: "服务地址返回跳转，请直接填写最终的 API 地址。",
  ai_structure: "返回内容不完整或格式不符。已验证的条目会保留。",
  ai_uncertain: "上次发送的请求未确认结果，远端可能已计费。",
  ai_index: "当前版本的文本索引尚未准备就绪。",
  ai_scan: "此 PDF 没有可翻译的英文文本，可预览原始页面。",
  ai_consent: "请重新确认发送范围、模型和预算。",
  ai_budget: "已达到任务的估算预算，等待你决定是否继续。",
  ai_state: "任务状态已变化，请刷新后重试。",
  chat_input: "请填写有效问题。引用数量、长度或页码超出限制。",
  chat_full_index: "全文文本尚未准备好，或此 PDF 没有可提取的文本。",
  chat_full_large: "全文超出可发送的容量。请选择部分原文或调整模型。",
  backup_invalid: "备份文件或 PDF 校验失败。现有数据已保留。",
  backup_version: "此备份的数据库版本与当前应用不兼容。",
  backup_confirm: "请明确确认覆盖范围后再恢复。",
  backup_busy: "请等待文本解析完成，并暂停翻译和伴读后再恢复。",
  demo_missing: "找不到随附的演示 PDF。",
  demo_invalid: "演示 PDF 或预置译文校验失败。",
  chat_missing: "找不到此文档中的对话或消息。",
  chat_busy: "还有回答正在生成，请停止或等待当前请求。",
  chat_context:
    "问题和引用超出模型的上下文限制。请减少引用、关闭补充上下文或调整模型设置。",
  chat_budget: "本次请求可能超出会话预算。可在 AI 服务的高级参数中调整预算。",
  chat_response: "回答中断或响应格式不完整，已收到的内容仍可查看。",
  chat_length: "模型提前结束了输出，请调整问题或模型输出限制后重试。",
  chat_secret: "内容包含当前 API 密钥。请移除密钥后再发送。",
} as const;

export function aiMessage(code: string) {
  return Object.hasOwn(aiErrors, code)
    ? aiErrors[code as keyof typeof aiErrors]
    : "暂时无法完成 AI 操作，请重试。";
}

const errorMessages: Record<AppErrorCode, string> = {
  ...aiErrors,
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
  vocabulary_export: "无法导出生词表，请检查保存位置后重试。",
  vocabulary_print: "无法完成打印或 PDF 保存，请检查打印设置后重试。",
  vocabulary_empty: "所选范围暂无生词。",
  vocabulary_preview_open: "请先关闭已打开的生词表打印预览。",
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
