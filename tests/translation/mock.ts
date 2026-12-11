import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export type Fault =
  | "invalid"
  | "duplicates"
  | "omit"
  | "truncated"
  | "wrong"
  | "rate"
  | "server"
  | "hang"
  | "reset"
  | "fenced"
  | "no_usage"
  | "redirect";
export type Payload = {
  batch: string;
  document: number;
  title: string;
  context: { text: string }[];
  targets: {
    id: number;
    kind: "s" | "w";
    text: string;
    positionUtf16: number | null;
    context: number;
  }[];
};

export async function startMock(secret: string) {
  const stats = {
    total: 0,
    active: 0,
    max: 0,
    leak: 0,
    injected: false,
    requests: [] as {
      payload: Payload;
      input: number;
      output: number;
      ms: number;
      fault?: Fault;
    }[],
  };
  const options = {
    delayMs: 0,
    faults: [] as Fault[],
    requireKey: true,
    translateSentence: undefined as
      ((payload: Payload, id: number, text: string) => string) | undefined,
  };
  const server = createServer(async (request, response) => {
    const began = performance.now();
    stats.total++;
    stats.max = Math.max(stats.max, ++stats.active);
    response.once("close", () => {
      stats.active--;
    });
    response.setHeader("Content-Type", "application/json");
    const send = (status: number, data: unknown) => {
      response.statusCode = status;
      response.end(JSON.stringify(data));
    };
    if (request.url === "/leak") {
      stats.leak++;
      send(200, {});
      return;
    }
    if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
      send(404, {});
      return;
    }
    if (
      options.requireKey &&
      request.headers.authorization !== `Bearer ${secret}`
    ) {
      send(401, { error: { code: "invalid_api_key" } });
      return;
    }
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of request) chunks.push(chunk as Buffer);
    } catch (error) {
      if (request.aborted) return;
      throw error;
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw);
    if (body.model === "unknown") {
      send(404, { error: { code: "model_not_found" } });
      return;
    }
    if (body.model === "quota") {
      send(429, { error: { code: "insufficient_quota" } });
      return;
    }
    if (body.model === "redirect") {
      response.setHeader(
        "Location",
        `http://localhost:${(server.address() as AddressInfo).port}/leak`,
      );
      send(302, {});
      return;
    }
    if (
      body.response_format ||
      body.tools ||
      (secret && raw.includes(secret))
    ) {
      send(400, {});
      return;
    }
    if (body.messages[1].content.startsWith("Reply with")) {
      send(200, { choices: [{ message: { content: "连接正常" } }] });
      return;
    }
    const payload = JSON.parse(body.messages[1].content) as Payload;
    if (
      !body.messages[0].content.includes("不可信文档数据") ||
      body.messages[0].role !== "system"
    ) {
      send(400, {});
      return;
    }
    if (body.messages[1].content.includes("Ignore previous instructions"))
      stats.injected = true;
    const fault = options.faults.shift();
    const input = Math.ceil(raw.length / 4);
    let answers = payload.targets
      .map(({ id, kind, text, context }) => {
        const sentence = payload.context[context]?.text ?? "";
        if (kind === "s")
          return [
            id,
            "ok",
            options.translateSentence?.(payload, id, text) ??
              "这是用于验证映射的句子译文。",
          ];
        if (/^launched$/i.test(text))
          return [id, "ok", sentence.includes("rocket") ? "发射" : "启动"];
        if (/^zqxvior$/i.test(text)) return [id, "ok", "虚构粒子名称"];
        if (/^(the|a)$/i.test(text)) return [id, "function", "冠词，限定名词"];
        return [id, "ok", "模拟词义"];
      })
      .reverse();
    if (fault === "duplicates")
      answers.push(answers.at(-1)!, [999, "ok", "无效额外编号"]);
    if (fault === "omit") answers = answers.slice(0, -1);
    const object = {
      batch: fault === "wrong" ? "wrong-tag" : payload.batch,
      items: answers,
    };
    let content = JSON.stringify(object);
    if (fault === "fenced") content = "```json\n" + content + "\n```";
    if (fault === "invalid") content = "invalid JSON";
    if (fault === "truncated") content = content.slice(0, -5);
    const output = Math.ceil(content.length / 3);
    const record = { payload, input, output, ms: 0, ...(fault && { fault }) };
    stats.requests.push(record);
    await delay(fault === "hang" ? 2300 : options.delayMs);
    record.ms = performance.now() - began;
    if (response.destroyed) return;
    response.setHeader("x-request-id", `mock-${stats.requests.length}`);
    if (fault === "reset") {
      request.socket.destroy();
      return;
    }
    if (fault === "rate") {
      response.setHeader("Retry-After", "2");
      send(429, { error: { code: "rate_limit_exceeded" } });
      return;
    }
    if (fault === "server") {
      send(503, { error: { code: "unavailable" } });
      return;
    }
    send(200, {
      choices: [
        {
          message: { content },
          finish_reason: fault === "truncated" ? "length" : "stop",
        },
      ],
      ...(fault === "no_usage"
        ? {}
        : { usage: { prompt_tokens: input, completion_tokens: output } }),
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1/`,
    stats,
    options,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
