import { describe, expect, it } from "vitest";
import { AppError, getStorageStatus, toAppError } from "./ipc";

describe("desktop IPC errors", () => {
  it("maps a recognized backend code to Simplified Chinese", () => {
    expect(toAppError({ code: "database_too_new" })).toMatchObject({
      code: "database_too_new",
      message: "本地数据库需要较新版本的软件。",
    });
  });

  it.each([null, "secret error details", { code: "constructor" }])(
    "normalizes unknown errors without exposing their contents",
    (error) => {
      expect(toAppError(error)).toMatchObject({
        code: "internal",
        message: "暂时无法读取本地存储状态，请重试。",
      });
    },
  );

  it("preserves typed frontend errors", () => {
    const error = new AppError("desktop_required");
    expect(toAppError(error)).toBe(error);
  });

  it("reports when no desktop runtime is present", async () => {
    await expect(getStorageStatus()).rejects.toMatchObject({
      code: "desktop_required",
    });
  });
});
