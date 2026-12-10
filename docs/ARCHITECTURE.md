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
| `cache/`        | 派生资源目录，预留。永久 AI 结果的持久化方案在阶段 4 落地。  |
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

## 界面规范

`src/styles/index.css` 定义 Tailwind 主题令牌。背景使用 `#f6f5ef`，面板使用 `#fffefa`，正文使用 `#192b23`，强调使用 `#245742`，错误使用 `#902e33`。字体依次使用 Segoe UI Variable、微软雅黑 UI、微软雅黑及系统无衬线回退。间距采用 Tailwind 的 4 px 基础单位。导航、面板、空状态和按钮复用统一样式。导航提供键盘焦点与当前页状态，数据错误使用可被辅助技术识别的提示。

## 后续边界

- 阶段 2 在 PDF.js 文本层与页坐标入口之上处理文本结构及单词和句子映射。
- Windows Credential Manager 为阶段 4 的 API 密钥存储方案。Rust 按应用与配置标识访问凭据，SQLite 仅保存非敏感配置及凭据标识。密钥留在后端请求路径，错误和日志排除密钥、请求头与未经清理的服务响应。
- 阶段 4 设计可恢复任务与永久缓存，按文档内容和处理配置确保重复阅读命中既有结果。
- Windows CI 检查格式、静态分析、前后端测试和 NSIS 构建。正式发布以及干净 Windows 设备安装或解压验收在阶段 9 执行。

参考 [Tauri IPC](https://v2.tauri.app/develop/calling-rust/)、[SQLite `user_version`](https://www.sqlite.org/pragma.html#pragma_user_version)、[Tailwind CSS 的 Vite 集成](https://tailwindcss.com/docs/installation/using-vite)和 [Tauri Windows 安装程序文档](https://v2.tauri.app/distribute/windows-installer/)。
