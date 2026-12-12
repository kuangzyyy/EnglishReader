import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnswerMarkdown, mathDelimiters } from "./AnswerMarkdown";

describe("companion answers", () => {
  it("renders KaTeX and GFM locally while discarding raw HTML and remote images", () => {
    const text = [
      "**测试** $x^2$",
      "| 列 | 内容 |\n| --- | --- |\n| A | B |",
      "[链接](javascript:bad()) ![替代文字](https://example.invalid/pixel.png)",
      "<script>globalThis.test = 1</script>",
    ].join("\n\n");
    const html = renderToStaticMarkup(<AnswerMarkdown text={text} />);
    expect(html).toContain("katex");
    expect(html).toContain("<table>");
    expect(html).toContain("替代文字");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("example.invalid");
  });

  it("keeps LaTeX-style delimiters inside code spans and fenced blocks literal", () => {
    const tick = String.fromCharCode(96);
    const fence = tick.repeat(3);
    const sample =
      tick + "\\(literal\\)" + tick + "\n\n" + fence + "\n\\[code\\]\n" + fence;
    expect(mathDelimiters(sample)).toBe(sample);
    expect(mathDelimiters("公式 \\(x^2\\)")).toBe("公式 $x^2$");
  });
});
