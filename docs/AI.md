# 全文翻译与本地缓存

全文翻译与 [通用伴读](COMPANION.md) 共用 AI 服务设置和 Windows 系统凭据。全文翻译只在确认任务后派发。正式阅读中的查词、查句、定位及中英对照只读取本地数据。

## 服务设置与数据范围

在「软件设置 → AI 服务」填写 Base URL、模型名称和 API 密钥。Chat Completions 支持规范化后的完整路径和 Base URL。远程端点使用 HTTPS，本机回环 HTTP 需显式开启。凭据按规范化请求地址保存于 Windows Credential Manager。客户端拒绝地址中的用户名、密码、查询参数和片段，WinHTTP 不跟随重定向，不使用系统代理、Cookie 或自动认证。 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat) · [WinHTTP](https://learn.microsoft.com/en-us/windows/win32/winhttp/winhttp-start-page)

翻译任务页列出目标服务、模型、待译范围和已完成句数。确认后发送文档标题、结构化英文句子及必要上下文。扫描页、缺失文本或无法可靠提取的内容明确提示范围。首版沿用文本层和原始 PDF 预览。断线或崩溃前已发送的请求可能被计费，费用以服务商账单为准。

## 批次与协议

Rust 以解析器的段落和句子顺序编排目标。短文可一批处理，长文按实际文本大小和段落组分批，每批最多 96 个句子目标。自然语言前后文只在批次边界及不连续的片段旁发送，必要时使用同章最近有效的原译对作为术语参考。请求内容过长或译文被截断时可拆分长句，仍使用原 sentence ID 拼接复原。

实际系统提示词见 [prompt.txt](../src-tauri/src/translation/prompt.txt)。请求包含批次标记、标题、段落组、可选参考和诸如 `[1,"The rocket launched."]` 的目标。JSON 结构化输出由提供者能力决定。普通模式也会解析和验证 JSON，选用严格 Schema 时需兼容数组的 `prefixItems`。思考能力由用户和服务商配置控制。

```json
{
  "batch": "b42",
  "items": [
    [1, "火箭成功发射。"],
    [2, "该任务在第二天结束。"]
  ]
}
```

返回批次标记必须匹配，所有编号在请求范围内，结构化文本必须非空。合法译文可能只含约定保留的术语、姓名或公式；纯文本回退仍要求中文。重复编号的所有返回值都失效。译文保存按文档哈希、解析器版本、目标 ID 和原句哈希检查。截断时保留可验证完整行，其余目标缩小批次后补译。换模型时相同原句及分段可复用已保存的完整译文或已通过校验的片段。

### 服务商模板

| 服务商     | 默认 Base URL                                       | 官方文档                                                                                                               |
| ---------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| OpenAI     | `https://api.openai.com/v1`                         | [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) |
| DeepSeek   | `https://api.deepseek.com/v1`                       | [DeepSeek API](https://api-docs.deepseek.com/)                                                                         |
| 通义千问   | `https://dashscope.aliyuncs.com/compatible-mode/v1` | [百炼端点和地域](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/base-url)                           |
| 硅基流动   | `https://api.siliconflow.cn/v1`                     | [硅基流动接入](https://docs.siliconflow.cn/docs/userguide/quickstart)                                                  |
| OpenRouter | `https://openrouter.ai/api/v1`                      | [OpenRouter API](https://openrouter.ai/developers)                                                                     |
| Ollama     | `http://127.0.0.1:11434/v1`                         | [OpenAI 兼容接口](https://docs.ollama.com/api/openai-compatibility)                                                    |
| LM Studio  | `http://127.0.0.1:1234/v1`                          | [本机兼容接口](https://lmstudio.ai/docs/developer/openai-compat)                                                       |

可选自定义接口。模型名由用户填写。远程服务按各自要求使用 API 密钥；Ollama 一般只需要运行本机服务，LM Studio 启用认证时填写本机服务令牌。OpenAI API 和 ChatGPT 会员分别计费。 [OpenAI 账单说明](https://help.openai.com/en/articles/8156019)

## 数据升级与任务恢复

`0008_sentence_translation.sql` 在迁移事务中删除词语目标及其语境释义片段。保留原有句子、对应关系、历史批次、已返回用量和配置信息。如果旧任务的所有应译句已完整保存并通过范围检查，升级后可直接进入正式阅读。对于未完成任务，可继续处理缺失句子。新任务可以直接复用相同源句哈希下完整的旧结果。

迁移 0010 移除配置中的历史用量参数，把因旧预算停止的任务转为暂停。原有译文可继续使用，用户可以手动继续剩余内容。

批次发送前登记在途状态、提交时写入有效结果。暂停可保存在途批次的有效回复。取消保留已落库的译文。崩溃恢复将未确认的在途结果标为不确定，之后只继续未保存目标。与所配置 API 密钥匹配的文本会在发送前报错。

## 验证方法

真实模型使用本机 Ollama 的回环端点。对照组使用同一提取文本及模型，分别测试普通译文和带编号的译文，语义核查涵盖大小写、数字、单位、引文及术语。Mock 用于并发、乱序、限流、超长内容、接口兼容性和断点恢复。 [优化和实测](OPTIMIZATION.md)
