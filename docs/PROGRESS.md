# 开发进度及验收记录

## 阶段 0

验收日期为 2026-12-10。本机为 Windows 11 专业版 x64，系统构建号 26300。沿用工作目录中的已有空 Git 仓库。项目采用 MIT 许可证，应用标识为 `io.github.englishreader.desktop`。

| 类别         | 实际版本                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------- |
| 开发环境     | Node.js 24.22.3、pnpm 11.25.0、Rust/Cargo 1.100.1、Rustup 1.29.3                                              |
| Windows 工具 | Visual Studio Build Tools 2022 17.14.46、MSVC 19.44.35230.0、Windows SDK 10.0.26100.0、WebView2 158.0.4370.61 |
| 桌面         | Tauri Rust、JS API 和 CLI 2.13.0、tauri-build 2.8.0                                                           |
| 前端         | React 19.3.1、TypeScript 6.0.3、Vite 8.4.2、Tailwind CSS 4.3.5                                                |
| 文档与存储   | PDF.js 6.5.438（已锁定，渲染接入安排在阶段 1）、SQLite 3.54.1、rusqlite 0.43.0                                |
| 质量检查     | Vitest 5.1.2、Playwright 1.65.2、ESLint 10.16.0、Prettier 3.10.2                                              |

`pnpm-lock.yaml` 和 `src-tauri/Cargo.lock` 记录完整依赖。依赖与 Rust 工具链安装完成，强制锁文件重新安装已通过。

### 本机检查

| 命令或检查                                                                                | 实际结果                                                                                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm install --strict-peer-dependencies`、`pnpm install --frozen-lockfile --offline`     | 依赖安装和锁文件重放通过。                                                                                   |
| `pnpm format:check`、`pnpm lint`、`pnpm typecheck`                                        | 前端格式、静态分析和严格类型检查通过。                                                                       |
| `pnpm test`                                                                               | 14 项 Vitest 用例通过。                                                                                      |
| `pnpm exec playwright install chromium`、`pnpm test:e2e`                                  | Chromium 安装成功，2 项浏览器集成测试通过。浏览器端使用生产静态资源预览。                                    |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`                               | Rust 格式检查通过。                                                                                          |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml --all-targets`                 | Rust 全目标编译检查通过。                                                                                    |
| `cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | Rust 静态分析通过。                                                                                          |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml`                                | 5 项通过，覆盖持久化重开、事务回滚、旧版升级、未来版本保护、目录创建和失败恢复。                             |
| `pnpm desktop:dev`、`pnpm test:desktop`                                                   | 核对了真实 Win32 窗口句柄。通过实际 WebView2 IPC 验证四页导航、应用数据目录和版本 1 的 SQLite 文件。         |
| 对桌面应用数据库执行只读 SQLite 查询                                                      | `user_version=1`，`storage_format=englishreader`，`integrity_check=ok`。应用日志和六个规定数据目录均已创建。 |

### Windows 测试构建

`pnpm desktop:build` 成功生成发布模式的 x64 程序与 NSIS 3.13 安装包。首次打包下载 NSIS 超时。按 Tauri 固定版本的校验值确认工具和插件归档后，使用标准工具缓存重跑通过。

| 产物（相对于 `src-tauri/target/release/`）      |     字节数 | SHA-256                                                            |
| ----------------------------------------------- | ---------: | ------------------------------------------------------------------ |
| `englishreader.exe`                             | 11,145,216 | `78e5a76f19e3098a79f6d6ea78c4812513ceb70be3b89b5e307cba71f7ca77be` |
| `bundle/nsis/EnglishReader_0.1.0_x64-setup.exe` |  2,884,559 | `5d32e6e17a33451b291c5fcc0da2ccab258fbd8b552a5e4037515654b5f0aac3` |

直接启动发布模式的可执行文件，核对真实 Win32 窗口及 WebView2 的 `http://tauri.localhost/` 页面。`pnpm test:desktop` 在开发版和发布版均已通过，覆盖四页导航、真实 IPC 和本地数据目录。Rust 的持久化测试在独立临时数据库中写入、关闭连接、重开并读取。

