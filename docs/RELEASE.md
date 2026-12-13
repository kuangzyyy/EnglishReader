# Windows 发布准备

1.0.0 已完成 Windows x64 构建和本地验收。真实远程 HTTPS API 和干净 Windows 专项尚未完成，按已确认的发布条件列为待验证兼容性项目。实际发现的安全、隐私、版权或严重功能错误仍阻塞发布。

`pnpm desktop:build` 构建 NSIS 安装包，`scripts/package-windows.ps1` 校验演示原件并生成 ZIP 和 SHA-256 文件。产物在 `release/1.0.0/`。GitHub Windows 工作流检查标签和版本一致性并上传构建产物。 [1.0.0 Release Notes](RELEASE_NOTES_1.0.0.md)

## 随包内容与许可

- 安装包按当前 Windows 用户安装。缺少 WebView2 Runtime 时会下载 Microsoft 引导程序。免安装 ZIP 缺少 Runtime 时需自行安装 Evergreen WebView2。安装版和 ZIP 共用当前用户的数据目录，应用标识为 `io.github.englishreader.desktop`。安装程序未签名，Windows 可能显示 SmartScreen 提示。 [Microsoft WebView2 部署说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
- 包内原件位于 `offline/demo/The Arrow and the Song.pdf`，预置译文是同目录的 `translation.json`。原件与用户提供的文件均为 `a3d2b0d197173a70b8cba5962f5edc231f43ea3765f08e96ae2ab7b0d09cc67b`。一页正文、文本层及字体未改动。Henry Wadsworth Longfellow 的诗歌为公有领域作品。
- 本地解析确认原件的 24,298 字节 Content Credentials 附件仅含 C2PA 来源凭证，其中记录 ChatGPT、创建动作和时间、文件标识及哈希、工具图标、签名和机构证书。未发现账户、邮箱、提示词、私人文件或本机路径。根据 OpenAI 对导出 PDF 的说明，保留随原件附带的来源凭证。应用和发布页面无需提取工具图标或用于产品标识。 [OpenAI 来源标记说明](https://help.openai.com/en/articles/8912793-provenance-signals-in-content-processed-by-openai-tools) · [C2PA 规范](https://spec.c2pa.org/specifications/specifications/2.4/specs/ContentCredentials.html)
- 原件内嵌 Liberation Serif 2.1.5 的三个 SIL OFL 1.1 字体子集，另使用未嵌入的标准 Helvetica。PDF.js 另分发 Liberation Sans 1.07.4，按带字体例外的 GPL-2.0 处理。1.0.0 补齐前者许可证和后者的对应 SFD 源码、构建脚本及许可。 [第三方许可与源码](../THIRD_PARTY_NOTICES.md)
- 离线词典、音标与 eSpeak NG 二进制和英美规则沿用 0.9.1，语音程序以独立进程运行，GPL 许可及对应源码随包提供。随包亦提供 PDF.js、Markdown、KaTeX、导出组件及对应第三方许可。
- 已扫描可达 Git 历史中的文件、常见凭据格式和构建缓存。发布 ZIP 采用文件清单并通过完整性校验，只有只读词典 SQLite 和指定演示 PDF。用户书架、私人 PDF、历史对话和 Windows 凭据均在发行目录之外。

## 公开发布验收

| 项目               | 当前状态                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| 真实远程 HTTPS API | 待验收。已有 Windows 回归使用本机模拟服务，暂无可复核的真实远程 API 专项结果。                      |
| 干净 Windows       | 待验收。开发机的 ZIP 核心功能和安装程序首屏已核对，完整安装、首次 WebView2 部署及卸载仍需独立环境。 |
| GitHub             | GitHub Actions 在推送后运行，执行结果以版本标签对应的检查为准。                                     |

[实际命令、测试结果和产物哈希](PROGRESS.md)
