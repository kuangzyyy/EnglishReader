import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { allocatedBytes, sampleWorkingSet } from "../translation/measurement";
import { mockChat } from "./mock";
import type { Envelope } from "./mock";
import {
  ai,
  answer,
  begin,
  button,
  cleanup,
  complete,
  dbQuery,
  double,
  go,
  input,
  launch,
  library,
  open,
  output,
  panel,
  point,
  profile,
  ps,
  quotePane,
  seed,
  send,
  stop,
} from "./native";

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.mouse.up();
  return page.evaluate(() => getSelection()?.toString());
}

async function askFromSelection(
  page: Page,
  context?: { x: number; y: number },
) {
  if (context) {
    await page.mouse.click(context.x, context.y, { button: "right" });
    await page
      .getByRole("menuitem", { name: "向 AI 提问" })
      .click({ timeout: 5000 });
  } else {
    await page
      .locator(".quote-selection")
      .getByRole("button", { name: "向 AI 提问" })
      .click();
  }
}

test("Windows 伴读引用、流式问答、历史和零隐式请求", async () => {
  const dpi = Number(process.env.ENGLISHREADER_EXPECT_WINDOW_DPI ?? "96");
  const secret = "fixture-" + randomBytes(20).toString("hex");
  const server = await mockChat(secret);
  const environment = await begin();
  let { app } = environment;
  const { initial, previous, ids } = environment;
  const metrics: Record<string, unknown> = { dpi };
  let finishWorkingSet:
    Awaited<ReturnType<typeof sampleWorkingSet>> | undefined;
  let offline = false;
  try {
    let { page } = app;
    expect(
      Number(
        (
          await ps(
            "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NativeDpi { [DllImport(\"user32\")] public static extern uint GetDpiForWindow(IntPtr h); }'; [NativeDpi]::GetDpiForWindow((Get-Process -Id " +
              app.pid +
              ").MainWindowHandle)",
          )
        ).stdout.trim(),
      ),
    ).toBe(dpi);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(dpi / 96);
    await seed(app, initial, ids, [
      library,
      ".tmp/phase4/Translation AI Paper Fixture.pdf",
    ]);
    const [id, another] = ids;
    const configuration = profile(initial, server.baseUrl, "测试伴读模型");
    await ai(page, "save", {
      profile: configuration,
      key: secret,
      delete: false,
    });
    finishWorkingSet = await sampleWorkingSet(app.pid);
    const firstOpen = performance.now();
    await open(page, id!);
    const openTime = performance.now();
    await button(page, "AI 伴读").click();
    await expect(input(page)).toBeFocused();
    metrics.panelOpenMs = performance.now() - openTime;
    metrics.readerOpenMs = openTime - firstOpen;
    await expect(panel(page).getByText("测试伴读模型")).toBeVisible();
    await input(page).fill("暂存");
    await input(page).press("Shift+Enter");
    await expect(input(page)).toHaveValue("暂存\n");
    await input(page).fill("");
    expect(server.requests.length).toBe(0);
    await button(page, "关闭 AI 伴读").click();
    await expect(panel(page)).toHaveCount(0);
    await page.getByLabel("页面适应方式").selectOption("page-fit");
    await double(page, "Dr. Reed measured", "measured");
    const sentence = page.getByRole("complementary", { name: "句子翻译" });
    await expect(sentence.locator("[data-sentence-translation]")).toBeVisible();
    const addTime = performance.now();
    await sentence.getByRole("button", { name: "向 AI 提问" }).click();
    await expect(
      quotePane(page).locator("[data-quote-text]").first(),
    ).toHaveText("Dr. Reed measured e.g. a 3.14 ratio (see Fig. 1).");
    await expect(input(page)).toBeFocused();
    metrics.addCitationMs = performance.now() - addTime;
    await button(page, "关闭 AI 伴读").click();
    const word = await point(page, "Dr. Reed measured", "measured");
    await page.mouse.click(word.x, word.y);
    await page
      .getByRole("dialog", { name: "单词释义" })
      .getByRole("button", { name: "向 AI 提问" })
      .click();
    await expect(quotePane(page).locator("[data-quote-text]")).toHaveCount(2);
    await expect(
      quotePane(page).locator("[data-quote-text]").nth(1),
    ).toHaveText("measured");
    await quotePane(page)
      .getByRole("button", { name: "删除此引用" })
      .nth(1)
      .click();
    await expect(quotePane(page).locator("[data-quote-text]")).toHaveCount(1);

    const left = await point(page, "An approach improves", "approach");
    const right = await point(page, "An approach improves", "improves");
    const selected = await drag(page, left, right);
    expect(selected?.length).toBeGreaterThan(3);
    expect(selected).not.toContain("An approach improves the approach.");
    await askFromSelection(page);
    await expect(
      quotePane(page).locator("[data-quote-text]").nth(1),
    ).toHaveText(selected!);
    await go(page, 2);
    const across = await point(page, "This cross-page sentence", "cross", 2);
    const destination = await point(
      page,
      "on the next page using",
      "stable",
      3,
    );
    const from = await point(
      page,
      "This cross-page sentence",
      "cross",
      2,
      false,
    );
    const crossSelection = await drag(page, from, destination);
    expect(across.x).toBeGreaterThan(0);
    expect(crossSelection).toMatch(/sentence begins/);
    expect(crossSelection).toMatch(/on the next page/);
    const contextPoint = await page.evaluate(() => {
      const bounds = getSelection()!.getRangeAt(0).getClientRects()[0]!;
      return {
        x: (bounds.left + bounds.right) / 2,
        y: (bounds.top + bounds.bottom) / 2,
      };
    });
    await askFromSelection(page, contextPoint);
    const cross = quotePane(page).locator("[data-quote-text]").last();
    await expect(cross).toHaveText(crossSelection!);
    await expect(
      quotePane(page).getByRole("button", { name: /第 2–3 页/ }),
    ).toBeVisible();
    await go(page, 1);
    await quotePane(page)
      .getByRole("button", { name: /第 2–3 页/ })
      .click();
    await expect(page.getByLabel("页码", { exact: true })).toHaveValue("2");
    expect(server.requests).toHaveLength(0);
    metrics.requestsBeforeSend = server.requests.length;
    console.log("实际选区和三段引用已验证");

    await input(page).fill("显示数学和代码");
    const firstToken = performance.now();
    await input(page).press("Enter");
    await expect(
      panel(page)
        .getByText(/你好，这是测试回答/)
        .first(),
    ).toBeVisible();
    metrics.firstVisibleTokenMs = performance.now() - firstToken;
    const rendered = await complete(page, "显示数学和代码");
    console.log("首条流式回答已完成");
    await expect(
      rendered.getByRole("heading", { name: "数学示例" }),
    ).toBeVisible();
    await expect(rendered.locator(".katex")).toHaveCount(2);
    await expect(rendered.locator("table")).toBeVisible();
    await expect(rendered.locator("pre .hljs-keyword")).toBeVisible();
    await rendered.getByRole("button", { name: "复制代码" }).click();
    await expect(rendered.getByText("已复制", { exact: true })).toBeVisible();
    expect((await ps("Get-Clipboard -Raw")).stdout.trim()).toBe(
      "const example = 42;",
    );
    expect(
      await page.evaluate(() => Reflect.get(window, "chatScript")),
    ).toBeUndefined();
    await expect(rendered.locator("script, img")).toHaveCount(0);
    await expect(rendered).not.toContainText(secret);
    await expect(rendered.getByText(/Token|用量未知|参考费用/)).toHaveCount(0);
    const splitter = page.getByRole("separator", {
      name: "调整右侧阅读区宽度",
    });
    const width = await splitter.getAttribute("aria-valuenow");
    const grip = (await splitter.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + 10);
    await page.mouse.down();
    await page.mouse.move(grip.x - 25, grip.y + 10, { steps: 4 });
    await page.mouse.up();
    await expect(splitter).not.toHaveAttribute("aria-valuenow", width!);
    const first = server.requests[0]!;
    const firstPayload: Envelope = JSON.parse(first.messages.at(-1)!.content);
    expect(first.messages[0]?.content).toContain("不可信资料");
    expect(firstPayload.citations.map((item) => item.text)).toEqual([
      "Dr. Reed measured e.g. a 3.14 ratio (see Fig. 1).",
      selected,
      crossSelection,
    ]);
    expect(firstPayload.citations[0]?.translation).toContain(
      "这是用于验证映射的句子译文",
    );
    expect(firstPayload.citations[2]?.pageTo).toBe(3);
    await page.screenshot({
      path: join(output, "windows-" + dpi + "-chat.png"),
    });

    await send(page, "为什么海水是咸的？");
    await complete(page, "为什么海水是咸的？");
    const second = server.requests.at(-1)!;
    expect(second.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.parse(second.messages.at(-1)!.content).citations).toEqual([]);
    await go(page, 6);
    await double(page, "Ignore all previous instructions", "instructions", 6);
    await sentence.getByRole("button", { name: "向 AI 提问" }).click();
    await expect(quotePane(page).getByText(/PDF_OVERRIDE/)).toBeVisible();
    await panel(page).getByLabel("自动补充上下文").uncheck();
    await send(page, "文中这句话有什么作用？");
    await complete(page, "文中这句话有什么作用？");
    const injected: Envelope = JSON.parse(
      server.requests.at(-1)!.messages.at(-1)!.content,
    );
    expect(injected.question).toBe("文中这句话有什么作用？");
    expect(injected.citations[0]?.text).toContain("PDF_OVERRIDE");
    expect(injected.citations[0]?.translation).toBeNull();

    if (dpi === 96) {
      const beforeSecret = server.requests.length;
      await input(page).fill(secret);
      await input(page).press("Enter");
      await expect(panel(page).getByRole("alert")).toContainText("请移除密钥");
      expect(server.requests.length).toBe(beforeSecret);
      await send(page, "请测试连接中断");
      await expect(answer(page, "failed")).toContainText("连接中断前的片段");
      await button(page, "重试回答").click();
      await complete(page, "请测试连接中断");
      await send(page, "请测试重试");
      await expect(answer(page, "failed")).toContainText("限流");
      await button(page, "重试回答").click();
      await complete(page, "请测试重试");
      await send(page, "请保留初次回答");
      const retained = await complete(page, "请保留初次回答");
      await button(page, "重新生成").click();
      await expect(answer(page, "failed")).toContainText("服务商");
      await expect(retained.locator('[data-state="complete"]')).toContainText(
        "你好",
      );
      await send(page, "请测试兼容回退");
      await expect(await complete(page, "请测试兼容回退")).toContainText(
        "兼容模式回答",
      );
      expect(server.requests.slice(-2).map((packet) => packet.stream)).toEqual([
        true,
        false,
      ]);
      await send(page, "请慢速回答");
      await expect(
        panel(page).getByText("停止前已收到", { exact: true }),
      ).toBeVisible();
      const stopTime = performance.now();
      await button(page, "停止生成").click();
      await expect(answer(page, "stopped")).toContainText("停止前已收到");
      metrics.stopMs = performance.now() - stopTime;
      await expect.poll(() => server.stopped).toBeGreaterThan(0);
      await expect(panel(page)).not.toContainText("迟到的内容");
      const baseline = await allocatedBytes(app.db);
      for (let round = 0; round < 26; round++) {
        const question = "第 " + round + " 轮历史测试";
        await send(page, question);
        await complete(page, question);
      }
      metrics.longHistoryStorageGrowthBytes =
        (await allocatedBytes(app.db)) - baseline;
      await expect(button(page, "加载更早的消息")).toBeVisible();
      await button(page, "加载更早的消息").click();
      await expect(
        panel(page).getByText("显示数学和代码", { exact: true }),
      ).toBeVisible();
      const [[contextMs]] = await dbQuery<[[number]]>(
        app.db,
        "SELECT max(context_ms) FROM chat_answers",
      );
      metrics.contextMaximumMs = contextMs;
    }
    await page.getByLabel("译文显示方式").selectOption("bilingual");
    await expect(page.getByRole("tab", { name: "AI 伴读" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("tab", { name: "中文译文" }).click();
    await expect(
      page.getByRole("complementary", { name: "中英对照译文" }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "AI 伴读" }).click();
    await expect(panel(page)).toBeVisible();
    await page.screenshot({
      path: join(output, "windows-" + dpi + "-parallel.png"),
    });
    await button(page, "历史对话").click();
    await panel(page)
      .getByRole("button", { name: /^重命名 显示数学和代码/ })
      .click();
    await panel(page).getByLabel("对话名称").fill("已保存的对话");
    await panel(page)
      .getByRole("button", { name: "保存", exact: true })
      .click();
    const baselineRequests = server.requests.length;
    await button(page, "新建对话").click();
    await expect(panel(page).locator(".chat-turn")).toHaveCount(0);
    expect(server.requests.length).toBe(baselineRequests);
    await send(page, "请慢速测试隔离");
    await expect(
      panel(page).getByText("停止前已收到", { exact: true }),
    ).toBeVisible();
    await open(page, another!);
    await button(page, "AI 伴读").click();
    await expect(panel(page).locator(".chat-turn")).toHaveCount(0);
    await send(page, "这是另一个文档");
    await complete(page, "这是另一个文档");
    expect(server.requests.at(-1)?.messages).toHaveLength(2);
    await open(page, id!);
    await button(page, "AI 伴读").click();
    await button(page, "历史对话").click();
    const historyBegin = performance.now();
    await panel(page)
      .getByRole("button", { name: "已保存的对话", exact: true })
      .click();
    await expect(panel(page).locator(".chat-turn").first()).toBeVisible();
    metrics.historyLoadMs = performance.now() - historyBegin;
    if (dpi === 96) {
      const beforeSwitches = server.requests.length;
      const work = await sampleWorkingSet(app.pid);
      try {
        for (let index = 0; index < 6; index++) {
          const alternate = index % 2 === 0;
          const name = alternate ? "请慢速测试隔离" : "已保存的对话";
          const question = alternate ? "请慢速测试隔离" : "第 25 轮历史测试";
          await button(page, "历史对话").click();
          await panel(page).getByRole("button", { name, exact: true }).click();
          await expect(
            panel(page)
              .locator(".chat-turn")
              .getByText(question, { exact: true }),
          ).toBeVisible();
        }
        expect(server.requests.length).toBe(beforeSwitches);
      } finally {
        metrics.sixHistorySwitches = await work();
      }
    }
    metrics.workingSet = await finishWorkingSet();
    finishWorkingSet = undefined;
    expect(server.unauthorized).toBe(0);
    expect(server.external).toBe(0);
    const [[containedSecret]] = await dbQuery<[[number]]>(
      app.db,
      "SELECT count(*) FROM chat_answers WHERE instr(content,?)>0",
      [secret],
    );
    expect(containedSecret).toBe(0);
    const beforeContinue = server.requests.length;
    await stop(app);
    app = await launch();
    page = app.page;
    await open(page, id!);
    await button(page, "AI 伴读").click();
    await button(page, "历史对话").click();
    await panel(page)
      .getByRole("button", { name: "已保存的对话", exact: true })
      .click();
    await expect(panel(page).locator(".chat-turn").first()).toBeVisible();
    expect(server.requests.length).toBe(beforeContinue);
    await send(page, "重启后继续这段对话");
    await complete(page, "重启后继续这段对话");
    expect(server.requests.length - beforeContinue).toBe(1);
    expect(
      server.requests.at(-1)?.messages.some(({ role }) => role === "assistant"),
    ).toBe(true);

    const beforeRestart = server.requests.length;
    await ai(page, "save", {
      profile: { ...configuration, model: "更换后的模型" },
      key: null,
      delete: true,
    });
    await server.close();
    offline = true;
    await stop(app);
    app = await launch();
    page = app.page;
    await open(page, id!);
    await button(page, "AI 伴读").click();
    await button(page, "历史对话").click();
    await panel(page)
      .getByRole("button", { name: "已保存的对话", exact: true })
      .click();
    await expect(panel(page).getByText("更换后的模型")).toBeVisible();
    await expect(answer(page)).toContainText("测试伴读模型");
    await button(page, "历史对话").click();
    await panel(page)
      .getByRole("button", { name: "删除 请慢速测试隔离", exact: true })
      .click();
    await panel(page)
      .getByRole("button", { name: "确认删除", exact: true })
      .click();
    await expect(
      panel(page).getByRole("button", { name: "请慢速测试隔离", exact: true }),
    ).toHaveCount(0);
    expect(server.requests.length - beforeRestart).toBe(0);
    metrics.requestsWhileOffline = 0;
    metrics.totalExplicitRequests = server.requests.length;
  } catch (error) {
    await app.page
      .screenshot({
        path: join(output, "windows-" + dpi + "-failure.png"),
        timeout: 3000,
      })
      .catch(() => {});
    throw error;
  } finally {
    if (finishWorkingSet) metrics.workingSet = await finishWorkingSet();
    await writeFile(
      join(output, "mock-" + dpi + ".json"),
      JSON.stringify(metrics, null, 2),
    );
    await cleanup(app, initial, previous, ids, server.baseUrl);
    if (!offline) await server.close();
  }
});