阶段 0 的环境、桌面启动、导航、数据目录、SQLite 持久化、类型检查、Rust 编译、静态分析、单元测试、Windows 测试构建和文档验收全部通过。本机无已知阶段 0 阻塞。GitHub Actions 已配置，当前仓库尚无远程地址，托管流水线运行待验证。安装程序在干净 Windows 设备上的运行、签名、免安装压缩包和 GitHub Releases 发布安排在阶段 9。

## 阶段 1

验收日期为 2026-12-10。由阶段 0 检查点 `994eaa21919e3ab6b3ce3ab99b494f51d0415418` 增量开发。在 Windows 11 专业版 x64 及 WebView2 158.0.4370.61 上验收了 EnglishReader 0.2.0 的真实窗口。原样保留迁移 `0001_app_metadata.sql`，新增 `0002_library.sql`，数据库 `user_version` 从 1 升至 2，保留了版本 1 元数据。

### 测试与产物

| 命令                                                                                      | 本机结果                                                                      |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile --offline`                                                | 通过                                                                          |
| `pnpm format:check`、`pnpm lint`、`pnpm typecheck`                                        | 全部通过                                                                      |
| `pnpm test`                                                                               | Vitest 15 项通过，含阶段 0 的 14 项及坐标往返测试                             |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`                               | 通过                                                                          |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml --all-targets`                 | 通过                                                                          |
| `cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过                                                                          |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml`                                | 8 项通过，覆盖阶段 0 数据保留、迁移回滚、中文及长路径、去重、持久化和中断清理 |
| `pnpm test:e2e`                                                                           | Playwright 浏览器回归 2 项通过                                                |
| `pnpm test:desktop`                                                                       | 阶段 0 桌面冒烟 1 项通过，使用版本 2 迁移后的数据库                           |
| `pnpm test:windows`                                                                       | 发布版完整原生场景通过，耗时 31.4 秒                                          |
| `pnpm desktop:build`                                                                      | Windows x64 发布构建与 NSIS 3.13 安装包通过                                   |

测试使用 `tests/fixtures/generate.py` 生成的 8 份自制样本，覆盖单栏、双栏、目录、数学公式与图表、扫描版、360 页、密码保护、损坏 PDF 和伪装成 PDF 的文本。单栏样本使用中文及 `&`、`#` 文件名。发布版进程的外网 DNS 与外部 URL 请求均被阻断，保留 Tauri 本地资源和 IPC。Windows 系统网络配置保持原样。

| 验收项                           | 本机结果                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------- |
| 1. 导入后本地保存                | 原生选择窗口和 OLE 拖拽均通过，按 SHA-256 核对应用副本                        |
| 2. 重复导入不重复存储            | 通过，重复计数为 1，副本数量不变                                              |
| 3. 重启书架保留                  | 通过，重启后新书名和记录仍存在                                                |
| 4. 删除外部原件后继续阅读        | 通过，读取应用副本                                                            |
| 5. 删除书架文档保护原件          | 通过，弹窗确认删除，外部源文件字节一致                                        |
| 6. 原始版式                      | 通过，核对单栏、双栏位置、带公式和图表页面、扫描图像                          |
| 7. 翻页、跳转、缩放、旋转        | 通过，覆盖连续阅读、单页、自定义缩放及页面适应                                |
| 8. 文本层对齐及复制              | 通过，放大并旋转后核对字形像素与文本层边界，可复制到 Windows 剪贴板           |
| 9. 目录、全文搜索、书签          | 通过，核对目录跳转、4 个搜索匹配及高亮、书签跳转和删除                        |
| 10. 阅读状态恢复                 | 通过，关闭阅读窗口并重开，核对第 3 页、页内位置、140% 缩放和单页模式          |
| 11. 大型 PDF 按需渲染            | 通过，5 轮实测最多保留 10 个 Canvas，关闭阅读器后为 0，未观察到工作集持续上升 |
| 12. 文档切换无旧内容             | 通过，切换到双栏样本后没有旧文本层                                            |
| 13. 离线功能                     | 通过，完整原生场景在被测 WebView 外网隔离下运行                               |
| 14. 阶段 0 回归                  | 通过，既有 Vitest、Rust、浏览器和桌面测试均通过                               |
| 15. Windows 发布版与真实阅读窗口 | 通过，核对 Win32 窗口句柄以及发布版本地 WebView                               |

