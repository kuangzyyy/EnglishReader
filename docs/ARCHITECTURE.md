# 技术架构

## 应用边界

Tauri 2 负责 Windows 窗口和 WebView2 容器。React 页面通过具有严格类型的 Tauri IPC 调用 Rust。发布构建由 Tauri 加载打包后的 Vite 静态资源，SQLite 由 `rusqlite` 随程序编译。IPC 失败时返回稳定错误码，界面将其映射成简体中文提示。

`src/app/` 管理窗口内壳与导航，`src/features/` 按页面划分，`src/components/` 提供共用界面组件，`src/shared/` 放置桌面通信封装。Rust 的 `commands.rs`、`error.rs`、`logging.rs` 和 `storage/` 分别承载命令、错误、日志和存储。

## 本地数据

Tauri `app_local_data_dir()` 在 Windows 解析 `%LOCALAPPDATA%\io.github.englishreader.desktop`。以 Tauri 实际解析的路径为准。

| 子目录          | 用途                                                         |
| --------------- | ------------------------------------------------------------ |
| `documents/`    | 以 SHA-256 命名的本地 PDF，`staging/` 存放导入中的临时副本。 |
| `database/`     | `englishreader.sqlite3` 和 SQLite 可能创建的伴随文件。       |
| `cache/`        | 派生资源目录。AI 译文与语境释义存入 SQLite。                 |
| `dictionaries/` | 符合再分发条款的词典数据，预留。                             |
| `audio/`        | 合规的发音资源，预留。                                       |
| `logs/`         | 应用诊断日志，按天轮转，保留上限为 7 个日志文件。            |

启动会在后台创建目录、取得应用数据的排他文件锁、打开 SQLite 并应用迁移。迁移使用 SQLite `user_version` 跟踪版本，在同一事务内升级，失败回滚。版本 1 的 `app_metadata` 保留。版本 2 新增 `documents`、`reading_progress`、`bookmarks` 和 `thumbnails`。缩略图的 PNG 数据按文档和页码缓存在 SQLite 中。

## 导入与文件一致性

Windows 原生文件选择器和操作系统拖放事件由 Rust 接收。前端从导入队列领取临时票据。Rust 以流式复制计算 SHA-256 并验证 PDF 文件头，PDF.js 从票据读取分段数据、解析文档元数据和第一页。验证通过后，将同步到磁盘的临时文件发布到内容寻址路径，再提交书架记录。删除时先提交数据库删除及级联清理，再移除应用副本。启动对账只处理应用命名的临时文件和无书架引用的副本。源路径不进入书架数据库。

读取命令按书架记录 ID 或当前导入票据授权，仅返回有界的二进制分段。Tauri 权限中未启用通用文件系统访问。PDF 脚本管理器未接入，外部链接停用。

## PDF 页面和坐标

PDF.js Viewer 按视口优先调度页面，连续模式保留轻量页容器，单页模式仅挂载当前页。画布和文本层使用同一个 PDF.js 视口。超出缓冲的页面释放渲染资源，切换文档会取消渲染并销毁加载任务。缩略图通过 IntersectionObserver 延迟处理，转换任务最多两个并发。

阅读位置和书签使用 PDF 页坐标。`src/features/reader/coordinates.ts` 提供屏幕坐标与 PDF 坐标转换，阅读器的 `pointAt` 提供后续文字定位入口。恢复顺序为阅读模式、旋转、缩放和页内位置。PDF Worker、CMap、字体、ICC 与 WASM 均随应用打包。

## 文本解析和定位

`src/features/analysis/` 独立于 PDF 页面渲染。`extract.ts` 用 PDF.js 提取保留原顺序的文本项和字体信息。它用临时文本层、Unicode 字素边界和 DOM `Range` 测量实际比例字形，再逆变换到原始 PDF 页坐标。临时文本层逐页释放。没有文本层的页保留空的原始记录，整本无文本时在书架提示扫描版。

`layout.ts` 按文字基线重建行，依据各行间距、正文起始位置和栏沟一致性划分单双栏区段，先读完左栏再处理右栏。跨栏标题和正文区段参与各自的页面排序。缩进、段距、字号、页边跨页重复性和章节标记用于识别段落、页眉页脚及特殊内容。遇到表格、公式或无法高置信确定结构的文本时，记录类型或异常，并保留原始项。跨页未完成的段落随检查点暂存。

