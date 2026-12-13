# 本地生词本

在 PDF 点词弹窗或工具栏「查词典」中点击星形即可收藏或取消。词形变化优先指向词典原形，例如 `running` 对应 `run`。查询结果有多个可靠原形时，从星形菜单中选择需要的词条。词典没有收录时，可以收藏输入的拼写。

「生词本」按页显示收藏，每条展示词典词头和全部本地中文义项。列表、导出和打印统一使用 `n.`、`v.`、`adj.`、`adv.` 等词性缩写。搜索匹配英文拼写或中文释义，可按字母或收藏时间排序，也可手动添加、单个移除或选中后批量删除。选择「全选搜索结果」可跨页选择所有匹配项。英式和美式播放复用随附的 eSpeak NG，开始另一段发音会停止当前播放。

导出支持全部词条、当前搜索结果和手动选中的词条。可选收藏时间按当前系统时区输出。CSV 采用 UTF-8 BOM 并为可能被表格程序识别为公式的文本加前缀。Excel 生成标准 `.xlsx`，数据采用文本单元格，超过单元格容量的长字段延续到下一行。A4 预览窗口提供 Chromium 打印预览、Windows 系统打印和原生对话框另存为 PDF。

导出内容使用随附的词典及其授权。词条附来源，CSV 最后提供授权行，Excel 提供独立授权工作表，A4 生词表附带授权说明。打印和 PDF 使用 Windows 本机字体，安装包无需附带 Windows 字体文件。WebView2 根据字体的嵌入标记生成 PDF。对于 Unicode 私用区中无通用字形的字符，打印和 PDF 显示字符码点，例如 `[U+E07A]`。Excel 写入组件 `rust_xlsxwriter 0.105.0` 的 MIT 许可与相关组件许可随包提供，安装路径为 `offline/export-licenses/`。 [词典授权](../resources/THIRD_PARTY.md) · [WebView2 打印](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/print) · [Windows 字体授权](https://learn.microsoft.com/en-us/typography/fonts/font-faq) · [Excel 写入组件](https://docs.rs/crate/rust_xlsxwriter/0.105.0)

0.9.0 的应用内预览按批次呈现，每批最多 128 个词头。另存为 PDF 时，WebView2 依次生成 A4 分卷，由 Rust 合并后原子替换目标文件。取消在分卷之间生效。Windows 系统打印和 Chromium 打印预览需要一次排版完整词表，万词场景的分批优化适用于「另存为 PDF」。合并组件的许可随安装包提供。 [lopdf 0.48.0](https://docs.rs/crate/lopdf/0.48.0) · [万词导出实测](OPTIMIZATION.md)
