import { isTauri } from "@tauri-apps/api/core";
import { Bot } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toAppError } from "../../shared/ipc";
import { translationApi } from "../translation/api";
import type { Profile } from "../translation/api";
import { providerFor, providers } from "./providers";

const advanced = [
  ["parallel", "并发请求数", 1, 8],
  ["timeoutSeconds", "请求超时（秒）", 1, 600],
  ["retries", "最大重试次数", 0, 10],
  ["contextTokens", "模型上下文上限（Token）", 2048, 2_000_000],
  ["outputTokens", "单次输出上限（Token）", 256, 65_536],
] as const;

export function AiSettings() {
  const [settings, setSettings] =
    useState<Awaited<ReturnType<typeof translationApi.settings>>>();
  const [notice, setNotice] = useState({ text: "", error: false });
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const key = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let current = true;
    void translationApi.settings().then(
      (data) => {
        if (current) setSettings(data);
      },
      (failure: unknown) => {
        if (current)
          setNotice({ text: toAppError(failure).message, error: true });
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function submit(action: "save" | "test" | "delete") {
    if (!settings || (action !== "delete" && !form.current?.reportValidity()))
      return;
    if (
      action === "delete" &&
      !window.confirm("从 Windows 凭据管理器删除此服务的 API 密钥？")
    )
      return;
    setBusy(true);
    setNotice({ text: "", error: false });
    const entered = key.current?.value.trim() || null;
    try {
      if (action === "test") {
        await translationApi.test(settings.profile, entered);
      } else {
        await translationApi.save(
          settings.profile,
          action === "delete" ? null : entered,
          action === "delete",
        );
        if (key.current) key.current.value = "";
        setSettings(await translationApi.settings());
      }
      setNotice({
        text: {
          test: "连接正常，已收到模型推理响应。",
          save: "设置已保存。",
          delete: "密钥已删除。",
        }[action],
        error: false,
      });
    } catch (failure) {
      setNotice({ text: toAppError(failure).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  function update<K extends keyof Profile>(field: K, value: Profile[K]) {
    setSettings(
      (current) =>
        current && {
          ...current,
          profile: { ...current.profile, [field]: value },
        },
    );
  }

  const profile = settings?.profile;
  return (
    <section aria-labelledby="service-title" className="panel p-6">
      <div className="mb-5 flex items-center gap-3">
        <Bot aria-hidden="true" className="text-accent" size={21} />
        <h2 id="service-title">AI 服务</h2>
      </div>
      {!isTauri() && (
        <p className="text-muted">请在 Windows 桌面应用中配置 AI 服务。</p>
      )}
      {profile && (
        <form
          ref={form}
          className="grid max-w-2xl gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit("save");
          }}
        >
          <label className="grid gap-1">
            API 服务商
            <select
              className="field"
              value={providerFor(profile.baseUrl)}
              onChange={(event) => {
                const provider = providers.find(
                  ({ name }) => name === event.target.value,
                );
                if (key.current) key.current.value = "";
                setSettings(
                  (current) =>
                    current && {
                      hasKey: false,
                      profile: {
                        ...current.profile,
                        baseUrl: provider?.url ?? "",
                        localHttp: Boolean(provider && "local" in provider),
                      },
                    },
                );
              }}
            >
              <option value="">自定义 OpenAI 兼容服务</option>
              {providers.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            API Base URL
            <input
              className="field"
              type="url"
              required
              value={profile.baseUrl}
              placeholder="https://api.openai.com/v1"
              onChange={(event) => {
                if (key.current) key.current.value = "";
                const baseUrl = event.target.value;
                setSettings(
                  (current) =>
                    current && {
                      hasKey: false,
                      profile: { ...current.profile, baseUrl },
                    },
                );
              }}
            />
          </label>
          <label className="grid gap-1">
            API 密钥
            <input
              className="field"
              ref={key}
              type="password"
              autoComplete="new-password"
              placeholder={
                settings?.hasKey
                  ? "已保存于 Windows 凭据管理器"
                  : "本机模型可留空"
              }
            />
          </label>
          <label className="grid gap-1">
            模型名称
            <input
              className="field"
              required
              value={profile.model}
              maxLength={160}
              onChange={(event) => update("model", event.target.value)}
            />
          </label>
          <details className="rounded-md border border-line p-3">
            <summary className="cursor-pointer">高级参数</summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {advanced.map(([name, label, min, max]) => (
                <label key={name} className="grid gap-1">
                  {label}
                  <input
                    className="field"
                    type="number"
                    min={min}
                    max={max}
                    required
                    value={Number.isNaN(profile[name]) ? "" : profile[name]}
                    onChange={(event) =>
                      update(name, event.target.valueAsNumber)
                    }
                  />
                </label>
              ))}
              {(
                [
                  ["inputPrice", "每百万输入 Token 单价"],
                  ["outputPrice", "每百万输出 Token 单价"],
                ] as const
              ).map(([name, label]) => (
                <label key={name} className="grid gap-1">
                  {label}
                  <input
                    className="field"
                    type="number"
                    min="0"
                    max="1000000"
                    step="any"
                    value={profile[name] ?? ""}
                    onChange={(event) =>
                      update(
                        name,
                        event.target.value ? event.target.valueAsNumber : null,
                      )
                    }
                  />
                </label>
              ))}
              {(
                [
                  [
                    "chatInputTokens",
                    "伴读建议输入上限",
                    512,
                    2_000_000,
                    "4096",
                  ],
                  [
                    "chatHistoryTokens",
                    "伴读历史 Token 上限",
                    0,
                    2_000_000,
                    "2048",
                  ],
                  [
                    "chatSessionTokens",
                    "每个会话的 Token 预算",
                    256,
                    1_000_000_000,
                    "不限",
                  ],
                  [
                    "chatSessionCost",
                    "每个会话的费用预算",
                    0.000001,
                    1_000_000,
                    "不限",
                  ],
                ] as const
              ).map(([name, label, min, max, placeholder]) => (
                <label key={name} className="grid gap-1">
                  {label}
                  <input
                    className="field"
                    type="number"
                    min={min}
                    max={max}
                    step={name === "chatSessionCost" ? "any" : "1"}
                    value={profile[name] ?? ""}
                    placeholder={placeholder}
                    onChange={(event) =>
                      update(
                        name,
                        event.target.value ? event.target.valueAsNumber : null,
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 text-sm text-muted">
              费用使用你填写单价时采用的同一货币单位。
            </p>
            <label className="mt-3 flex items-center gap-2">
              <input
                type="checkbox"
                checked={profile.localHttp}
                onChange={(event) => update("localHttp", event.target.checked)}
              />
              允许本机服务使用明文 HTTP
            </label>
            <label className="mt-2 flex items-center gap-2">
              <input
                type="checkbox"
                checked={profile.jsonMode}
                onChange={(event) => update("jsonMode", event.target.checked)}
              />
              请求 JSON 输出（需要服务商支持）
            </label>
            <label className="mt-2 flex items-center gap-2">
              <input
                type="checkbox"
                checked={profile.jsonSchema}
                onChange={(event) => update("jsonSchema", event.target.checked)}
              />
              请求 JSON Schema 严格输出（需要支持数组位置约束）
            </label>
            <label className="mt-2 flex items-center gap-2">
              <input
                type="checkbox"
                checked={profile.disableThinking}
                onChange={(event) =>
                  update("disableThinking", event.target.checked)
                }
              />
              请求关闭模型思考（需要服务商支持）
            </label>
          </details>
          <div className="flex flex-wrap gap-2">
            <button
              className="button button-primary"
              disabled={busy}
              type="submit"
            >
              保存设置
            </button>
            <button
              className="button"
              disabled={busy}
              type="button"
              onClick={() => void submit("test")}
            >
              测试连接
            </button>
            {settings?.hasKey && (
              <button
                className="button"
                disabled={busy}
                type="button"
                onClick={() => void submit("delete")}
              >
                删除密钥
              </button>
            )}
          </div>
          <p className="text-sm text-muted">
            测试连接会向所填服务发送一条简短请求，可能产生 API 费用。
          </p>
          {busy && <p role="status">正在处理…</p>}
        </form>
      )}
      {notice.text && (
        <p
          role={notice.error ? "alert" : "status"}
          className={notice.error ? "mt-3 text-error" : "mt-3 text-muted"}
        >
          {notice.text}
        </p>
      )}
    </section>
  );
}
