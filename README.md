# 梨简 PearEdit

> **极简纯文本编辑器** — 克制 · 轻盈 · 专注 · 原生

**梨简 PearEdit** 是一款基于 **Tauri 2.0 + Rust + CodeMirror 6 + React/TypeScript** 打造的 Windows 轻量纯文本编辑器。面向日常 `.txt`、`.md`、`.log`、`.conf`、`.json`、`.yaml` 等纯文本与配置文件阅读写作场景，追求**零干扰的原生质感、秒开响应、极小体积与可靠的中文编码识别**。

---

## 核心特性

### 克制轻盈的原生界面
- **无边框 Win11 Mica 窗口**：隐藏传统标题栏，38px 集成式标题栏搭配留白克制的胶囊标签页，支持标签拖拽排序、右键菜单、中键关闭与 Win10 实色自动降级。
- **顶部路径面包屑栏**：紧贴标题栏下方的轻量路径导航条，点击任意父级目录直达 Windows 资源管理器，点击文件名高亮定位文件，右键一键复制完整路径，写作 Markdown 时实时显示当前所处标题章节。
- **独立多标签偏好设置（`Ctrl+,`）**：按「外观与排版」「编辑体验」「格式与编码」「快捷键与关于」分区呈现，支持实时排版预览、行高与字号调节、默认新建编码/换行符与保存时清理规则。
- **免打扰全屏（`F11`） & 双主题**：支持浅色 / 深色 / 跟随 Windows 系统自动切换（冷启动读取系统主题，不闪屏），并同步切换 Win11 Mica 深浅色调。

### 工业级中文编码与数据安全
- **中文 0 乱码自动识别**：Rust 后端集成 `chardetng` + `encoding_rs`，按 `UTF-32 BOM → UTF-8 BOM → UTF-16 BOM → 严格 UTF-8 → 无 BOM UTF-16（含中文评分）→ 头中尾三段采样中文优先` 顺序识别 `UTF-8`、`UTF-8 BOM`、`GBK`、`GB18030`、`GB2312`、`Big5`、`UTF-16 LE/BE`、`UTF-32 LE/BE`、`Shift_JIS`、`EUC-KR`、`Windows-1252`。
- **转换与重新解释分离**：状态栏编码菜单清晰区分「转换保存编码」与「以目标编码重新解释」，未保存文档重新解释前提供保护确认，绝不静默丢失草稿。
- **原子写入与三重数据保护**：
  - 同目录临时文件写入 → `fsync` → 原子替换，防止崩溃或磁盘满导致文件截断；
  - 外部修改冲突检测，防止覆盖其他程序刚保存的内容；
  - 非 Unicode 编码写入前检测不可映射字符（如 GBK 保存 Emoji），未确认绝不破坏原文件；
  - 自动拦截二进制文件与 >100 MB 超大文件，支持意外退出后的未保存文档恢复。

### 专注高效的编辑体验
- **CodeMirror 6 引擎**：虚拟滚动、多光标编辑、每标签独立撤销历史与滚动位置缓存（LRU 内存控制）、按键防抖零全量拷贝、>10 MB 自动切换大文件极速模式。
- **23 种语法按需异步分包**：纯文本、Markdown、JSON、YAML、INI、TOML、Shell、Batch、XML、HTML、JS/TS、CSS、Python、Rust、C/C++、Java/Kotlin、Go、Ruby、Lua、Dockerfile、Diff、SQL。
- **浮动查找与替换（`Ctrl+F` / `Ctrl+H`）**：区分大小写、全词匹配、正则安全校验（拦截嵌套量词卡顿）、实时匹配计数与可展开的「查看全部结果」跳转列表。
- **导航与效率工具**：`Ctrl+G` 跳转行、`Ctrl+Shift+O` Markdown 大纲侧边栏、`Ctrl+Shift+T` 恢复最近关闭标签、`Ctrl+P` 打印/另存为 PDF、单实例多文件打开与 Win32 Job Object 零孤儿 WebView2 进程。

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+N` / `Ctrl+O` | 新建标签页 / 打开文件 |
| `Ctrl+S` / `Ctrl+Shift+S` | 保存 / 另存为 |
| `Ctrl+W` / `Ctrl+Shift+T` | 关闭标签页 / 恢复最近关闭标签 |
| `Ctrl+Tab` / `Ctrl+1..9` | 切换标签页 |
| `Ctrl+F` / `Ctrl+H` | 查找 / 查找并替换 |
| `Ctrl+G` | 跳转到指定行 |
| `Ctrl+Shift+O` | 开关 Markdown 大纲侧边栏 |
| `Alt+↑` / `Alt+↓` | 上移 / 下移当前行 |
| `Ctrl+Shift+D` / `Ctrl+Shift+K` | 复制当前行 / 删除当前行 |
| `Alt+Z` / `Ctrl+L` / `Ctrl+Shift+I` | 自动换行 / 显隐行号 / 显隐不可见字符 |
| `Ctrl+,` | 打开偏好设置 |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 放大 / 缩小 / 重置字号 |
| `Ctrl+P` | 打印 / 导出 PDF |
| `F11` | 免打扰全屏模式 |

---

## 本地开发与构建

环境要求：Node.js 22+、Rust（MSVC 工具链）、Windows WebView2 Runtime。

```bash
# 安装依赖
npm install

# 启动桌面开发模式
npm run tauri:dev

# 仅构建前端
npm run build

# 运行 Rust 编码与原子写入单元测试
cd src-tauri && cargo test --lib

# 打包 Windows NSIS 安装包与便携版 EXE
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
