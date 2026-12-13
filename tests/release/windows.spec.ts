import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockChat } from "../companion/mock";
import type { Envelope } from "../companion/mock";
import { panel, profile } from "../companion/native";
import {
  ai,
  dbQuery,
  invoke,
  job,
  launch,
  ps,
  restore,
  stop,
} from "../translation/native";
import type { Profile } from "../../src/features/translation/api";
import {
  button,
  chooseSave,
  output as pickerOutput,
  python,
} from "../vocabulary/native";

const output = resolve(
  process.env.ENGLISHREADER_RELEASE_TEST_OUTPUT ?? "test-results/stage9",
);
const title = "The Arrow and the Song";
const hash = "a3d2b0d197173a70b8cba5962f5edc231f43ea3765f08e96ae2ab7b0d09cc67b";
const dialog = (page: Page) => page.getByRole("dialog", { name: "新手引导" });
const combo = (page: Page) => panel(page).getByLabel("引用模式");
const settings = (page: Page) =>
  page.getByRole("link", { name: "软件设置", exact: true });

async function step(page: Page, number: number) {
  await expect(dialog(page)).toContainText(number + " / 15");
}

async function point(page: Page, offset: number) {
  return page
    .locator(".textLayer span")
    .filter({ hasText: "I shot an arrow" })
    .first()
    .evaluate((element, i) => {
      const node = element.firstChild!;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, offset);
}

async function selectOriginal(page: Page) {
  const from = await point(page, 0);
  const to = await point(page, 16);
  await expect
    .poll(() =>
      page.evaluate(
        ({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".textLayer"),
        from,
      ),
    )
    .toBe(true);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toContain("shot an arrow");
  await button(page, "向 AI 提问").click();
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(output, name + ".png") });

test("real desktop tour, cached poem, reference modes, theme and backup", async () => {
  if (!process.env.ENGLISHREADER_EXPECT_TEST_APP_ID)
    throw new Error(
      "Set an isolated Windows application identifier before running this test",
    );
  await mkdir(output, { recursive: true });
  await mkdir(pickerOutput, { recursive: true });
  let app = await launch({ resumeTour: true });
  let page = app.page;
  const baseline = await ai<{ profile: Profile }>(page, "settings");
  const previous = await dbQuery<[[string]]>(
    app.db,
    "SELECT value FROM app_metadata WHERE key='ai_profile'",
  );
  const secret = "local-release-test-" + randomUUID();
  const mock = await mockChat(secret);
  try {
    page.setDefaultTimeout(12_000);
    if (process.env.ENGLISHREADER_EXPECT_WINDOW_DPI) {
      const scale = await ps(
        `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ReleaseDpi { [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h); }'; [ReleaseDpi]::GetDpiForWindow((Get-Process -Id ${app.pid}).MainWindowHandle)`,
      );
      expect(scale.stdout.trim()).toBe(
        process.env.ENGLISHREADER_EXPECT_WINDOW_DPI,
      );
    }
    await invoke(page, "vocabulary_request", {
      request: { action: "set", key: "arrow", display: "arrow", saved: false },
    });
    const ui = await invoke<{ tour: number }>(page, "desktop_preferences", {
      theme: "light",
    });
    if (ui.tour !== 1) {
      if (ui.tour) await button(page, "退出引导").click();
      if (page.url().includes("#reader/"))
        await page.getByRole("link", { name: "返回书架" }).click();
      await settings(page).click();
      await button(page, "重新查看新手引导").click();
    }
    await step(page, 1);
    await shot(page, "tour-welcome");
    await button(page, "下一步").click();
    await step(page, 2);
    await button(page, "上一步").click();
    await step(page, 1);
    await button(page, "下一步").click();
    await expect(dialog(page).getByRole("status")).toHaveCount(0, {
      timeout: 30_000,
    });
    await stop(app);
    app = await launch();
    page = app.page;
    page.setDefaultTimeout(12_000);
    await step(page, 2);
    await expect(dialog(page).getByRole("status")).toHaveCount(0, {
      timeout: 30_000,
    });
    const rows = await dbQuery<[[number, string, string]]>(
      app.db,
      "SELECT id,sha256,local_path FROM documents WHERE title=?",
      [title],
    );
    expect(rows).toHaveLength(1);
    const [id, sha, local] = rows[0];
    expect(sha).toBe(hash);
    expect(
      createHash("sha256")
        .update(await readFile(join(app.root, "documents", local)))
        .digest("hex"),
    ).toBe(hash);
    expect(await job(page, id)).toMatchObject({
      state: "complete",
      readable: true,
    });
    expect(
      await dbQuery(
        app.db,
        "SELECT COUNT(*) FROM translation_batches b JOIN translation_jobs j ON j.id=b.job_id WHERE j.document_id=?",
        [id],
      ),
    ).toEqual([[0]]);
    const batchesBefore = await dbQuery(
      app.db,
      "SELECT COUNT(*) FROM translation_batches",
    );
    const answersBefore = await dbQuery(
      app.db,
      "SELECT COUNT(*) FROM chat_answers",
    );
    const demo = page.locator(`a.book-open[href="#reader/${id}"]`);
    await demo.click();
    await step(page, 3);
    const zoom = page.getByLabel("译文显示方式");
    await expect(zoom).toHaveValue("original");
    const arrow = await point(page, 12);
    await shot(page, "tour-lookup");
    await page.mouse.click(arrow.x, arrow.y);
    await step(page, 4);
    await shot(page, "tour-pronunciation");
    await button(page, "英式发音 arrow").click();
    await step(page, 5);
    await page.mouse.dblclick(arrow.x, arrow.y);
    await step(page, 6);
    await expect(
      page.locator("[data-sentence-translation]").first(),
    ).toContainText("我向空中射出一支箭");
    await shot(page, "tour-sentence");
    await zoom.selectOption("bilingual");
    await step(page, 7);
    await expect(page.getByLabel("中英对照译文")).toBeVisible();
    await shot(page, "tour-bilingual");
    await button(page, "AI 伴读").click();
    await step(page, 8);
    await selectOriginal(page);
    await step(page, 9);
    await expect(combo(page)).toHaveValue("selected");
    await shot(page, "tour-reference");
    await button(page, "下一步").click();
    await step(page, 10);
    const newArrow = await point(page, 12);
    await page.mouse.click(newArrow.x, newArrow.y);
    const star = page
      .locator(".dictionary-popover")
      .getByRole("button", { name: "收藏 arrow", exact: true });
    await star.click();
    await step(page, 11);
    await page.getByRole("link", { name: "返回书架" }).click();
    await page.getByRole("link", { name: "生词本", exact: true }).click();
    await step(page, 12);
    await expect(
      page.getByRole("listitem", { name: "arrow", exact: true }),
    ).toBeVisible();
    await button(page, "下一步").click();
    await step(page, 13);
    await settings(page).click();
    await expect(page.getByLabel("API 服务商")).toBeVisible();
    await button(page, "下一步").click();
    await step(page, 14);
    await button(page, "下一步").click();
    await step(page, 15);
    await button(page, "完成").click();
    await expect(dialog(page)).toHaveCount(0);
    expect(
      await dbQuery(app.db, "SELECT COUNT(*) FROM translation_batches"),
    ).toEqual(batchesBefore);
    expect(await dbQuery(app.db, "SELECT COUNT(*) FROM chat_answers")).toEqual(
      answersBefore,
    );

    await settings(page).click();
    const preset = page.getByLabel("API 服务商");
    for (const [provider, url] of [
      ["OpenAI", "https://api.openai.com/v1"],
      ["DeepSeek", "https://api.deepseek.com/v1"],
      ["通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1"],
      ["硅基流动", "https://api.siliconflow.cn/v1"],
      ["OpenRouter", "https://openrouter.ai/api/v1"],
      ["Ollama", "http://127.0.0.1:11434/v1"],
      ["LM Studio", "http://127.0.0.1:1234/v1"],
    ] as const) {
      await preset.selectOption(provider);
      await expect(page.getByLabel("API Base URL")).toHaveValue(url);
    }
    await preset.selectOption("");
    await expect(page.getByLabel("API Base URL")).toHaveValue("");
    const system = await page.evaluate(
      () => matchMedia("(prefers-color-scheme: dark)").matches,
    );
    await page.getByLabel("主题").selectOption("system");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      system ? "dark" : "light",
    );
    await page.getByLabel("主题").selectOption("dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await ai(page, "save", {
      profile: profile(baseline.profile, mock.baseUrl, "release-local"),
      key: secret,
      delete: false,
    });
    await page.getByRole("link", { name: "本地书架", exact: true }).click();
    await demo.click();
    await expect(
      page
        .locator(".textLayer span")
        .filter({ hasText: "I shot an arrow" })
        .first(),
    ).toBeVisible();
    await shot(page, "reader-dark");
    await button(page, "AI 伴读").click();
    await combo(page).selectOption("none");
    await shot(page, "reference-none");
    async function ask(question: string, total: number) {
      await panel(page).getByLabel("输入问题").fill(question);
      await button(page, "发送").click();
      await expect.poll(() => mock.requests.length).toBe(total);
      await expect(
        panel(page).locator('[data-state="complete"]').last(),
      ).toContainText(question);
      const packet = mock.requests[total - 1]!;
      return {
        packet,
        envelope: JSON.parse(packet.messages.at(-1)!.content) as Envelope,
      };
    }
    expect((await ask("不用文档的测试问题", 1)).envelope.citations).toEqual([]);
    await selectOriginal(page);
    await expect(combo(page)).toHaveValue("selected");
    await shot(page, "reference-selected");
    expect((await ask("引用这一段", 2)).envelope.citations[0]?.text).toContain(
      "shot an arrow",
    );
    await combo(page).selectOption("full");
    await expect(
      panel(page).getByText(/每次发送会附上当前 PDF 的全文/),
    ).toBeVisible();
    await shot(page, "reference-full");
    expect(mock.requests).toHaveLength(2);
    const whole = await ask("请读取全文", 3);
    const full = whole.envelope.citations[0]!.text;
    expect(full).toContain("I shot an arrow into the air");
    expect(full).toContain("from beginning to end");
    const followup = await ask("继续说明全文", 4);
    expect(followup.envelope.citations[0]!.text).toBe(full);
    expect(
      followup.packet.messages.some(({ role }) => role === "assistant"),
    ).toBe(true);
    expect(
      followup.packet.messages.filter(({ content }) =>
        content.includes("I shot an arrow"),
      ).length,
    ).toBe(1);
    await combo(page).selectOption("none");
    const none = await ask("切换后不发送引文", 5);
    expect(
      none.packet.messages.every(
        ({ content }) => !content.includes("I shot an arrow"),
      ),
    ).toBe(true);
    await combo(page).selectOption("full");
    await panel(page).getByLabel("输入问题").fill("请测试全文过长");
    await button(page, "发送").click();
    await expect(
      panel(page).getByText(/当前模型处理不了这么长的内容/),
    ).toBeVisible();
    expect(mock.requests).toHaveLength(6);
    const rejected = mock.requests.at(-1)!;
    const rejectedEnvelope = JSON.parse(
      rejected.messages.at(-1)!.content,
    ) as Envelope;
    expect(rejectedEnvelope.citations[0]?.text).toBe(full);
    expect(rejected).not.toHaveProperty("stream_options");
    expect(rejected).not.toHaveProperty("max_tokens");
    await expect(panel(page).getByText(/Token|预估用量|用量未知/)).toHaveCount(
      0,
    );
    await page.getByRole("link", { name: "返回书架" }).click();
    await settings(page).click();
    const backup = await chooseSave(
      app,
      page,
      "导出备份",
      "candidate.erbackup",
    );
    await expect(page.getByText("备份已保存。")).toBeVisible();
    expect((await readFile(backup)).includes(Buffer.from(secret))).toBe(false);
    await page.getByLabel("主题").selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const picker = join(output, "backup-picker.json");
    await writeFile(picker, JSON.stringify([backup]));
    page.once("dialog", (event) => event.accept());
    await button(page, "恢复备份").click();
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
        picker,
      ],
      { timeout: 20_000 },
    );
    await expect(
      page.getByRole("heading", { name: "本地书架", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await dbQuery(app.db, "PRAGMA integrity_check")).toEqual([["ok"]]);
    expect(await dbQuery(app.db, "PRAGMA foreign_key_check")).toEqual([]);
    expect((await job(page, id))?.readable).toBe(true);
    expect(mock.requests).toHaveLength(6);
    await settings(page).click();
    await button(page, "重新查看新手引导").click();
    await step(page, 1);
    const originalWidth = await page.evaluate(() => innerWidth);
    const window = `(Get-Process -Id ${app.pid}).MainWindowHandle`;
    const resize = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class TourWindow { [DllImport("user32")] public static extern bool SetWindowPos(IntPtr h, IntPtr next, int x, int y, int cx, int cy, uint flags); [DllImport("user32")] public static extern bool ShowWindow(IntPtr h, int command); }';`;
    await ps(
      `${resize} [void][TourWindow]::SetWindowPos(${window}, [IntPtr]::Zero, 0, 0, ${Math.floor(originalWidth * 0.76)}, 760, 0x16)`,
    );
    await expect
      .poll(() => page.evaluate(() => innerWidth))
      .toBeLessThan(originalWidth);
    await expect
      .poll(() =>
        dialog(page).evaluate((node) => {
          const card = node.getBoundingClientRect();
          return (
            card.left >= 0 &&
            card.top >= 0 &&
            card.right <= innerWidth &&
            card.bottom <= innerHeight
          );
        }),
      )
      .toBe(true);
    await shot(page, "tour-narrow");
    await ps(`${resize} [void][TourWindow]::ShowWindow(${window}, 3)`);
    await expect
      .poll(() => page.evaluate(() => innerWidth))
      .toBeGreaterThan(originalWidth);
    await shot(page, "tour-maximized");
    await button(page, "下一步").click();
    await button(page, "跳过此步").click();
    await step(page, 3);
    await button(page, "退出引导").click();
    await expect(dialog(page)).toHaveCount(0);
    expect(
      await dbQuery(app.db, "SELECT COUNT(*) FROM documents WHERE sha256=?", [
        hash,
      ]),
    ).toEqual([[1]]);
  } finally {
    await mock.close();
    await invoke(page, "vocabulary_request", {
      request: { action: "set", key: "arrow", display: "arrow", saved: false },
    }).catch(() => {});
    await restore(app, baseline.profile, previous[0]?.[0], mock.baseUrl).catch(
      () => {},
    );
    await stop(app).catch(() => {});
  }
});