### 360 页实测

样本为 43,890,164 字节（41.86 MiB），每页包含独立图片和可选文字。从点击原生导入按钮到书架出现记录为 2.05 秒，包含文件选择器的自动操作。从点击书卡到首屏 Canvas、文本层及对应字形像素可用为 0.90 秒。每轮在相同的 8 个页码跳转并滚动，共 5 轮。

| 采样点   | 页面 JS 堆（垃圾回收后） | 应用与 WebView2 子进程工作集之和 | 页面 Canvas |
| -------- | -----------------------: | -------------------------------: | ----------: |
| 首屏     |                 5.71 MiB |                       739.39 MiB |           2 |
| 第 1 轮  |                 6.59 MiB |                       772.65 MiB |          10 |
| 第 2 轮  |                 6.73 MiB |                       771.20 MiB |          10 |
| 第 3 轮  |                 6.76 MiB |                       780.37 MiB |          10 |
| 第 4 轮  |                 6.79 MiB |                       779.08 MiB |          10 |
| 第 5 轮  |                 6.82 MiB |                       775.19 MiB |          10 |
| 返回书架 |                 6.42 MiB |                       733.53 MiB |           0 |

工作集为进程之和，包含共享页，用于同一次运行内的趋势比较。测试输出见 `test-results/phase-1/performance.json`，书架、双栏阅读和图表页截图在同一目录。长期压力测试安排在后续综合测试。

| 产物（相对于 `src-tauri/target/release/`）      |     字节数 | SHA-256                                                            |
| ----------------------------------------------- | ---------: | ------------------------------------------------------------------ |
| `englishreader.exe`                             | 15,024,640 | `8062878cd058bc33e05528e333130a4c3485ce776bdadc4c8381e03b8fd4b090` |
| `bundle/nsis/EnglishReader_0.2.0_x64-setup.exe` |  5,739,462 | `1a5231a4ba7b9687dab394016540c67520691beeba6d770b210b2ba433671a1b` |

本机阶段 1 无已知阻塞。磁盘写满由 I/O 错误映射和临时文件清理处理，未做真实磁盘写满试验。GitHub Actions 托管运行、干净 Windows 设备安装和签名仍待对应阶段验证。

## 阶段 2

2026-12-10 在 Windows 11 x64 验证 `0.3.0`，基线为阶段 1 提交 `cb5cdd5f8bf1ac45c60b43099ebe5fde3f7647b9`。应用在本地后台提取 PDF.js 文本、恢复常见单双栏阅读顺序、建立段落及句词索引，通过 PDF 页坐标定位文本。书架展示状态及失败重试。调试面板支持边界框、顺序、原始与规范化文本、低置信度区域、命中 ID、跳转和 JSON 导出。扫描页继续由 PDF.js 显示，整本无文本时书架提示无索引。

SQLite `user_version` 从 2 升至 3，现有迁移原样保留。新增 `analysis_jobs`、`analysis_pages`、`analysis_paragraphs`、`analysis_page_index`、`analysis_sentences` 和 `analysis_words`，当前解析器版本为 1。文档删除级联清理解析数据。数据模型和坐标机制见 [技术架构](ARCHITECTURE.md)。

### 样本和人工核对

