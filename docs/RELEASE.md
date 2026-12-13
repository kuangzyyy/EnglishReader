# Windows 发布准备

候选版本为 0.9.1，构建目标为 Windows x64。安装版采用 NSIS 按当前用户安装，缺少 WebView2 Runtime 时下载 Microsoft 引导程序。免安装 ZIP 包含相同的应用与离线资源，使用当前 Windows 用户数据目录。 [Tauri Windows 安装文档](https://v2.tauri.app/distribute/windows-installer/)

`pnpm desktop:build` 构建候选版，`scripts/package-windows.ps1` 校验演示原件、按资源清单生成免安装 ZIP 并写出安装版和免安装版的 SHA-256。输出位于 `release/0.9.1/`。脚本不包含上传或创建 Release 的动作。Windows 工作流在标签构建中检查标签与版本，并上传 CI 构建产物。 [Release Notes 草稿](RELEASE_NOTES_0.9.1.md)

## 随包内容审查

- 应用含 PDF.js、Worker、字体及解码器资源，以及 Markdown、KaTeX/代码高亮和 PDF 导出组件。词典、IPA、eSpeak NG 英美数据、语音对应源码和许可证在 `offline/`。清单、署名和对应条款见 [第三方许可](../THIRD_PARTY_NOTICES.md)。
- 演示原件精确哈希为 `a3d2b0d197173a70b8cba5962f5edc231f43ea3765f08e96ae2ab7b0d09cc67b`。安装版和免安装版内位置均为 `offline/demo/The Arrow and the Song.pdf`；译文是同目录的 `translation.json`。
- 原诗为公有领域，原件包含允许文档嵌入的 Liberation Serif 三种字体子集，以及未嵌入的标准 Helvetica。原件同时包含名为 `Content Credentials` 的 24,298 字节嵌入附件。**附件所附素材、来源和公开再分发授权尚待确认。** 本地验收包保留原件。
- eSpeak NG 是独立进程，提供与实际二进制对应的上游源码归档、GPL 及附加上游许可、构建脚本和编译开关。词典及音标继续使用既有数据和相同条款。
- 随包发布清单含只读词典数据库，用户 SQLite、用户 PDF、历史对话、测试夹具和 Windows 凭据需留在发行范围外。

## 正式发布条件

真实远程 HTTPS API 应由用户在设置中输入自有凭据并同意费用后验证。干净 Windows 环境应单独验证安装、卸载、重启、数据持久化和免安装启动。已执行的验证、未验证项、包体积及哈希以 [阶段 9 验收记录](PROGRESS.md) 为准。

候选安装程序没有代码签名，Windows 可能显示 SmartScreen 提示。公开发布须核查预置 PDF 附件授权，先取得用户批准。