`segment.ts` 规范化空白、Unicode 连字、软连字符和特殊标点，结合相邻字形及文档词形证据处理行尾断词。每段保存规范化字符范围到原始页、文本项和字符范围的映射。断句规则覆盖论文缩写、数字、引号、括号和引用。句子与单词记录引用段内范围，ID 由文件 SHA-256、解析器版本、记录类型及源位置确定，同文档的重复词各有 ID。段落与句子上下文可从 ID 查询。

`queue.ts` 依次运行原始提取和索引任务。提取每 8 页保存一次，每页之间让出 UI 执行机会。版面和切分在独立 Worker 中运行，每 5 页提交结果。SQLite 事务原子写入批次和进度。启动时续做未完成工作，解析失败可从书架重试，已完成项从本地读取。系统文件访问仍经阶段 1 的受控文档票据和范围读取接口。

`lookup.ts` 对单页单词区域分箱，以 PDF 坐标查候选，再用当前活动文本层的 DOM 字符范围验证实际命中。跨行和跨页结果返回多个区域，页面滚动、缩放、旋转或卸载文本层不会更改持久化坐标。`viewer.ts` 执行页面与视口转换及 ID 定位，调试层通过同一视口重新投影。调试模式用独立覆盖层绘制边界和阅读顺序，不拦截原生文本选择。

迁移 `0003_analysis.sql` 新增 `analysis_jobs`、`analysis_pages`、`analysis_paragraphs`、`analysis_page_index`、`analysis_sentences` 和 `analysis_words`。页表保存原始文本、字形位置和版面证据，段落保存规范化内容与来源映射，句词表保存 ID、父记录及范围。通过文档版本、页关联和 ID 查询局部数据。删除文档时外键级联清理。解析器版本作为索引主键和 ID 的一部分，后续升级可保留旧版本供关联迁移。JSON 导出在 Rust 侧写入用户选择的目标。

## 离线词典与发音

阶段 3 的只读词典数据库、离线语音和许可证安装在应用旁的 `offline/`。用户书架 SQLite 仍为版本 3。词典使用独立的 SQLite 版本及索引，查询由 Rust 后台线程在只读连接上完成。页面点击和手动输入复用同一个查询 IPC 与释义组件。语音由带有固定英美音色枚举的本地程序生成，WebView 用 Blob 播放并在关闭词条或切换文档时释放。 [词典数据和发音细节](DICTIONARY.md)

## 界面规范

`src/styles/index.css` 定义 Tailwind 主题令牌。背景使用 `#f6f5ef`，面板使用 `#fffefa`，正文使用 `#192b23`，强调使用 `#245742`，错误使用 `#902e33`。字体依次使用 Segoe UI Variable、微软雅黑 UI、微软雅黑及系统无衬线回退。间距采用 Tailwind 的 4 px 基础单位。导航、面板、空状态和按钮复用统一样式。导航提供键盘焦点与当前页状态，数据错误使用可被辅助技术识别的提示。

## 后续边界

- 后续词典和译文以单词出现 ID、句子 ID 及解析器版本为引用。重新解析时保留旧版本索引以供关联迁移。
- `src-tauri/src/translation/` 负责服务配置、Windows Credential Manager、WinHTTP 请求、分批估算、结构化结果校验、队列和永久缓存。`src/features/translation/` 负责正式阅读准入、估算确认和任务展示。
- 版面、段落及句词边界统一使用 PDF.js 原始矩阵、页框及字体度量。DOM 字形数据只参与显示区域与命中。解析器 v2 重新索引既有文档，保留旧行。任务及缓存按文档哈希、解析器版本、目标 ID 和源哈希校验。
- 并发派发在 SQLite 事务内预留批次和预算，完成后原子提交有效条目。崩溃恢复将结果不明的在途请求标为不确定，保存成功的条目保持有效。 [AI 接口和数据协议](AI.md)
- Windows CI 检查格式、静态分析、前后端测试和 NSIS 构建。正式发布以及干净 Windows 设备安装或解压验收在阶段 9 执行。

参考 [Tauri IPC](https://v2.tauri.app/develop/calling-rust/)、[SQLite `user_version`](https://www.sqlite.org/pragma.html#pragma_user_version)、[Tailwind CSS 的 Vite 集成](https://tailwindcss.com/docs/installation/using-vite)和 [Tauri Windows 安装程序文档](https://v2.tauri.app/distribute/windows-installer/)。