- `analysis-layout.pdf` 由 `tests/fixtures/analysis.py` 生成，4 页包含单栏、倒序绘制的双栏正文、跨栏标题与摘要、图表公式、页眉页脚、脚注、参考文献、连字、重复词、跨行断词、跨页句和扫描页。生成器独立定义 18 个阅读顺序锚点、7 个句界、10 个词形和 3 组 PDF 原坐标真值。另复用阶段 1 的 360 页样本和独立扫描版。
- 对论文 UniGen 的第 1、2 页和 OpenStax《Calculus Volume 1》的 PDF 第 47 页（本地摘录第 2 页），先查看实际渲染页面并人工记录阅读顺序锚点，再与索引结果比对。论文第 1 页 6/6、第 2 页 6/6、教材 7/7，共 22 个锚点和 19 对相邻顺序检查，19/19（100%）。这一比例仅描述所选锚点间的阅读顺序。论文使用 CC BY 4.0，教材样本按文件中标注的 CC BY-NC-SA 条款仅用于本地测试，参考 PDF 未纳入仓库。 [ACL 论文](https://aclanthology.org/2024.emnlp-main.1/) · [OpenStax PDF](https://assets.openstax.org/oscms-prodcms/media/documents/CalculusVolume1-OP.pdf)
- 已见错误包括论文标题的小型大写字样 `UNIGEN` 被拆为 `UNIG EN`，教材部分分数的分母脱离所在式子。PDF 页面显示和原始项仍可检查。复杂公式、表格单元格语义、非标准字体和歧义断词仍可能出现解析错误。审查锚点在 `tests/fixtures/analysis-reference-anchors.json`，本机输出在 `test-results/phase-2/reference-audit.json`。

### Windows 发布版 360 页实测

使用 43,890,164 字节的阶段 1 自制大文件，在 Windows 11 专业版 26H2 x64、WebView2 158.0.4370.61、原生 96 DPI 下测试。外部网络请求在被测 WebView 阻断。计时和采样见 `test-results/phase-2/dpi-96/performance.json`。

| 项目                       | 实测                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 点击原生导入到书架记录可读 | 2.73 秒，包含文件选择器操作                                                                                             |
| 书架记录可读到解析完成     | 4.16 秒，平均 11.56 毫秒/页，约 4,790 字符/秒                                                                           |
| 提取及索引批次的累计计时   | 2.41 秒，平均 6.69 毫秒/页，约 8,276 字符/秒                                                                            |
| 文本与索引量               | 19,944 字符、720 段、720 句、2,880 次单词出现                                                                           |
| SQLite 空间                | 已分配数据页增加 3,547,136 字节（3.38 MiB），原始和段落 JSON 共 1,194,061 字节。复用了空闲页，数据库文件长度增加 0 字节 |
| Windows 工作集峰值         | 925.41 MiB，首次采样为 638.97 MiB，共 6 次采样。为应用及 WebView2 后代进程工作集之和，包含共享页                        |
| 鼠标命中处理               | 17 次，中位数 0.50 毫秒，范围 0.20–0.80 毫秒，含位置转换和目标查询，单击另有 275 毫秒事件仲裁等待                       |
| 缓存单页 IPC               | 6 次，中位数 8.62 毫秒，范围 6.21–15.05 毫秒                                                                            |
| 解析期间 UI                | 提取完成 16/360 页时操作书架搜索，输入至确认显示用时 16.94 毫秒，确认时仍在提取                                         |
| 中断恢复                   | 关闭软件时 SQLite 已提交 184 页，重启后恰好 360 条页面记录                                                              |

### 测试与构建

| 命令                                                                                                                                                  | 结果                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`、`pnpm lint`、`pnpm typecheck`                                                                                                    | 全部通过                                                                                                                          |
| `pnpm test`                                                                                                                                           | Vitest 18 项通过                                                                                                                  |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`cargo check --locked --manifest-path src-tauri/Cargo.toml --all-targets`                | 通过                                                                                                                              |
| `cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`、`cargo test --locked --manifest-path src-tauri/Cargo.toml` | Clippy 通过，Rust 测试 9 项通过                                                                                                   |
| `pnpm test:e2e`、`pnpm test:desktop`                                                                                                                  | 浏览器 2 项和 Win32 桌面冒烟 1 项通过                                                                                             |
| `pnpm test:windows`                                                                                                                                   | 阶段 1 的完整发布版原生 PDF 场景 1 项通过，27.9 秒                                                                                |
| `pnpm test:analysis`                                                                                                                                  | 96 DPI 和 144 DPI 原生桌面场景各 1 项通过，分别耗时 44.4 和 45.7 秒。核对 Win32 窗口句柄、WebView2 本地地址、原生导入和 JSON 保存 |
| `pnpm desktop:build`                                                                                                                                  | Windows x64 发布构建及 NSIS 打包通过                                                                                              |

| 产物（相对于 `src-tauri/target/release/`）      |     字节数 | SHA-256                                                            |
| ----------------------------------------------- | ---------: | ------------------------------------------------------------------ |
| `englishreader.exe`                             | 15,330,304 | `d09fdfa9aa47c882e6b848836a25f4cfed8a76373af5747d49ecb00333c8cf4f` |
| `bundle/nsis/EnglishReader_0.3.0_x64-setup.exe` |  5,838,609 | `e75d8fd25e2c5ee15f5de582defdb9d9a81346c938282f475c7bb45707d2ebb0` |

单词、句子和段落的实际 Windows 截图分别为 `test-results/phase-2/dpi-96/words.png`、`sentences.png`、`paragraphs.png`，同一目录有原始性能数据。原生保存的解析文件位于 `test-results/phase-2/structured.json`。144 DPI 的记录另存为 `test-results/phase-2/performance-144dpi.json`。测试结束后已恢复原来的 100% 系统显示缩放。

### 逐项验收

| 项目                              | 本机结果                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1. 单栏阅读顺序                   | 通过，自制样本的单栏锚点和章节顺序符合真值                                                           |
| 2. 双栏不混读                     | 通过，自制样本倒序绘制仍读完左栏再读右栏，真实论文代表页锚点顺序符合人工记录                         |
| 3. 跨栏标题和摘要                 | 通过，跨栏部分与两栏正文的相对顺序符合真值                                                           |
| 4. 断词合并与坐标                 | 通过，`infor-` 和 `mation` 对应同一出现 ID，保留两个坐标区域                                         |
| 5. 复合词连字符                   | 通过，`state-of-the-art` 作为一个出现记录                                                            |
| 6. 缩写和小数                     | 通过，学术缩写、版本号和小数位于预定句界内                                                           |
| 7. 跨行与跨页句子                 | 通过，完整规范化句子及逐行、逐页区域符合真值                                                         |
| 8. ID 与上下文                    | 通过，按出现 ID 查询所属句、段及相邻句                                                               |
| 9. 重复单词                       | 通过，两个 `approach` 分别点击得到不同 ID                                                            |
| 10. 单击命中                      | 通过，检查普通单词、比例字形和跨行断词                                                               |
| 11. 双击命中                      | 通过，完整句子稳定显示，延时单击不会覆盖结果                                                         |
| 12. 空白位置                      | 通过，页边和两词之间的空格都返回空命中                                                               |
| 13. 75% / 100% / 150% / 200% 缩放 | 通过，逐组验证独立的鼠标命中结果                                                                     |
| 14. 0° / 90° / 180° / 270° 旋转   | 通过，和四档缩放交叉测试，共 16 组                                                                   |
| 15. 滚动与虚拟化                  | 通过，滚动定位到跨页句，在单页模式卸载首屏文本层后返回，仍能命中                                     |
| 16. Windows DPI                   | 通过，`GetDpiForWindow` 实测 96 和 144，WebView2 像素比分别为 1 和 1.5，两种系统设置均通过 16 组命中 |
| 17. 重启缓存                      | 通过，重启后状态完成，索引 ID 一致                                                                   |
| 18. 中断恢复                      | 通过，从已写入的检查点完成 360 页，页记录无重复                                                      |
| 19. 级联清理                      | 通过，Rust 测试验证六张表记录归零，桌面环境 SQLite 外键检查通过                                      |
| 20. 无文本页                      | 通过，混合 PDF 的扫描页为空文本项，独立扫描版提示无索引                                              |
| 21. 大文件解析期间可操作          | 通过，360 页首次解析期间实测完成书架搜索输入                                                         |
| 22. 原生选择、复制和搜索          | 通过，鼠标拖动产生文本选择，Ctrl+C 写入 Windows 剪贴板，PDF 搜索仍显示匹配高亮                       |
| 23. 阶段 0 和阶段 1 回归          | 通过，Vitest、Rust、浏览器、原生窗口冒烟及完整阶段 1 PDF 回归均通过                                  |
| 24. Windows 发布构建与真实窗口    | 通过，x64 可执行文件与 NSIS 安装程序生成，原生桌面验证定位及保存                                     |

阶段 2 本机验收 24 项通过。真实复杂 PDF 的特殊排版识别限制见人工核对记录。
