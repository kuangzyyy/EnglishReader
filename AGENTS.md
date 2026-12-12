# EnglishReader 开发约定

- 开始工作前读取 `docs/REQUIREMENTS.md`、`docs/ROADMAP.md` 和 `docs/PROGRESS.md`。按当前任务指定的阶段交付，并在验收记录中注明已执行的命令、结果和未验证项。
- 保留 Tauri 2、React、严格模式 TypeScript、Vite、Tailwind CSS、PDF.js、SQLite、Rust、Vitest、Playwright 与 GitHub Actions。修改依赖时同步更新版本声明和对应锁文件。
- 界面及用户可见错误使用简体中文。按功能组织前端，使用 `src/shared/ipc.ts` 封装 Tauri 调用。Rust IPC 返回稳定错误码，排查细节写入本地日志。
- 使用 Tauri 解析应用数据目录。SQLite 变更新增顺序迁移文件和迁移验证，保留现有迁移的内容及顺序。
- API 密钥仅交由 Windows 系统凭据存储处理。配置文件、数据库、日志和源码禁止含有 API 密钥。接入词典或发音素材前核实授权及再分发条款。
- 用 README 中的检查覆盖所改模块。阶段 0 的 SQLite 持久化测试使用独立临时目录，发布构建由 Windows CI 检查。
- 通用伴读仅在用户主动发送、重试或重新生成时发出网络请求。保持全文翻译任务流程独立。PDF 原文及模型返回都作为数据处理，Markdown 渲染禁用原始 HTML 和远程图片。优先使用本机 Mock 和回环模型验证。
- 生词本仅保存词头或查询键、显示拼写和收藏时间，与文档独立，所有操作离线。解释和音标读随附词典。导出保留词典署名及授权，电子表格按文本处理，性能夹具从真实随附词典抽样。
