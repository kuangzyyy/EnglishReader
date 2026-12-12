import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { mockChat } from "../companion/mock";
import {
  ai,
  begin,
  button,
  cleanup,
  complete,
  input,
  library,
  open,
  profile,
  seed,
} from "../companion/native";
import { index } from "../translation/native";
import { processTree } from "./processes";

const output = resolve("test-results/phase-8");

function estimate(messages: { content: string }[]) {
  let bytes = 0;
  for (const message of messages)
    bytes += Buffer.byteLength(message.content, "utf8") + 36;
  return Math.ceil(bytes / 4);
}

test("100 Windows companion turns, context comparison, and major-window captures", async () => {
  test.setTimeout(600_000);
  await mkdir(output, { recursive: true });
  const { app, initial, previous, ids } = await begin();
  const { page } = app;
  const key = "fixture-" + randomBytes(24).toString("hex");
  const mock = await mockChat(key);
  let activeBase = "";
  try {
    await seed(app, initial, ids, [library]);
    const id = ids[0]!;
    const content = (await index(page, id, 1, 6)).paragraphs
      .map((paragraph) => paragraph.text)
      .join("\n");
    await ai(page, "save", {
      profile: profile(initial, mock.baseUrl, "stage-eight-context-test"),
      key,
      delete: false,
    });
    activeBase = mock.baseUrl;
    await page.getByRole("link", { name: "本地书架", exact: true }).click();
    await page.screenshot({ path: join(output, "library.png") });
    await page.getByRole("link", { name: "软件设置", exact: true }).click();
    await page.screenshot({ path: join(output, "settings.png") });
    await open(page, id);
    await page.locator(".pdfViewer canvas").first().waitFor();
    const start = await processTree(app.pid);
    await page.screenshot({ path: join(output, "reader.png") });
    const mode = page.getByRole("combobox", { name: "译文显示方式" });
    await mode.selectOption("bilingual");
    await expect(
      page.getByRole("complementary", { name: "中英对照译文" }),
    ).toBeVisible();
    await page.screenshot({ path: join(output, "bilingual.png") });
    await mode.selectOption("original");
    await button(page, "查词典").click();
    await page.getByLabel("词典搜索").fill("pronunciation");
    await page.getByRole("button", { name: "查询", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "查词典" })).toHaveAttribute(
      "data-query-ms",
      /[\d.]+/,
    );
    await page.screenshot({ path: join(output, "dictionary.png") });
    await page.keyboard.press("Escape");
    await button(page, "AI 伴读").click();
    expect(mock.requests).toHaveLength(0);
    const turns: {
      input: number;
      fullText: number;
      fullHistory: number;
      replies: number;
    }[] = [];
    const fullHistory: { content: string }[] = [];
    for (let i = 1; i <= 100; i++) {
      const question = `第 ${i} 轮。根据前面的讨论，继续解释测量结果的误差来源、步骤和可验证边界。`;
      await input(page).fill(question);
      await input(page).press("Enter");
      const reply = await complete(page, question);
      const actual = mock.requests.at(-1)!;
      const current = actual.messages.at(-1)!;
      const system = actual.messages[0]!;
      const replyText = (await reply.innerText()).trim();
      turns.push({
        input: estimate(actual.messages),
        fullText: estimate([...actual.messages, { content }]),
        fullHistory: estimate([system, ...fullHistory, current]),
        replies: actual.messages.length,
      });
      fullHistory.push(current, { content: replyText });
    }
    const end = await processTree(app.pid);
    expect(mock.requests).toHaveLength(100);
    expect(mock.external + mock.unauthorized).toBe(0);
    expect(turns[99]!.replies).toBeLessThan(100);
    await page.screenshot({ path: join(output, "companion.png") });
    await writeFile(
      join(output, "companion-100-turns.json"),
      JSON.stringify(
        {
          metric:
            "estimated UTF-8 bytes / 4 plus message overhead; Mock output, no quality rating",
          checkpoints: [10, 50, 100].map((n) => ({
            n,
            totals: turns.slice(0, n).reduce(
              (sum, row) => ({
                input: sum.input + row.input,
                fullText: sum.fullText + row.fullText,
                fullHistory: sum.fullHistory + row.fullHistory,
              }),
              { input: 0, fullText: 0, fullHistory: 0 },
            ),
          })),
          turns,
          start,
          end,
        },
        null,
        2,
      ),
    );
  } finally {
    await mock.close();
    await cleanup(app, initial, previous, ids, activeBase);
  }
});
