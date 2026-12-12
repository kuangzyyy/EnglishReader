import { execFile, spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { invoke } from "../translation/native";
import type { App } from "../translation/native";

export const output = resolve(
  process.env.ENGLISHREADER_VOCABULARY_TEST_OUTPUT ?? "test-results/phase-7",
);
export const python = promisify(execFile);
export const pythonEnv = {
  ...process.env,
  PYTHONIOENCODING: "utf-8",
  PYTHONPATH: resolve(".tmp/pdf-test-tools"),
};
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const request = <T>(page: Page, action: string, args = {}) =>
  invoke<T>(page, "vocabulary_request", { request: { action, ...args } });
export const vocabularyPage = (page: Page) =>
  page.getByRole("link", { name: "生词本", exact: true }).click();
export const word = (page: Page, name: string) =>
  page.getByRole("listitem", { name, exact: true });

export async function chooseSave(
  app: App,
  page: Page,
  label: string,
  filename: string,
) {
  const target = join(output, filename);
  await rm(target, { force: true });
  const input = join(output, "save-picker.json");
  await writeFile(input, JSON.stringify([target]));
  await button(page, label).click();
  await python(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/windows/native-picker.ps1"),
      "-AppProcessId",
      String(app.pid),
      "-FileList",
      input,
      "-Save",
    ],
    { timeout: 20_000 },
  );
  return target;
}

export async function save(
  app: App,
  page: Page,
  label: string,
  filename: string,
) {
  const target = await chooseSave(app, page, label, filename);
  await expect(
    page.getByText(
      filename.endsWith(".pdf") ? "PDF 已保存。" : "生词表已保存。",
      { exact: true },
    ),
  ).toBeVisible({ timeout: 270_000 });
  return target;
}

export async function preview(app: App) {
  const opened = app.browser.contexts()[0]!.waitForEvent("page");
  await button(app.page, "打开打印预览").click();
  const page = await opened;
  await expect(
    page.getByRole("heading", { name: "生词表", exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  return page;
}

export async function closePreview(app: App, page: Page) {
  await nativePrintWindow(app, false);
  await expect.poll(() => page.isClosed()).toBe(true);
  await expect(
    app.page.getByRole("heading", { name: "生词本", exact: true }),
  ).toBeVisible();
}

export async function nativePrintWindow(app: App, system: boolean) {
  const result = await python(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("tests/vocabulary/windows-print.ps1"),
      "-AppProcessId",
      String(app.pid),
      ...(system
        ? ["-SystemDialog", "-Screenshot", join(output, "windows-print.png")]
        : []),
    ],
    { timeout: 24_000 },
  );
  return result.stdout.trim();
}

export function capture(label: string) {
  const audio = spawn(
    "python",
    [resolve("tests/dictionary/loopback.py"), join(output, label + ".wav")],
    {
      env: {
        ...pythonEnv,
        PYTHONPATH: resolve(".tmp/stage3/audio-test-tools"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  const complete = new Promise<{
    peak: number;
    rms: number;
    sha256: string;
    frames: number;
  }>((resolve, reject) => {
    audio.once("error", reject);
    audio.once("close", (code) => {
      if (code) reject(new Error(stderr));
      else resolve(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!));
    });
  });
  const ready = new Promise<void>((resolve, reject) => {
    audio.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.startsWith("ready")) resolve();
    });
    audio.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    void complete.catch(reject);
  });
  return { ready, complete };
}
