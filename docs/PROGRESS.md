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
