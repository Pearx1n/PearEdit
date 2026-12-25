<div align="center">

<img src="docs/images/logo.png" width="128" height="128" alt="PearEdit Logo" />

# 梨简 · PearEdit

### 写字，就只是写字。

极简纯文本编辑器。克制、轻盈、专注、原生。

<p>
  <img src="https://img.shields.io/badge/Version-v1.1.0-16A34A?style=flat-square" alt="Version v1.1.0" />
  <img src="https://img.shields.io/badge/Core-Tauri%202.0%20%2B%20Rust-orange?style=flat-square" alt="Tauri 2.0 + Rust" />
  <img src="https://img.shields.io/badge/Editor-CodeMirror%206-blueviolet?style=flat-square" alt="CodeMirror 6" />
  <img src="https://img.shields.io/badge/Platform-Windows%2011-0078D4?style=flat-square" alt="Windows 11" />
  <img src="https://img.shields.io/badge/Size-2.82%20MiB%20NSIS%20%7C%203.90%20MiB%20Portable-10B981?style=flat-square" alt="2.82 MiB NSIS / 3.90 MiB Portable" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

**[下载最新版本](../../releases/latest)** · [问题反馈](../../issues)

</div>

---

## 为什么选梨简

记事本太简陋，IDE 太重。梨简站在中间，只做一件事：把纯文本写好。

- **原生质感。** 无边框 Win11 Mica 窗口，38px 集成标题栏，胶囊标签页。安装包仅 **2.82 MiB**（含 65 套分尺寸专属格式图标），零干扰，秒开。
- **中文 0 乱码。** GBK、GB18030、GB2312、UTF-16、UTF-32、Big5 自动识别。老文件打开就是对的，不用猜编码。
- **数据安全。** 原子写入、外部冲突检测、不可映射字符拦截。崩溃、断电、磁盘满，文件不截断。
- **大文件也快。** CodeMirror 6 虚拟滚动，10 MB 以上自动极速模式。日志再大，输入不卡。
- **免费开源。** MIT 协议。没有订阅，没有账号，没有云端。

<p align="center">
  <img src="docs/screenshots/main.png" width="860" alt="梨简主界面 — 浅色云母、路径面包屑与大纲" />
</p>

## 设计

### Mica。克制到只剩文字。

隐藏传统标题栏，集成式标题栏搭配留白克制的胶囊标签页，右侧仅保留搜索、偏好设置与视图菜单 3 个舒展图标。标签支持拖拽排序、右键菜单、中键关闭。Win10 自动实色降级。

浅色、深色、跟随系统。冷启动读取系统主题，不闪屏，Mica 深浅色同步切换。`F11` 免打扰全屏，屏幕上只剩你的字。

### 路径面包屑。一眼知道在哪。

标题栏下方轻量路径导航条。点击任意父级目录直达 Windows 资源管理器，点击文件名高亮定位，右键复制完整路径。写 Markdown 时，右侧实时显示当前所处标题章节。

### 偏好设置。分区，实时预览，一键默认。

`Ctrl+,` 打开独立多标签设置：外观与排版、编辑体验、格式与编码、**默认打开方式**、快捷键与关于。行高字号实时预览，默认编码与保存清理规则一次定好，还能在「默认打开方式」中按分类一键注册文件关联与 65 套专属格式图标，并直达 Windows 默认应用设置。

<p align="center">
  <img src="docs/screenshots/settings.png" width="760" alt="梨简偏好设置 — 四分区与实时排版预览" />
</p>

## 编码

### 打开，就是对的。

Rust 后端集成 `chardetng` + `encoding_rs`，按严格顺序识别：UTF-32 BOM → UTF-8 BOM → UTF-16 BOM → 严格 UTF-8 → 无 BOM UTF-16 中文评分 → 头中尾三段采样中文优先。

支持 UTF-8、UTF-8 BOM、GBK、GB18030、GB2312、Big5、UTF-16 LE/BE、UTF-32 LE/BE、Shift_JIS、EUC-KR、Windows-1252。几十年前的中文老文件，打开不乱码。

### 转换与重新解释。分得清清楚楚。

状态栏编码菜单明确区分「转换保存编码」与「以目标编码重新解释」。未保存文档重新解释前保护确认，绝不静默丢失草稿。

## 安全

### 保存，三重保护。

- **原子写入。** 同目录独占临时文件 → `fsync` → Windows 内核 `ReplaceFileW` 原子替换（保留原文件 NTFS ACL/权限）。崩溃或磁盘满，原文件完好。
- **外部冲突检测。** 结合修改时间、大小与 SHA-256 内容指纹检测外部修改或外部删除，绝不静默覆盖。
- **不可映射拦截。** GBK 保存 Emoji 这类存不下的字符，写盘前检测，未确认不破坏原文件。

二进制文件与 100 MB 以上超大文件自动拦截。意外退出后，未保存文档可恢复。单实例多文件打开，Win32 Job Object 托管，零孤儿 WebView2 进程。

## 编辑

### CodeMirror 6。快，且不吃内存。

虚拟滚动、多光标、每标签独立撤销历史与滚动位置缓存，LRU 内存控制。按键防抖零全量拷贝，10 MB 以上自动大文件极速模式。

23 种语法按需异步分包：纯文本、Markdown、JSON、YAML、INI、TOML、Shell、Batch、XML、HTML、JS/TS、CSS、Python、Rust、C/C++、Java/Kotlin、Go、Ruby、Lua、Dockerfile、Diff、SQL。

### 查找。浮动，不挡字。

`Ctrl+F` / `Ctrl+H` 浮动查找替换。大小写、全词、正则，嵌套量词卡顿自动拦截。按行聚合结果预览、行内高亮与多列快速定位，支持左右停靠切换与一键撤销批量替换。

