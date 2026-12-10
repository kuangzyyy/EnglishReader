# EnglishReader

EnglishReader 是面向中文用户的开源 Windows 英文 PDF 阅读器。它保留 PDF 原始版式，后续将提供本地查词、AI 语境释义、全文翻译和阅读辅助。

当前版本 `0.2.0` 对应阶段 1。可以从 Windows 文件选择窗口或通过拖拽批量导入 PDF。书架支持查找、排序、改名和删除，阅读器支持原始页面阅读、目录、缩略图、全文搜索、文字选择、书签和恢复阅读位置。

阶段 1 可以直接打开未翻译的 PDF，全文处理准入安排在阶段 4。扫描页可查看页面，文字搜索需要 PDF 文本层。密码保护的 PDF 会提示用户先解密。生词本和 AI 设置为后续阶段入口。

## Windows 开发

本项目以 Windows x64 为构建和验证目标。开发需要 [Node.js 24 LTS](https://nodejs.org/en/download/archive/v24.22.3)、pnpm 11.25.0、[Rustup](https://rustup.rs/)、Visual Studio C++ Build Tools（x64 MSVC 和 Windows SDK）以及 WebView2 Runtime。详见 [Tauri 官方前置要求](https://v2.tauri.app/start/prerequisites/)。`rust-toolchain.toml` 固定 Rust 版本和所需组件。

```powershell
npm install --global pnpm@11.25.0  # 已有固定版本可省略
rustup toolchain install 1.100.1-x86_64-pc-windows-msvc --profile minimal --component rustfmt,clippy
rustup show active-toolchain
pnpm install --frozen-lockfile
pnpm desktop:dev
```

`pnpm desktop:dev` 启动 Vite 和真实的 Windows 桌面窗口。运行 `pnpm dev` 可在浏览器调试界面，桌面存储功能需要 Tauri。

## 检查与测试构建

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo check --locked --manifest-path src-tauri/Cargo.toml --all-targets
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
pnpm desktop:build
```

Windows 测试构建输出到 `src-tauri/target/release/`，NSIS 安装程序在 `bundle/nsis/` 下。安装程序在需要时下载 Microsoft WebView2 运行时。正式签名、免安装包发布和干净 Windows 设备验收安排在阶段 9。

真实窗口冒烟测试使用 WebView2 调试端口。在一个 PowerShell 终端执行以下命令，在另一个终端运行 `pnpm test:desktop`。测试后关闭测试窗口和第一个终端。

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1'
pnpm desktop:dev
```

真实 Windows PDF 验收会自行启动和关闭发布版窗口。运行前关闭同一书架正在使用的测试窗口。Python 仅用于生成本项目的测试夹具。

```powershell
python -m pip install --target .tmp/pdf-test-tools -r tests/fixtures/requirements.txt
$env:PYTHONPATH = (Resolve-Path .tmp/pdf-test-tools).Path
python tests/fixtures/generate.py .tmp/pdf-fixtures
pnpm desktop:build
pnpm test:windows
```

阅读器支持 Ctrl+F 搜索、Ctrl+D 添加书签、Ctrl 滚轮缩放、方向键翻页和 F11 专注模式。选中文本后可使用 Ctrl+C 复制。

项目文档见 [产品需求](docs/REQUIREMENTS.md)、[技术架构](docs/ARCHITECTURE.md)、[开发路线](docs/ROADMAP.md)和[验收记录](docs/PROGRESS.md)。项目采用 [MIT 许可证](LICENSE)。
