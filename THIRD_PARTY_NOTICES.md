# 第三方许可与署名

EnglishReader 应用代码采用 [MIT](LICENSE)。随包数据、独立语音程序、PDF 查看及导出组件按各自许可分发。

- 词典的中文及英文维基词典条目、CC-CEDICT 对译采用 CC BY-SA 4.0。Princeton WordNet 3.0、Chinese Open Wordnet 1.4 和 CMUdict 各自的版权声明及许可保存在 `offline/licenses/`。词条保留出处，收录、筛选、音标转写和语音生成方式见 [离线资源说明](resources/THIRD_PARTY.md)。
- eSpeak NG 1.52.0 及英美规则以独立程序方式随包分发，适用 GPL-3.0-or-later。对应源码归档、编译脚本及全部上游 COPYING 文件见 `offline/licenses/`，含实际构建选项说明。 [eSpeak NG 上游版本](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0)
- PDF.js 6.5.438 采用 Apache-2.0。许可证及 CMap、ICC、Foxit/Liberation 字体、WASM 解码组件的上游条款随 WebView 资源保存于 `pdf-assets/`。KaTeX 0.16.47 及其网页字体采用上游 MIT 条款。highlight.js 采用上游 BSD-3-Clause 条款。完整 JavaScript 许可及锁定版本清单随包保存在 `offline/web-licenses/`。
- PDF 和 Excel 导出使用 lopdf、rust_xlsxwriter、zip 等，直接许可见 `offline/export-licenses/`。PDF 导出从 Windows 已有字体选取允许文档嵌入的字形，应用分发物不含 Windows 字体文件。 [Microsoft 字体 FAQ](https://learn.microsoft.com/en-us/typography/fonts/font-faq)
- Windows Rust 运行时依赖的锁定版本、源码地址及随上游组件提供的许可全文在 `offline/licenses/RUST-DEPENDENCIES.txt`。
- 唯一演示 PDF 是用户提供的《The Arrow and the Song》原件，长诗作者为 Henry Wadsworth Longfellow，原诗为公有领域。原件内三款 Liberation Serif 子集允许嵌入。原件还含 `Content Credentials` 附件，第三方素材和公开分发授权须在正式发布前确认。 [原诗](https://rpo.library.utoronto.ca/content/arrow-and-song) · [Liberation Fonts 许可](https://github.com/liberationfonts/liberation-fonts/blob/main/LICENSE)

许可审查及发布判定见 [发布准备](docs/RELEASE.md)。
