# EnglishReader 1.0.0

EnglishReader 是面向中文用户的 Windows 英文 PDF 阅读器，应用代码采用 MIT 许可证。

- 保留原始 PDF 版式，支持 AI 全文翻译、中英对照和离线译文缓存。
- 单击单词查本地词典并播放英美发音，双击句中单词查看缓存译文。
- AI 伴读支持自由问答，可不引用文档、引用选中片段或引用全文。
- 支持生词收藏和导出、深色模式、本地备份恢复和交互式新手引导。
- 自带朗费罗的《The Arrow and the Song》及中文译文，首次体验基础阅读无需 API。演示 PDF 由 ChatGPT 导出，保留原有来源凭证。

Windows x64 用户可运行 `EnglishReader_1.0.0_x64-setup.exe` 安装，或解压 `EnglishReader_1.0.0_windows-x64.zip` 后运行 `englishreader.exe`。安装程序未签名，可能出现 SmartScreen 提示。请使用 `SHA256SUMS.txt` 校验下载文件。

翻译和伴读需要自行配置 OpenAI 兼容服务。在线服务可能计费，ChatGPT 会员不包含 OpenAI API 额度。Windows 需要 WebView2 Runtime。软件不支持 OCR，复杂排版可能影响文本提取，本地词典覆盖有限。

### 兼容性验证

真实远程 HTTPS API 尚未完成专项验证，已有回归使用本机模拟服务。当前在 Windows 11 x64 开发机验证了免安装启动和安装程序首屏。干净 Windows 环境的完整安装、首次部署 WebView2 和卸载仍待验证。

[安装和使用](https://github.com/kuangzyyy/EnglishReader/blob/v1.0.0/docs/USER_GUIDE.md) · [第三方许可证](https://github.com/kuangzyyy/EnglishReader/blob/v1.0.0/THIRD_PARTY_NOTICES.md) · [验收记录](https://github.com/kuangzyyy/EnglishReader/blob/v1.0.0/docs/PROGRESS.md)
