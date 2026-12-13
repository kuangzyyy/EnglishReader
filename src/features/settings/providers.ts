export const providers = [
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1" },
  {
    name: "通义千问",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  { name: "硅基流动", url: "https://api.siliconflow.cn/v1" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "Ollama", url: "http://127.0.0.1:11434/v1", local: true },
  { name: "LM Studio", url: "http://127.0.0.1:1234/v1", local: true },
] as const;

export function providerFor(url: string) {
  const base = url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");
  return providers.find((provider) => provider.url === base)?.name ?? "";
}
