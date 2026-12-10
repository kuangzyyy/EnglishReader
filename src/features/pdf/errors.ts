import { AppError, toAppError } from "../../shared/ipc";

export function pdfErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "PasswordException")
      return "此 PDF 需要密码，请先在其他工具中解密再导入。";
    if (error.name === "InvalidPDFException" || error.name === "FormatError") {
      return "这个文件不是有效的 PDF，或文件已损坏。";
    }
    if (error instanceof AppError) return error.message;
    return "无法打开 PDF，文件可能已损坏或无法读取。";
  }
  return toAppError(error).message;
}
