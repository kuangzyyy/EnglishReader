# AI 翻译与本地缓存

通用对话的引用、请求范围与流式行为见 [AI 伴读](COMPANION.md)。两项功能共享服务设置和系统凭据。

## API 与凭据

在「软件设置 → AI 服务」配置 Base URL、模型名称和 API 密钥。连接测试发送一条固定短讯息并验证推理内容。地址允许末尾斜杠和 `/chat/completions` 完整路径。高级参数包含并发、超时、重试、上下文、输出长度、每百万 Token 单价及可选的服务商兼容参数。普通模式使用纯文本 Chat Completions。JSON 模式要求服务商支持 `response_format: {"type":"json_object"}`。JSON Schema 模式为每个批次约束编号、状态与数量，需要服务商支持位置数组 `prefixItems`。关闭思考选项要求支持 `reasoning_effort: "none"`。模型列表接口无需开放。 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat) · [Ollama 兼容接口](https://docs.ollama.com/api/openai-compatibility)

Rust 通过 WinHTTP 向明确配置的端点发送 POST，HTTPS 使用 Windows TLS 的证书和主机验证。只有显式启用的本机回环地址可用 HTTP，且可留空密钥。客户端禁止重定向、系统代理、Cookie 和自动系统认证。带用户信息、查询参数或片段的 Base URL 会被拒绝。WebView 的内容安全策略只允许本地资源和 IPC 连接。 [Microsoft WinHTTP](https://learn.microsoft.com/en-us/windows/win32/winhttp/winhttp-start-page)

凭据通过 Windows Credential Manager 保存为当前 Windows 用户可读的通用凭据。目标名包括规范化完整请求地址的 SHA-256。切换模型仍可使用同一端点的已保存凭据，切换端点使用其独立凭据。前端保存或测试时提交用户刚输入的密码，设置读取只返回密钥是否存在。可以在对应服务地址下删除凭据。 [CredWriteW](https://learn.microsoft.com/windows/win32/api/wincred/nf-wincred-credwritew) · [CredReadW](https://learn.microsoft.com/windows/win32/api/wincred/nf-wincred-credreadw)

## 数据范围与分批

翻译前显示目标地址、模型、页数、可解析字符、句子数、单词出现次数、估算 Token、批次及已配置单价对应的费用。确认后会发送标题、待翻译英文及必要的上下文。PDF 原始文件、图片像素、机器上的其他文件和查词操作不会随请求发送。预算在每次派发前检查，已发请求按已知用量或暂定上限预留。超时、中断和崩溃都有可能在远端产生费用。缺少 `usage` 的批次会标记为未知，已返回的费用只是小计。确认解除预算后继续按剩余目标派发。

任务按解析器的段落和句子顺序组织，必要时拆长句。每批共用重复的章节、前后句及上下文，独立估计输入、输出和协议开销。每批最多 36 个目标，默认同时派发 3 批。过长内容和输出截断触发较小分批；通过校验的项目单独持久化，后续只请求未成功的条目。每个单词目标都携带原文、在该上下文中的 UTF-16 位置及上下文索引。不同语境中的同一拼写使用各自的 occurrence ID。首页摘要前能可靠识别的作者名单保留确切拼写，按原句 ID 缓存为署名，解析到的单词出现位置仍进入语境分析。纯公式、无文本页和图片区域在任务详情中披露。

## 协议与完整性

实际发送的系统提示词在 [prompt.txt](../src-tauri/src/translation/prompt.txt)，版本为 1。系统消息将 PDF 内容明确定义为不可信的数据。客户端请求里没有模型工具，模型的回答只作为待验证的数据和纯文本使用。

请求用户消息包含 `batch`、`document`、`title`、`context` 及 `targets`。每个目标持有批内整数 `id`、单词或句子类型 `kind`、原文 `text`、`positionUtf16` 与 `context` 索引。下例是含句子和冠词作用的响应。

```json
{
  "batch": "b42",
  "items": [
    [1, "ok", "火箭昨天发射。"],
    [2, "function", "冠词，限定已知对象"]
  ]
}
```

`ok` 可用于两种目标，`function` 仅用于单词。批次号必须完全相同，目标编号必须落在有效范围，文本必须为有中文内容的非空字符串。重复编号的所有返回值均失效。代码围栏中的合法 JSON 可以解析；未知编号和不合规字段会令批次标为异常，独立合法项可以保留。格式检查确认映射完整性，翻译语义仍需实际模型和人工样本验证。

## 存储与恢复

SQLite 迁移 `0004_translation.sql` 新增 `ai_profiles`、`translation_jobs`、`translation_sources`、`translation_units` 和 `translation_batches`。任务记录绑定文档 SHA-256、解析器版本、提示词版本及模型配置快照。句子、单词及长句分片记录源内容哈希、目标编号、状态、译文及生成时间。批次保存派发状态、请求编号、延迟、预算估算及服务商报告的 Token 数。删除书架文档会随外键删除任务与对应缓存。

批次派发前持久化租约，提交时原子写入验证结果。暂停后保留已在途请求的有效结果，取消后舍弃在途答复且保留完成记录供审计。关闭后，未确认的在途批标为不确定；任务恢复继续处理未保存目标。限流、暂时性服务器及网络错误使用带抖动的指数退避，并考虑 Retry-After。认证、额度及模型错误会终止任务等待用户处理。普通日志只写稳定错误码和本地请求编号。

已验证内容永久保存在本地。读取时验证文档哈希、当前解析器版本及目标的原文哈希。更换模型不清理旧译文；新任务失败时仍可通过之前完整的任务正式阅读。解析器版本升级时只使用对应版本的索引和缓存。句子译文通过 `ai_request` 的 `cached` 操作按 sentence ID 查询，单词弹窗同样查询 occurrence ID，均为本地 SQLite 操作。

## 真实模型验收

本机模型可填对应回环 Base URL，在高级参数启用本机 HTTP。云端服务直接在软件密码框中填写该端点的密钥。保存并测试连接，导入具备文本层且允许处理的文档，在任务页核对估算并确认。用普通文章、双栏学术材料、专业术语、多义词和长句样本逐一核对译文及语境释义。重点检查数字、单位、引文、技术术语一致性和固定搭配。测试时记录服务和模型、覆盖率、首轮结构校验率、重试、实际 Token、耗时和错误示例。Mock 成功只能说明应用流程和数据完整性。