`Ctrl+G` 跳行，`Ctrl+Shift+O` Markdown 大纲，`Ctrl+Shift+T` 恢复关闭标签，`Ctrl+P` 打印或导出 PDF。

### 瞬态操作反馈。看得见，不打扰。

采用 Windows 11 原生风格毛玻璃微胶囊，仅在复制、剪切、多行粘贴、撤销/重做、缩放字号、切换编码/换行符与保存等实际操作生效时原地轻柔浮现，并基于 CodeMirror 6 坐标实时避让正文、光标、选区与输入法候选框（底部 → 顶部 → 状态栏内嵌 → 专注模式静默四级降级）。

<p align="center">
  <img src="docs/screenshots/find.png" width="760" alt="梨简深色模式 — GBK 编码与浮动查找全部结果" />
</p>

### 专属文件图标。65 套分尺寸响应式设计，大小都清晰。

内置与软件图标完全同源的 **65 套分尺寸响应式文件图标**（覆盖全部 63 种语法扩展名 + `makefile` + 通用兜底 `file`，每套均含 16–256px 7 档多分辨率 `.ico`）：16/32px 小尺寸仅保留高对比度黑梨主体，64px 及以上大尺寸自动切换为大字号粗体小写格式标识（长名精简为 `prop` / `docker` / `make` / `md`），在资源管理器各种视图下都清爽易读。

<p align="center">
  <img src="docs/images/file-icons-overview.png" width="760" alt="梨简 PearEdit 65 套分尺寸响应式文件图标总览" />
</p>

## 技术规格

| 项目 | 规格 |
| --- | --- |
| 当前版本 | v1.1.0 |
| 核心架构 | Tauri 2.0 + Rust + React / TypeScript |
| 编辑引擎 | CodeMirror 6 |
| 支持平台 | Windows 11（Mica）；Win10 实色降级 |
| 编码识别 | `chardetng` + `encoding_rs`，13 种编码支持（11 种自动识别） |
| 语法高亮 | 23 种，按需异步分包 |
| 大文件 | >10 MB 极速模式；>100 MB 安全拦截 |
| 数据保护 | 原子写入 · 外部冲突检测 · 不可映射拦截 · 崩溃恢复 |
| 自动更新 | GitHub Releases 严格 SemVer 比对 · 强制 SHA-256 校验 · 可在设置中独立开关 |
| 文件关联 | 63 种扩展名「注册到打开方式」/「设为默认」分离管理 · 专属格式图标 |
| 开源协议 | MIT |

## 下载与安装

**[前往 GitHub Releases 下载 v1.1.0](../../releases/latest)**

- **安装版（推荐）**：`PearEdit-Win11-Setup-v1.1.0-x64.exe`（免管理员权限，内置 65 套分尺寸专属格式图标并自动注册常用文本关联）
- **单文件便携版**：`PearEdit-Win11-Portable-v1.1.0-x64.exe`（免安装，双击即用，同样支持在设置中注册默认打开方式）

需要 Windows WebView2 Runtime（Windows 11 系统内置）。

## 快捷键

| 快捷键 | 功能 | 快捷键 | 功能 |
| --- | --- | --- | --- |
| `Ctrl+N` / `Ctrl+O` | 新建 / 打开 | `Ctrl+S` / `Ctrl+Shift+S` | 保存 / 另存为 |
| `Ctrl+W` / `Ctrl+Shift+T` | 关闭 / 恢复标签 | `Ctrl+Tab` / `Ctrl+1..9` | 切换标签 |
| `Ctrl+F` / `Ctrl+H` | 查找 / 替换 | `Ctrl+G` | 跳转行 |
| `Ctrl+Shift+O` | Markdown 大纲 | `Alt+↑` / `Alt+↓` | 上移 / 下移行 |
| `Ctrl+Shift+D` / `K` | 复制行 / 删除行 | `Alt+Z` / `Ctrl+L` | 自动换行 / 行号 |
| `Ctrl+,` | 偏好设置 | `Ctrl+=` / `-` / `0` | 字号缩放 |
| `Ctrl+P` | 打印 / 导出 PDF | `F11` | 免打扰全屏 |

## 从源码构建

前置：Node.js 22+、Rust MSVC 工具链、Windows WebView2 Runtime。

```powershell
npm install
npm run tauri:dev                                      # 桌面开发模式
cd src-tauri && cargo test --lib                       # 编码与原子写入单元测试
powershell -ExecutionPolicy Bypass -File .\build.ps1   # NSIS + 便携版打包
```

## 隐私、网络与协议

文档编辑与保存全程纯本地运行，文件内容绝不上传，无账号体系，零遥测。

- **更新检查网络行为（可完全关闭）**：仅用于访问 GitHub Releases API 与校验清单（HTTPS 白名单主机）。在「偏好设置 → 快捷键与关于」中，您可以独立控制：
  1. **手动检查更新**（随时按需点击）；
  2. **启动时自动检查更新**（可关闭，关闭后启动零网络请求）；
  3. **发现新版本时自动后台下载**（可关闭；仅当线上版本严格高于本地版本且匹配官方 `CHECKSUMS` SHA-256 摘要时才允许下载，安装前仍须保存文档并由您确认）。

本项目基于 [MIT License](LICENSE) 开源。有帮助的话，欢迎点亮 ⭐ Star。

---

<div align="center">

[梨想 PearMind](https://github.com/Pearx1n/PearMind) · **梨简 PearEdit** · [AfarMessage](https://github.com/Pearx1n/AfarMessage)

*克制、轻盈、专注。写字，就只是写字。*

</div>
