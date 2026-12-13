# EnglishReader

EnglishReader 是面向中文用户的免费、开源 Windows 英文 PDF 阅读器。应用保留 PDF 原始版式，提供 AI 全文翻译、本地英汉词典、英美离线发音、中英对照和 AI 伴读。

## 下载和安装

Windows x64 提供 EXE 安装版和 ZIP 免安装版。双击安装程序，或解压整个 ZIP 后运行 `englishreader.exe`。需要 WebView2 Runtime，使用在线 API 无需开发工具或本地模型。未签名的安装包可能触发 Windows SmartScreen 提示。 [安装和 WebView2](docs/USER_GUIDE.md) · [发布状态](docs/RELEASE.md)

[下载 EnglishReader 1.0.0](https://github.com/kuangzyyy/EnglishReader/releases/tag/v1.0.0)

## 开始使用

首次启动可跟随交互式引导打开《The Arrow and the Song》，用随软件提供的中文译文体验查词、查句和中英对照。

使用全文翻译或伴读时，在「软件设置 → AI 服务」选择服务商、填写 Base URL、API 密钥和模型名称，再测试连接。密钥由 Windows 凭据管理器保存。在线模型服务可能产生费用，ChatGPT 会员与 OpenAI API 分别计费。 [接口、费用和隐私](docs/AI.md)

导入后，书架显示文本解析和翻译任务的进度。点击书卡进入任务，确认发送范围并开始翻译。全部目标完成后可进入正式阅读，也可先「预览原始 PDF」。无文本层的扫描页支持原文预览。密码保护的 PDF 需先解密。

- 单击 PDF 单词打开本地词典。双击单词查看完整句子的本地译文，支持逐句切换、定位原文和复制中英文。
- 点亮查词窗口的星形可收藏词典原形。生词本支持离线英文与中文搜索、英美发音和批量管理，可保存 CSV、Excel 和 A4 PDF，也可直接打印。 [生词本与导出说明](docs/VOCABULARY.md)
- 在工具栏选择「中英对照」。右侧按文档顺序显示已缓存的译文。点击中文句子或段落类别可定位 PDF，拖动垂直分隔条可调整宽度。
- 「同步滚动」默认开启。关闭后两侧可独立滚动，点击定位仍然可用。中文字号和阅读位置按文档保存。
- 查句和对照阅读直接读取 SQLite。更换模型或删除 API 密钥后，已有译文可以继续离线阅读。
- 「AI 伴读」有三种引用模式。可以不引用文档、引用选中的一个或多个片段，或引用全文。仅按发送、重试或重新生成时访问服务。全文过长时会提示缩小引用范围或更换模型。 [伴读使用和数据范围](docs/COMPANION.md)
- 外观支持浅色、深色及跟随系统。PDF 保留原始颜色。设置可导出和恢复本地数据备份，备份保留已保存译文，API Key 由系统凭据管理器独立保存。
- 普通阅读快捷键包括 Ctrl+O 导入、Ctrl+F 搜索、Ctrl+C 复制、Ctrl++/Ctrl+- 缩放、Ctrl+D 书签、F11 全屏和 Esc 退出临时界面。

## 界面

![Windows 免安装版中的原始 PDF 和本地句子译文](docs/images/reader-light.png)

[深色中英对照](docs/images/reader-dark.png) · [首次引导的单击查词步骤](docs/images/tour-lookup.png)

## 隐私、限制和许可

书架、PDF、译文、生词及伴读历史存放在本机。只有确认翻译或主动发送伴读时，相关文本才会发给所选服务商。已经翻译完成的文档可以离线阅读。

软件不支持 OCR。扫描件可预览，复杂表格、公式和特殊排版可能影响文本提取或翻译。本地词典覆盖范围有限，查不到的词会明确标明。

真实远程 HTTPS API 尚未完成专项验证，已有回归使用本机模拟服务。当前在 Windows 11 x64 开发机验证了免安装启动和安装程序首屏。干净 Windows 环境的完整安装、首次部署 WebView2 和卸载仍待验证。 [验收记录](docs/PROGRESS.md)

项目代码采用 [MIT 许可证](LICENSE)。随包字体、数据及独立语音程序适用各自条款。 [第三方许可](THIRD_PARTY_NOTICES.md)

## 从源码构建

本项目以 Windows x64 为构建和验证目标。开发需要 [Node.js 24 LTS](https://nodejs.org/en/download/archive/v24.22.3)、pnpm 11.25.0、[Rustup](https://rustup.rs/)、Visual Studio C++ Build Tools（x64 MSVC 和 Windows SDK）以及 WebView2 Runtime。详见 [Tauri 官方前置要求](https://v2.tauri.app/start/prerequisites/)。`rust-toolchain.toml` 固定 Rust 版本和所需组件。

```powershell
npm install --global pnpm@11.25.0  # 已有固定版本可省略
rustup toolchain install 1.100.1-x86_64-pc-windows-msvc --profile minimal --component rustfmt,clippy
rustup show active-toolchain
pnpm install --frozen-lockfile
pnpm resources:prepare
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
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/package-windows.ps1
```

构建输出到 `src-tauri/target/release/`，打包文件和哈希写入 `release/1.0.0/`。许可证及署名见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

开发构建使用 Python 3.12+ 准备词典，并通过 CMake 和 MSVC 构建离线语音。首次准备会下载固定版本的上游数据及语音源码，校验后保存在工作区缓存。直接运行发布版 exe 时请保留同目录的 `offline` 文件夹。安装包会自动部署这些资源。 [词典构建及资源](docs/DICTIONARY.md) · [随包授权](resources/THIRD_PARTY.md)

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

阅读器支持 Ctrl 滚轮缩放、方向键翻页和工具栏「专注阅读」。选中文本后可使用 Ctrl+C 复制。

在阅读器按 **Ctrl+Alt+I** 可打开解析调试浮层。浮层可以切换坐标框和阅读顺序，单击查看单词 ID，双击查看句子 ID，按 ID 跳转或导出 JSON。调试浮层保留页面原有布局与原生选择。

阶段 2 的测试复用阶段 1 的 `.tmp/pdf-fixtures`，并需要两个带署名的公开参考 PDF。它们只用于本地验收。

```powershell
New-Item -ItemType Directory -Force .tmp/pdf-stage2/references | Out-Null
curl.exe -fL https://aclanthology.org/2024.emnlp-main.1.pdf -o .tmp/pdf-stage2/references/acl-2024.pdf
curl.exe -fL https://assets.openstax.org/oscms-prodcms/media/documents/CalculusVolume1-OP.pdf -o .tmp/pdf-stage2/references/openstax-calculus.pdf
python tests/fixtures/analysis.py .tmp/pdf-stage2 --calculus-source .tmp/pdf-stage2/references/openstax-calculus.pdf
pnpm desktop:build
pnpm test:analysis
```

要验收实际 Windows 显示缩放，在系统显示设置中选定缩放，退出旧测试窗口，在启动测试前设置 `$env:ENGLISHREADER_EXPECT_WINDOW_DPI`。例如 100% 对应 `96`，150% 对应 `144`。测试读取原生窗口 DPI 并校验 WebView2 的像素比例。未设置变量时，测试还会以 WebView2 的 1.5 倍像素比复查定位。

阶段 3 原生验收复用前两阶段的测试 PDF，并为 WASAPI 验证安装本机测试依赖。临时测试文件放在工作区内。

```powershell
New-Item -ItemType Directory -Force .tmp/stage3 | Out-Null
curl.exe -fL https://aclanthology.org/2024.emnlp-main.2.pdf -o .tmp/stage3/dense-multi-news.pdf
python -m pip install --target .tmp/stage3/audio-test-tools -r tests/dictionary/requirements.txt
python tests/dictionary/audit.py
pnpm test:dictionary
```

可设置 `$env:ENGLISHREADER_TEST_EXE` 指向实际安装目录的 exe。测试从 Windows 的默认播放设备抓取短时 WASAPI 回环数据，验证两个口音发音。项目文档见 [产品需求](docs/REQUIREMENTS.md)、[技术架构](docs/ARCHITECTURE.md)、[开发路线](docs/ROADMAP.md)和[验收记录](docs/PROGRESS.md)。应用代码采用 [MIT 许可证](LICENSE)。

阶段 4 的 Windows 流程需要关闭正在使用同一书架的其他窗口。先生成测试 PDF 并构建发布版，然后依次运行 Mock 故障测试和密集文档基准。测试会通过原生文件选择器导入夹具，运行后清理夹具和临时凭据。

```powershell
$env:PYTHONPATH = (Resolve-Path '.tmp/pdf-test-tools').Path
python tests/fixtures/translation.py
pnpm desktop:build
pnpm exec playwright test --config playwright.translation.config.ts tests/translation/windows.spec.ts
pnpm exec playwright test --config playwright.translation.config.ts tests/translation/benchmark.spec.ts
```

真实 DPI 回归需要依次将 Windows 显示缩放设为 100% 和 150%，对应将 `ENGLISHREADER_EXPECT_WINDOW_DPI` 设为 `96` 和 `144`，每次运行下方 DPI 用例。它会重新解析同一份文件并比较结构摘要。真实模型用例使用本机回环地址和已下载模型，另行运行。

```powershell
pnpm exec playwright test --config playwright.translation.config.ts tests/translation/dpi.spec.ts
$env:ENGLISHREADER_LOCAL_AI_URL = 'http://127.0.0.1:11434/v1'
$env:ENGLISHREADER_LOCAL_AI_MODEL = 'qwen3:8b'
pnpm exec playwright test --config playwright.translation.config.ts tests/translation/real.spec.ts
```

真实模型测试可通过 `ENGLISHREADER_LOCAL_AI_DENSE_FILE` 加入获准处理的密集英文 PDF 或节选。若服务支持 `prefixItems`，可在应用中开启 JSON Schema 严格输出，降低模型遗漏编号和字段的概率。先用一份短文确认模型和接口兼容性。 [协议与验收说明](docs/AI.md)

阶段 5 发布版用例使用阶段 1 至 4 的 PDF 样本，另生成含重复句子和不等长中英文段落的测试夹具。译文由本机 Mock 服务写入，带有「测试译文」标记。用例统计正式阅读操作的新增请求，并输出截图和性能 JSON 至 `test-results/phase-5/`。在 Windows 显示缩放 100% 和 150% 下分别运行，设置对应的实际 DPI。

```powershell
$env:PYTHONPATH = (Resolve-Path '.tmp/pdf-test-tools').Path
python tests/fixtures/bilingual.py
$env:ENGLISHREADER_EXPECT_WINDOW_DPI = '96' # Windows 缩放 150% 时填 144
pnpm exec playwright test --config playwright.reading.config.ts
```

阶段 6 的原生验证使用项目自制 PDF 和本机 Mock。先准备阶段 5 夹具，再生成伴读 PDF。真实模型用例只连接指定的本机回环服务。

```powershell
python tests/fixtures/companion.py
pnpm exec playwright test --config playwright.companion.config.ts tests/companion/windows.spec.ts
$env:ENGLISHREADER_LOCAL_AI_URL = 'http://127.0.0.1:11434/v1'
$env:ENGLISHREADER_LOCAL_AI_MODEL = 'qwen3:8b'
pnpm exec playwright test --config playwright.companion.config.ts tests/companion/real.spec.ts
```

阶段 7 桌面验收使用项目自制 PDF、随包真实词条和 Windows 音频回环。关闭占用同一书架的窗口，按前文准备 PDF 和音频测试依赖，再运行发布版用例。用例通过 Windows 原生对话框保存导出文件，结束后清理新增的词条与 PDF。性能及原生截图保存在 `test-results/phase-7/`。

```powershell
pnpm desktop:build
pnpm exec playwright test --config playwright.vocabulary.config.ts
```

阶段 8 的优化测试运行在 Windows 发布程序上。先按前文准备阶段 4 至阶段 6 的 PDF，再依次运行 100 轮 Mock 伴读、窄窗口检查及两小时混合阅读。各项复用同一书架时按顺序执行。耐久运行期间保持系统显示比例和测试窗口。原始输出位于 `test-results/phase-8/`。 [指标、提示词及实验限制](docs/OPTIMIZATION.md)

```powershell
pnpm exec playwright test --config playwright.optimization.config.ts companion.spec.ts
pnpm exec playwright test --config playwright.optimization.config.ts narrow.spec.ts
pnpm exec playwright test --config playwright.optimization.config.ts endurance.spec.ts
```

五类 PDF 解析实验复用阶段 2 和 3 的授权样本以及阶段 4 自制夹具。OpenStax 教材只截取 1.3 节，三份补充样本生成独立的测试副本。浏览器实验以本机样本模拟文件读取，继续使用项目自带的 PDF.js Worker、字体、测量和索引模块。

```powershell
$env:PYTHONPATH = (Resolve-Path '.tmp/pdf-test-tools').Path
python tests/fixtures/optimization.py
pnpm exec playwright test --config playwright.parser.config.ts
```
