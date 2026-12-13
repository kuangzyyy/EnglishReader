import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import type { Citation } from "../../src/features/companion/api";

export type Envelope = { question: string; citations: Citation[] };
export type Packet = {
  model: string;
  stream: boolean;
  messages: { role: string; content: string }[];
};

export async function mockChat(secret: string) {
  const requests: Packet[] = [];
  let stopped = 0;
  let unauthorized = 0;
  let external = 0;
  const server = createServer(async (request, reply) => {
    if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
      external++;
      reply.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== "Bearer " + secret) {
      unauthorized++;
      reply.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const part of request) chunks.push(part as Buffer);
    const packet: Packet = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push(packet);
    const user: Envelope = JSON.parse(packet.messages.at(-1)!.content);
    const prior = requests.filter(
      (item) =>
        (JSON.parse(item.messages.at(-1)!.content) as Envelope).question ===
        user.question,
    ).length;
    const json = (status: number, data: unknown) =>
      reply
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(data));
    if (user.question === "请测试全文过长") {
      json(400, { error: { code: "context_length_exceeded" } });
      return;
    }
    if (user.question === "请测试重试" && prior === 1) {
      json(429, { error: { code: "rate_limit_exceeded" } });
      return;
    }
    if (user.question === "请保留初次回答" && prior > 1) {
      json(502, { error: { code: "unavailable" } });
      return;
    }
    if (user.question === "请测试兼容回退" && packet.stream) {
      json(400, {
        error: { param: "stream", message: "Streaming is not supported" },
      });
      return;
    }
    if (!packet.stream) {
      json(200, {
        choices: [
          { message: { content: "兼容模式回答" }, finish_reason: "stop" },
        ],
      });
      return;
    }
    reply.writeHead(200, {
      "Content-Type": "text/event-stream;charset=utf-8",
      "Cache-Control": "no-cache",
    });
    const delta = (text: string) =>
      "data: " +
      JSON.stringify({ choices: [{ delta: { content: text } }] }) +
      "\r\n\r\n";
    if (user.question === "请测试连接中断" && prior === 1) {
      reply.write(delta("连接中断前的片段"));
      await wait(90);
      reply.destroy();
      return;
    }
    if (user.question.startsWith("请慢速")) {
      reply.on("close", () => {
        if (!reply.writableEnded) stopped++;
      });
      reply.write(delta("停止前已收到"));
      const timer = setTimeout(() => {
        if (!reply.destroyed)
          reply.end(delta("迟到的内容") + "data: [DONE]\n\n");
      }, 8000);
      reply.once("close", () => clearTimeout(timer));
      return;
    }
    const first = Buffer.from(delta("你好，这是测试回答。\n\n"), "utf8");
    const split = first.indexOf(Buffer.from("你")) + 1;
    reply.write(first.subarray(0, split));
    await wait(43);
    reply.write(first.subarray(split));
    await wait(90);
    if (reply.destroyed) return;
    if (user.question === "显示数学和代码") {
      const fence = String.fromCharCode(96).repeat(3);
      reply.write(
        delta(
          "## 数学示例\n\n**粗体**，行内 $x^2$。\n\n\\[E = mc^2\\]\n\n|符号|说明|\n|---|---|\n|x|变量|\n\n" +
            fence +
            "js\nconst example = 42;\n" +
            fence +
            "\n\n<script>window.chatScript = true;</script>\n\n![](https://fixture.invalid/leak)\n\n",
        ),
      );
      const midpoint = Math.floor(secret.length / 2);
      reply.write(delta(secret.slice(0, midpoint)));
      reply.write(delta(secret.slice(midpoint)));
    } else {
      reply.write(delta("已处理：" + user.question));
    }
    reply.end(
      "data: " +
        JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
        '\n\ndata: {"usage":{"prompt_tokens":23,"completion_tokens":11}}\n\ndata: [DONE]\n\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl:
      "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1",
    requests,
    get stopped() {
      return stopped;
    },
    get unauthorized() {
      return unauthorized;
    },
    get external() {
      return external;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
