import { memo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";
import "highlight.js/styles/github.css";

type TextTree = { value?: string; children?: TextTree[] };

function codeText(node?: TextTree): string {
  return node?.value ?? node?.children?.map(codeText).join("") ?? "";
}

export function mathDelimiters(markdown: string) {
  return markdown.replace(
    /\x60{3,}[\s\S]*?(?:\x60{3,}|$)|~{3,}[\s\S]*?(?:~{3,}|$)|\x60+[^ \x60\n][^\x60\n]*\x60+|\\\(([^\n]*?)\\\)|\\\[([\s\S]*?)\\\]/g,
    (part, inline: string | undefined, display: string | undefined) => {
      if (inline !== undefined) return "$" + inline + "$";
      if (display !== undefined)
        return "\n\n$$\n" + display.trim() + "\n$$\n\n";
      return part;
    },
  );
}

export function CopyText({ text, label }: { text: string; label: string }) {
  const [outcome, setOutcome] = useState("");
  return (
    <span className="chat-copy">
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setOutcome("已复制"),
            () => setOutcome("复制失败"),
          )
        }
      >
        {label}
      </button>
      {outcome && <small role="status">{outcome}</small>}
    </span>
  );
}

export const AnswerMarkdown = memo(function AnswerMarkdown({
  text,
}: {
  text: string;
}) {
  return (
    <div className="chat-markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          [rehypeKatex, { trust: false, maxExpand: 1000, maxSize: 16 }],
          [rehypeHighlight, { detect: false }],
        ]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => (alt ? <span>{alt}</span> : null),
          input: ({ checked }) => (
            <input type="checkbox" disabled checked={checked ?? false} />
          ),
          pre: ({ node, children }) => (
            <div className="chat-code">
              <CopyText label="复制代码" text={codeText(node)} />
              <pre>{children}</pre>
            </div>
          ),
        }}
      >
        {mathDelimiters(text)}
      </Markdown>
    </div>
  );
});
