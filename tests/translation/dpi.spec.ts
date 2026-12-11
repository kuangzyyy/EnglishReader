import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  importFiles,
  index,
  indexed,
  invoke,
  launch,
  output,
  ps,
  stop,
} from "./native";
import type { PageIndex } from "../../src/features/analysis/types";

test("真实 Windows DPI 下重建索引并比较所有结构和稳定 ID", async () => {
  const expected = Number(process.env.ENGLISHREADER_EXPECT_WINDOW_DPI);
  if (![96, 144].includes(expected))
    throw new Error(
      "Set the Windows display DPI and ENGLISHREADER_EXPECT_WINDOW_DPI to 96 or 144.",
    );
  const app = await launch();
  const ids: number[] = [];
  try {
    const measured = Number(
      (
        await ps(
          `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class NativeDpi { [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h); }'; [NativeDpi]::GetDpiForWindow((Get-Process -Id ${app.pid}).MainWindowHandle)`,
        )
      ).stdout.trim(),
    );
    expect(measured).toBe(expected);
    expect(await app.page.evaluate(() => devicePixelRatio)).toBe(expected / 96);
    const files = [
      ".tmp/pdf-stage2/analysis-layout.pdf",
      ".tmp/pdf-stage2/references/acl-2024.pdf",
      ".tmp/stage3/dense-multi-news.pdf",
    ];
    ids.push(
      ...(await importFiles(
        app,
        files.map((file) => resolve(file)),
      )),
    );
    const results = [];
    for (const [position, id] of ids.entries()) {
      const status = await indexed(app.page, id);
      const paragraphs = new Map<string, PageIndex["paragraphs"][number]>();
      for (let start = 1; start <= status.pages; start += 3) {
        const block = await index(
          app.page,
          id,
          start,
          Math.min(start + 2, status.pages),
        );
        for (const paragraph of block.paragraphs)
          paragraphs.set(paragraph.id, paragraph);
      }
      const digest = createHash("sha256");
      for (const paragraph of paragraphs.values()) {
        const { id, text, kind, pageFrom, pageTo, source, sentences, words } =
          paragraph;
        digest.update(
          JSON.stringify({
            id,
            text,
            kind,
            pageFrom,
            pageTo,
            source,
            sentences,
            words,
          }),
        );
      }
      const report = {
        file: files[position],
        pages: status.pages,
        characters: status.characters,
        paragraphs: status.paragraphs,
        sentences: status.sentences,
        words: status.words,
        digest: digest.digest("hex"),
      };
      expect(paragraphs.size).toBe(status.paragraphs);
      results.push(report);
    }
    await writeFile(
      join(output, `dpi-${expected}.json`),
      JSON.stringify(results, null, 2),
    );
    if (expected === 144)
      expect(results).toEqual(
        JSON.parse(await readFile(join(output, "dpi-96.json"), "utf8")),
      );
  } finally {
    for (const id of ids)
      await invoke(app.page, "delete_document", { id }).catch(() => {});
    await stop(app);
  }
});
