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

阶段 3 的只读词典数据库、离线语音和许可证安装在应用旁的 `offline/`。词典使用独立的 SQLite 版本及索引，查询由 Rust 后台线程在只读连接上完成。页面点击和手动输入复用同一个查询 IPC 与释义组件。语音由带有固定英美音色枚举的本地程序生成，WebView 用 Blob 播放并在关闭词条或切换文档时释放。 [词典数据和发音细节](DICTIONARY.md)

## 本地查句与中英对照

`DictionaryLayer` 复用系统双击时间和阶段 2 的单词命中。正式阅读中的双击根据命中词的句子 ID 发出事件。`useReadingTranslation` 立即使用句子的 PDF 区域数组显示临时高亮，再并行读取索引与缓存。英文显示和复制使用原始文本项，保留上标等符号。缓存校验继续使用规范化文本。每次查找和跳转持有递增序号，异步响应提交前核对序号。覆盖层在 PDF.js 的视口更新、滚动和窗口变化后重新投影坐标，文本层卸载后保留原坐标，重新挂载时可恢复。

`read_local_translation` 提供句子查询和分页查询，读取当前解析版本的索引和阶段 4 的本地缓存。按句子 ID、文件指纹及源文本哈希验证结果。段落和句子按索引顺序返回，跨页句子归入起始页。句子查询同时提供阅读顺序的相邻 ID 和最近标题。扫描页回退到页面级提示，公式保留原文时保留原式，有效译文缺失时提供翻译任务入口。

双语模式中 PDF.js 继续绘制原始页面。右侧按页保留尺寸占位，只从 SQLite 载入当前视口、相邻页面及明确定位的页面，限制查询结果缓存。每条译文保留原始段落 ID、句子 ID 和 PDF 坐标锚点。PDF 滚动时将句子锚点投影到左侧视口，用靠近阅读区域上部的锚点定位右侧。右侧滚动时取可见锚点，使用 PDF 坐标恢复英文位置。鼠标和键盘输入决定当前主动侧，程序触发的滚动只更新一侧。关闭同步时允许独立滚动，显式点击仍可双向定位。

迁移 `0005_reader_preferences.sql` 增加文档级阅读设置，保存译文模式、左右面板状态、右侧宽度、同步状态、中文字号及中文锚点。既有 `reading_progress` 保存 PDF 页码、页内坐标、缩放、连续或单页模式及旋转。临时高亮保存在前端内存。清除文档时设置随外键删除。两种阅读模式复用正式阅读准入和本地缓存。句子面板是独立的阅读区域，阶段 6 可在右侧增加切换入口。

## 通用 AI 伴读

`src/features/companion/` 管理引用、输入、对话、流式反馈、消息渲染及历史。任意选区使用 PDF.js 原生文本层的 DOM Range 保留实际选中文本，从起始页视口逆变换得到定位坐标。句子及单词引用沿用解析索引与原始字形文本。句子语境与本地译文以辅助字段展示，可在发送时排除。右侧标签共用阅读面板宽度。

`src-tauri/src/companion/` 通过独立 IPC 处理离线历史和用户主动发送。请求使用现有规范化端点、Windows Credential Manager 与 Chat Completions 错误映射。历史窗口由较新的已完成问答组成，预算优先保留当前问题和完整引用。异步 WinHTTP 流按字节读取 SSE，增量通过 Tauri Channel 上送。停止请求会关闭该 WinHTTP 请求句柄，切换会话或文档时用请求归属和序号过滤更新。 [伴读协议和提示词](COMPANION.md)

`0006_companion.sql` 新增 `chat_threads`、`chat_turns` 和 `chat_answers`。会话属于单一文档，用户问题及引用快照事务性写入，每次再生成拥有独立回答行。增量阶段保存可恢复的内容，启动把未确认结束的旧回答标记为失败。删除文档通过外键清理对话。

## 本地生词本与导出

`0007_vocabulary.sql` 新增 `word_favorites`，保存 `id`、唯一 `query_key`、`display` 和 Unix 秒 `saved_at`。收藏独立于文档。界面按查询键同步星标。现有词典查询提供较可靠的原形候选，多个候选由用户选定。

`src-tauri/src/vocabulary/` 在固定的只读词典路径上查询当前词性、中文释义、音标及词形。收藏表使用唯一查询键和按时间排列的索引。筛选采用参数化 SQL，主列表每页请求 24 条，跨页选择只读取 ID。导出使用同一查询，从本地词典构建快照，并在后台写入用户通过原生保存窗口选定的文件。

`src/features/vocabulary/` 提供列表、共享星标和独立 A4 预览窗口。CSV 使用 UTF-8 BOM，电子表格由锁定的 `rust_xlsxwriter` 写入，所有数据单元格为文本。打印窗口复用 A4 排版，通过 WebView2 打印预览、系统打印或 PDF 接口输出。 [使用及授权说明](VOCABULARY.md)

## 界面规范

`src/styles/index.css` 定义 Tailwind 主题令牌。背景使用 `#f6f5ef`，面板使用 `#fffefa`，正文使用 `#192b23`，强调使用 `#245742`，错误使用 `#902e33`。字体依次使用 Segoe UI Variable、微软雅黑 UI、微软雅黑及系统无衬线回退。间距采用 Tailwind 的 4 px 基础单位。导航、面板、空状态和按钮复用统一样式。导航提供键盘焦点与当前页状态，数据错误使用可被辅助技术识别的提示。

## 后续边界

- 后续词典和译文以单词出现 ID、句子 ID 及解析器版本为引用。重新解析时保留旧版本索引以供关联迁移。
- `src-tauri/src/translation/` 负责服务配置、Windows Credential Manager、WinHTTP 请求、分批估算、结构化结果校验、队列和永久缓存。`src/features/translation/` 负责正式阅读准入、估算确认和任务展示。
- 版面、段落及句词边界统一使用 PDF.js 原始矩阵、页框及字体度量。DOM 字形数据只参与显示区域与命中。解析器 v2 重新索引既有文档，保留旧行。任务及缓存按文档哈希、解析器版本、目标 ID 和源哈希校验。
- 并发派发在 SQLite 事务内预留批次和预算，完成后原子提交有效条目。崩溃恢复将结果不明的在途请求标为不确定，保存成功的条目保持有效。 [AI 接口和数据协议](AI.md)
- Windows CI 检查格式、静态分析、前后端测试和 NSIS 构建。正式发布以及干净 Windows 设备安装或解压验收在阶段 9 执行。

参考 [Tauri IPC](https://v2.tauri.app/develop/calling-rust/)、[SQLite `user_version`](https://www.sqlite.org/pragma.html#pragma_user_version)、[Tailwind CSS 的 Vite 集成](https://tailwindcss.com/docs/installation/using-vite)和 [Tauri Windows 安装程序文档](https://v2.tauri.app/distribute/windows-installer/)。
