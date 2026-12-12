import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Profile } from "../../src/features/translation/api";
import { startMock } from "../translation/mock";
import {
  ai,
  dbQuery,
  enqueue,
  importFiles,
  indexed,
  invoke,
  launch,
  ps,
  restore,
  state,
  stop,
} from "../translation/native";

export { ai, dbQuery, invoke, launch, ps, stop };
export type { App } from "../translation/native";
import type { App } from "../translation/native";

export const output = resolve("test-results/phase-6");
export const library = ".tmp/phase6/companion-layout.pdf";
export const panel = (page: Page) =>
  page.getByRole("complementary", { name: "AI 伴读", exact: true });
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const input = (page: Page) => panel(page).getByLabel("输入问题");
export const pdf = (page: Page) => page.getByLabel("阅读区域", { exact: true });
export const quotePane = (page: Page) =>
  panel(page).getByRole("region", { name: "当前引用" });
export const answer = (page: Page, state = "complete") =>
  panel(page)
    .locator('[data-answer-id][data-state="' + state + '"]')
    .last();

export function profile(
  base: Profile,
  baseUrl: string,
  model: string,
): Profile {
  return {
    ...base,
    baseUrl,
    model,
    localHttp: true,
    parallel: 3,
    timeoutSeconds: 30,
    retries: 2,
    contextTokens: 16384,
    outputTokens: 2048,
    jsonMode: false,
    jsonSchema: false,
    disableThinking: false,
    inputPrice: 1,
    outputPrice: 2,
  };
}

export async function begin() {
  await mkdir(output, { recursive: true });
  const app = await launch();
  app.page.setDefaultTimeout(9000);
  const { profile: initial } = await ai<{ profile: Profile }>(
    app.page,
    "settings",
  );
  const previous = await dbQuery<[[string]]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  return { app, initial, previous: previous[0]?.[0], ids: [] as number[] };
}

export async function cleanup(
  app: App,
  initial: Profile,
  previous: string | undefined,
  ids: number[],
  base: string,
) {
  for (const id of ids)
    await invoke(app.page, "delete_document", { id }).catch(() => {});
  await restore(app, initial, previous, base).catch(() => {});
  await stop(app).catch(() => {});
}

export async function seed(
  app: App,
  initial: Profile,
  ids: number[],
  files: string[],
) {
  const mock = await startMock("");
  mock.options.requireKey = false;
  try {
    await ai(app.page, "save", {
      profile: profile(initial, mock.baseUrl, "companion-translation-fixture"),
      key: null,
      delete: false,
    });
    ids.push(
      ...(await importFiles(
        app,
        files.map((file) => resolve(file)),
      )),
    );
    await Promise.all(ids.map((id) => indexed(app.page, id)));
    await Promise.all(ids.map((id) => enqueue(app.page, id)));
    await Promise.all(ids.map((id) => state(app.page, id, "complete", 90_000)));
  } finally {
    await mock.close();
  }
}

export async function open(page: Page, id: number) {
  await page.goto("http://tauri.localhost/#reader/" + id);
  await expect(button(page, "AI 伴读")).toBeEnabled();
}

export async function go(page: Page, number: number) {
  const field = page.getByLabel("页码", { exact: true });
  await field.fill(String(number));
  await field.press("Enter");
  await expect(field).toHaveValue(String(number));
  await expect(
    pdf(page)
      .locator('[data-page-number="' + number + '"] .textLayer')
      .first(),
  ).toBeAttached();
}

export async function point(
  page: Page,
  line: string,
  word: string,
  number = 1,
  scroll = true,
) {
  const span = pdf(page)
    .locator(
      '[data-page-number="' +
        number +
        '"] .textLayer span[role="presentation"]',
    )
    .filter({ hasText: line })
    .first();
  if (scroll) await span.scrollIntoViewIfNeeded();
  return span.evaluate((node, term) => {
    const offset = node.textContent!.indexOf(term);
    if (offset < 0) throw new Error("No PDF word " + term);
    const range = document.createRange();
    range.setStart(node.firstChild!, offset);
    range.setEnd(node.firstChild!, offset + term.length);
    const box = range.getBoundingClientRect();
    return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  }, word);
}

export async function double(
  page: Page,
  line: string,
  word: string,
  number = 1,
) {
  const mark = await point(page, line, word, number);
  await page.mouse.dblclick(mark.x, mark.y);
}

export async function send(page: Page, question: string) {
  await input(page).fill(question);
  await input(page).press("Enter");
  await expect(
    panel(page).getByText(question, { exact: true }).last(),
  ).toBeVisible();
}

export async function complete(page: Page, question: string) {
  const turn = panel(page)
    .locator(".chat-turn")
    .filter({ has: page.getByText(question, { exact: true }) })
    .last();
  await expect(turn.locator('[data-state="complete"]').last()).toBeVisible({
    timeout: 90_000,
  });
  return turn;
}
