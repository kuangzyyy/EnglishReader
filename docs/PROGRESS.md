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
