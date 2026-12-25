import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  FileCheck2,
  FileCode2,
  Keyboard,
  Loader2,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Sun,
  X,
} from "lucide-react";
import {
  ENCODING_OPTIONS,
  EditorPreferences,
  EncodingId,
  ExtensionAssocStatus,
  FileAssociationsOverview,
  LineEnding,
  ThemeMode,
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateDownloadResult,
} from "../types/editor";
import {
  getFileAssociationsStatus,
  isTauriRuntime,
  openReleasePage,
  openWindowsDefaultAppsSettings,
  registerFileAssociations,
  unregisterFileAssociations,
} from "../services/tauriBridge";
import { formatBytes } from "../utils/stats";

export interface AppUpdateState {
  phase:
    | "idle"
    | "checking"
    | "up-to-date"
    | "remote-older"
    | "available"
    | "downloading"
    | "ready"
    | "error";
  info: UpdateCheckResult | null;
  progress: UpdateDownloadProgress | null;
  downloaded: UpdateDownloadResult | null;
  error: string | null;
  bannerDismissed: boolean;
}

interface PreferencesModalProps {
  isOpen: boolean;
  preferences: EditorPreferences;
  isDark: boolean;
  updateState: AppUpdateState;
  onCheckUpdate: () => void;
  onDownloadUpdate: () => void;
  onApplyUpdate: () => void;
  onUpdate: (patch: Partial<EditorPreferences>) => void;
  onReset: () => void;
  onClose: () => void;
}

type PrefTab = "appearance" | "editing" | "format" | "associations" | "shortcuts";

const RECOMMENDED_TEXT_EXTS = [
  "txt",
  "text",
  "log",
  "md",
  "markdown",
  "conf",
  "ini",
  "cfg",
  "json",
  "yaml",
  "yml",
  "toml",
  "xml",
  "csv",
  "sh",
  "bat",
  "ps1",
];

const ASSOC_GROUPS: { id: string; label: string; hint: string }[] = [
  { id: "plain", label: "常用文本与笔记", hint: "纯文本、日志、表格与 Markdown" },
  { id: "config", label: "配置文件与数据", hint: "JSON、YAML、INI、TOML、XML" },
  { id: "script", label: "脚本与终端", hint: "Shell、PowerShell、批处理、SQL" },
  { id: "web", label: "前端与标记", hint: "HTML、CSS、JS/TS、SVG、XAML" },
  { id: "code", label: "编程语言源码", hint: "Python、Rust、C/C++、Java、Go 等" },
];

const SHORTCUT_GROUPS: { group: string; items: [string, string][] }[] = [
  {
    group: "文件与标签",
    items: [
      ["新建 / 打开文件", "Ctrl+N / Ctrl+O"],
      ["保存 / 另存为", "Ctrl+S / Ctrl+Shift+S"],
      ["关闭标签 / 恢复关闭", "Ctrl+W / Ctrl+Shift+T"],
      ["切换标签页", "Ctrl+Tab / Ctrl+1..9"],
      ["打印 / 导出 PDF", "Ctrl+P"],
    ],
  },
  {
    group: "查找与导航",
    items: [
      ["查找 / 查找并替换", "Ctrl+F / Ctrl+H"],
      ["跳转到指定行", "Ctrl+G"],
      ["文档大纲侧边栏", "Ctrl+Shift+O"],
      ["上移 / 下移当前行", "Alt+↑ / Alt+↓"],
      ["复制行 / 删除行", "Ctrl+Shift+D / Ctrl+Shift+K"],
    ],
  },
  {
    group: "视图与排版",
    items: [
      ["偏好设置", "Ctrl+,"],
      ["自动换行 / 行号栏", "Alt+Z / Ctrl+L"],
      ["显示不可见字符", "Ctrl+Shift+I"],
      ["缩放 / 重置字号", "Ctrl+= / Ctrl+- / Ctrl+0"],
      ["免打扰全屏模式", "F11"],
    ],
  },
];

export const PreferencesModal: React.FC<PreferencesModalProps> = ({
  isOpen,
  preferences,
  isDark,
  updateState,
  onCheckUpdate,
  onDownloadUpdate,
  onApplyUpdate,
  onUpdate,
  onReset,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<PrefTab>("appearance");
  const [assocOverview, setAssocOverview] = useState<FileAssociationsOverview | null>(null);
  const [assocLoading, setAssocLoading] = useState(false);
  const [assocBusy, setAssocBusy] = useState(false);
  const [assocNotice, setAssocNotice] = useState<{
    tone: "info" | "success" | "error";
    text: string;
  } | null>(null);

  const loadAssociations = useCallback(async () => {
    if (!isTauriRuntime()) {
      setAssocOverview({
        isWindows: false,
        exePath: "",
        hasPerExtIcons: false,
        expectedIconsCount: 65,
        availableIconsCount: 0,
        missingIconsCount: 65,
        isAppRegistered: false,
        items: [],
      });
      return;
    }
    setAssocLoading(true);
    try {
      const data = await getFileAssociationsStatus();
      setAssocOverview(data);
    } catch (err) {
      setAssocNotice({
        tone: "error",
        text: typeof err === "string" ? err : err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssocLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen && activeTab === "associations") {
      void loadAssociations();
    }
  }, [isOpen, activeTab, loadAssociations]);

  const assocStats = useMemo(() => {
    const items = assocOverview?.items ?? [];
    const total = items.length;
    const registered = items.filter((i) => i.registered).length;
    const defaults = items.filter((i) => i.isDefault).length;
    return { total, registered, defaults };
  }, [assocOverview]);

  const handleRegisterExts = useCallback(
    async (exts: string[], setAsDefault: boolean, label?: string) => {
      if (exts.length === 0) return;
      setAssocBusy(true);
      setAssocNotice(null);
      try {
        const res = await registerFileAssociations(exts, setAsDefault);
        setAssocOverview(res.overview);
        if (!setAsDefault) {
          setAssocNotice({
            tone: "success",
            text: `${label ?? `已将 ${res.updatedCount} 种格式注册到右键「打开方式」与系统默认应用列表`}（未改动现有默认打开程序）。`,
          });
        } else if (res.needsSystemSettingsCount > 0) {
          setAssocNotice({
            tone: "info",
            text: `${label ?? `已处理 ${res.updatedCount} 种格式`}：其中 ${res.directDefaultCount} 种已直接设为默认；${res.needsSystemSettingsCount} 种受 Windows 11 系统保护，请点击「打开 Windows 默认应用设置」一键切换为梨简。`,
          });
        } else {
          setAssocNotice({
            tone: "success",
            text: `${label ?? `已将 ${res.updatedCount} 种格式设为梨简默认打开`}，专属文件图标已生效。`,
          });
        }
      } catch (err) {
        setAssocNotice({
          tone: "error",
          text:
            typeof err === "string"
              ? err
              : err instanceof Error
                ? err.message
                : String(err),
        });
      } finally {
        setAssocBusy(false);
      }
    },
    []
  );

  const handleUnregisterExts = useCallback(async (exts: string[], label?: string) => {
    if (exts.length === 0) return;
    setAssocBusy(true);
    setAssocNotice(null);
    try {
      const res = await unregisterFileAssociations(exts);
      setAssocOverview(res.overview);
      setAssocNotice({
        tone: "info",
        text: label ?? `已取消 ${res.updatedCount} 种格式的文件关联与图标注册。`,
      });
    } catch (err) {
      setAssocNotice({
        tone: "error",
        text: typeof err === "string" ? err : err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssocBusy(false);
    }
  }, []);

  const handleToggleExt = useCallback(
    async (item: ExtensionAssocStatus) => {
      if (assocBusy) return;
      if (item.registered) {
        await handleUnregisterExts([item.ext], `已取消 .${item.ext} 关联`);
      } else {
        await handleRegisterExts(
          [item.ext],
          false,
          `已将 .${item.ext} 注册到「打开方式」`
        );
      }
    },
    [assocBusy, handleRegisterExts, handleUnregisterExts]
  );

  const handleOpenSystemDefaultApps = useCallback(async () => {
    setAssocBusy(true);
    try {
      // Register recommended formats into OpenWith/Capabilities ONLY (do not alter existing defaults)
      if (assocStats.registered === 0) {
        const regRes = await registerFileAssociations(RECOMMENDED_TEXT_EXTS, false);
        setAssocOverview(regRes.overview);
      }
      await openWindowsDefaultAppsSettings();
      setAssocNotice({
        tone: "info",
        text: "已打开 Windows 默认应用设置。修改完成后点击右上角「刷新」即可查看最新状态。",
      });
    } catch (err) {
      setAssocNotice({
        tone: "error",
        text: typeof err === "string" ? err : err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssocBusy(false);
    }
  }, [assocStats.registered]);

  if (!isOpen) return null;

  const navItems: { id: PrefTab; label: string; icon: React.ReactNode }[] = [
    { id: "appearance", label: "外观与排版", icon: <Palette className="h-4 w-4" /> },
    { id: "editing", label: "编辑体验", icon: <Sliders className="h-4 w-4" /> },
    { id: "format", label: "格式与编码", icon: <FileCode2 className="h-4 w-4" /> },
    { id: "associations", label: "默认打开方式", icon: <FileCheck2 className="h-4 w-4" /> },
    { id: "shortcuts", label: "快捷键与关于", icon: <Keyboard className="h-4 w-4" /> },
  ];

  const themeOptions: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
    { value: "system", label: "跟随系统", icon: <Monitor className="h-3.5 w-3.5" /> },
    { value: "light", label: "浅色模式", icon: <Sun className="h-3.5 w-3.5" /> },
    { value: "dark", label: "深色模式", icon: <Moon className="h-3.5 w-3.5" /> },
  ];

  const previewFont =
    preferences.fontFamily === "mono"
      ? '"SF Mono", "JetBrains Mono", "Cascadia Mono", "PingFang SC", "Microsoft YaHei UI", monospace'
      : '"SF Pro Text", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[3px] dark:bg-black/50"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="梨简 PearEdit 偏好设置"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="pear-popover flex h-[520px] w-[700px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] overflow-hidden rounded-2xl text-[12.5px]"
      >
        {/* Left Category Sidebar */}
        <aside className="flex w-[180px] shrink-0 flex-col justify-between border-r border-black/[0.07] bg-black/[0.025] p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
          <div>
            <div className="mb-3 px-2.5 pt-1">
              <div className="text-[13px] font-semibold tracking-tight text-[#1d1d1f] dark:text-[#f5f5f7]">
                偏好设置
              </div>
              <div className="text-[10.5px] text-[#8e8e93]">梨简 PearEdit</div>
            </div>

            <nav className="space-y-1">
              {navItems.map((item) => {
                const selected = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={[
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors",
                      selected
                        ? "bg-[#007AFF] font-medium text-white shadow-sm dark:bg-[#0A84FF]"
                        : "text-[#48484a] hover:bg-black/[0.05] hover:text-[#1d1d1f] dark:text-[#c7c7cc] dark:hover:bg-white/[0.07] dark:hover:text-white",
                    ].join(" ")}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <button
            onClick={onReset}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-black/[0.08] px-2.5 py-1.5 text-[11px] text-[#6e6e73] transition-colors hover:bg-black/[0.05] hover:text-[#1d1d1f] dark:border-white/[0.1] dark:text-[#98989f] dark:hover:bg-white/[0.07] dark:hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
            恢复默认设置
          </button>
        </aside>

        {/* Right Content Pane */}
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-black/[0.07] px-5 py-3.5 dark:border-white/[0.08]">
            <h2 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              {navItems.find((n) => n.id === activeTab)?.label}
            </h2>
            <button
              onClick={onClose}
              title="关闭 (Esc)"
              className="flex h-6 w-6 items-center justify-center rounded-md text-[#8e8e93] transition-colors hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {activeTab === "appearance" && (
              <div className="space-y-5">
                {/* Theme Mode */}
                <div>
                  <div className="mb-2 text-[12px] font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                    主题外观
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-black/[0.045] p-1 dark:bg-white/[0.06]">
                    {themeOptions.map((opt) => {
                      const selected = preferences.theme === opt.value;
                      return (
                        <button
                          key={opt.value}
                          onClick={() => onUpdate({ theme: opt.value })}
                          className={[
                            "flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] transition-all",
                            selected
                              ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                              : "text-[#636366] hover:text-[#1d1d1f] dark:text-[#a1a1aa] dark:hover:text-white",
                          ].join(" ")}
                        >
                          {opt.icon}
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Font Style */}
                <div>
                  <div className="mb-2 text-[12px] font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                    字体风格
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/[0.045] p-1 dark:bg-white/[0.06]">
                    <button
                      onClick={() => onUpdate({ fontFamily: "mono" })}
                      className={[
                        "rounded-lg py-2 font-mono text-[12px] transition-all",
                        preferences.fontFamily === "mono"
                          ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                          : "text-[#636366] hover:text-[#1d1d1f] dark:text-[#a1a1aa] dark:hover:text-white",
                      ].join(" ")}
                    >
                      等宽字体 Mono
                    </button>
                    <button
                      onClick={() => onUpdate({ fontFamily: "sans" })}
                      className={[
                        "rounded-lg py-2 font-sans text-[12px] transition-all",
                        preferences.fontFamily === "sans"
                          ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                          : "text-[#636366] hover:text-[#1d1d1f] dark:text-[#a1a1aa] dark:hover:text-white",
                      ].join(" ")}
                    >
                      无衬线字体 Sans
                    </button>
                  </div>
                </div>

                {/* Font Size & Line Height Sliders */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[12px]">
                      <span className="font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                        字号大小
                      </span>
                      <span className="tabular-nums text-[#6e6e73] dark:text-[#a1a1aa]">
                        {preferences.fontSize} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={11}
                      max={28}
                      step={1}
                      value={preferences.fontSize}
                      onChange={(e) => onUpdate({ fontSize: Number(e.target.value) })}
                      className="h-1.5 w-full cursor-pointer accent-[#007AFF] dark:accent-[#0A84FF]"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[12px]">
                      <span className="font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                        行高比例
                      </span>
                      <span className="tabular-nums text-[#6e6e73] dark:text-[#a1a1aa]">
                        {preferences.lineHeight.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1.2}
                      max={2.2}
                      step={0.05}
                      value={preferences.lineHeight}
                      onChange={(e) =>
                        onUpdate({ lineHeight: Number(e.target.value) })
                      }
                      className="h-1.5 w-full cursor-pointer accent-[#007AFF] dark:accent-[#0A84FF]"
                    />
                  </div>
                </div>

                {/* Live Typography Preview Card */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#8e8e93]">
                    <span>实时排版预览</span>
                    <span>{isDark ? "深色界面" : "浅色界面"}</span>
                  </div>
                  <div
                    className="rounded-xl border border-black/[0.08] bg-white px-4 py-3 text-[#1d1d1f] dark:border-white/[0.1] dark:bg-[#1e1e20] dark:text-[#e5e5ea]"
                    style={{
                      fontFamily: previewFont,
                      fontSize: `${preferences.fontSize}px`,
                      lineHeight: preferences.lineHeight,
                    }}
                  >
                    <div>梨简 PearEdit — 克制、轻盈、专注、原生。</div>
                    <div className="opacity-70">
                      The quick brown fox jumps over 0123456789.
                    </div>
                  </div>
                </div>

                <PreferenceToggle
                  title="显示顶部路径面包屑栏"
                  description="在编辑区上方展示可点击的文件目录路径与 Markdown 章节定位"
                  checked={preferences.showPathBar}
                  onChange={(checked) => onUpdate({ showPathBar: checked })}
                />
              </div>
            )}

            {activeTab === "editing" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-xl border border-black/[0.06] bg-black/[0.02] px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div>
                    <div className="font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                      制表符（Tab）宽度
                    </div>
                    <div className="text-[11px] text-[#8e8e93]">
                      按 Tab 键缩进及渲染制表符时对应的空格列数
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    {[2, 4, 8].map((w) => (
                      <button
                        key={w}
                        onClick={() => onUpdate({ tabSize: w })}
                        className={[
                          "h-7 w-9 rounded-lg text-[12px] tabular-nums transition-colors",
                          preferences.tabSize === w
                            ? "bg-[#007AFF] font-medium text-white dark:bg-[#0A84FF]"
                            : "bg-black/[0.05] text-[#636366] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:text-[#aeaeb2] dark:hover:bg-white/[0.12]",
                        ].join(" ")}
                      >
                        {w}
                      </button>
                    ))}
                  </div>
                </div>

                <PreferenceToggle
                  title="自动换行"
                  description="长文本自动在窗口边界折行显示，减少水平滚动"
                  checked={preferences.wordWrap}
                  onChange={(checked) => onUpdate({ wordWrap: checked })}
                />
                <PreferenceToggle
                  title="显示行号栏"
                  description="在编辑区左侧显示右对齐弱化行号"
                  checked={preferences.showLineNumbers}
                  onChange={(checked) => onUpdate({ showLineNumbers: checked })}
                />
                <PreferenceToggle
                  title="显示不可见字符"
                  description="以轻量符号呈现空格（·）、制表符（→）与换行符（↵ / ¬）"
                  checked={preferences.showInvisibles}
                  onChange={(checked) => onUpdate({ showInvisibles: checked })}
                />
                <PreferenceToggle
                  title="保存时自动修剪行尾空格"
                  description="执行保存前自动清理每行末尾多余的空格与制表符"
                  checked={preferences.trimTrailingWhitespace}
                  onChange={(checked) =>
                    onUpdate({ trimTrailingWhitespace: checked })
                  }
                />
                <PreferenceToggle
                  title="保存时确保文件末尾换行"
                  description="非空文档保存时自动补齐结尾换行符，符合 Unix 与配置文件规范"
                  checked={preferences.ensureFinalNewline}
                  onChange={(checked) => onUpdate({ ensureFinalNewline: checked })}
                />
              </div>
            )}

            {activeTab === "format" && (
              <div className="space-y-5">
                <div>
                  <label className="mb-1.5 block font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                    新建文档默认字符编码
                  </label>
                  <select
                    value={preferences.defaultEncoding}
                    onChange={(e) =>
                      onUpdate({ defaultEncoding: e.target.value as EncodingId })
                    }
                    className="w-full rounded-xl border border-black/[0.1] bg-white px-3 py-2 text-[12.5px] text-[#1d1d1f] outline-none focus:border-[#007AFF] dark:border-white/[0.12] dark:bg-[#1c1c1e] dark:text-[#f2f2f7] dark:focus:border-[#0A84FF]"
                  >
                    {ENCODING_OPTIONS.map((enc) => (
                      <option key={enc.id} value={enc.id}>
                        {enc.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-[#8e8e93]">
                    打开已有文件时始终自动识别 BOM / UTF-8 / GBK / GB18030 / UTF-16 / UTF-32。
                  </p>
                </div>

                <div>
                  <div className="mb-2 font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                    新建文档默认换行符
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-black/[0.045] p-1 dark:bg-white/[0.06]">
                    {(
                      [
                        ["CRLF", "CRLF (Windows)"],
                        ["LF", "LF (Unix / macOS)"],
                        ["CR", "CR (经典 Mac)"],
                      ] as [LineEnding, string][]
                    ).map(([eol, label]) => (
                      <button
                        key={eol}
                        onClick={() => onUpdate({ defaultLineEnding: eol })}
                        className={[
                          "rounded-lg py-2 text-[11.5px] transition-all",
                          preferences.defaultLineEnding === eol
                            ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                            : "text-[#636366] hover:text-[#1d1d1f] dark:text-[#a1a1aa] dark:hover:text-white",
                        ].join(" ")}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-black/[0.07] bg-black/[0.02] p-3.5 text-[11.5px] leading-relaxed text-[#6e6e73] dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#a1a1aa]">
                  <div className="mb-1 font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                    内置数据安全与性能保护
                  </div>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>原子写入（临时文件 + fsync + 原子替换），防止崩溃截断原文件；</li>
                    <li>保存前自动检测外部程序修改冲突与非 Unicode 不可映射字符；</li>
                    <li>自动拦截疑似二进制文件与超过 100 MB 的超大文件；</li>
                    <li>超过 10 MB 的文档自动启用极速渲染模式，保持流畅滚动。</li>
                  </ul>
                </div>
              </div>
            )}

            {activeTab === "associations" && (
              <div className="space-y-4">
                {!isTauriRuntime() ? (
                  <div className="rounded-xl border border-black/[0.08] bg-black/[0.02] p-4 text-[12px] text-[#6e6e73] dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#a1a1aa]">
                    请在 Windows 桌面端运行梨简 PearEdit 以配置系统默认打开方式与文件图标关联。
                  </div>
                ) : (
                  <>
                    {/* Summary & Primary Actions Card */}
                    <div className="rounded-xl border border-black/[0.07] bg-black/[0.02] p-3.5 dark:border-white/[0.08] dark:bg-white/[0.025]">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                              设为 Windows 默认文本编辑器
                            </span>
                            {assocOverview?.hasPerExtIcons ? (
                              <span className="rounded-full bg-[#10B981]/12 px-2 py-0.5 text-[10px] font-medium text-[#059669] dark:bg-[#10B981]/20 dark:text-[#34D399]">
                                {assocOverview.availableIconsCount} / {assocOverview.expectedIconsCount} 套专属图标就绪
                              </span>
                            ) : assocOverview && assocOverview.availableIconsCount > 0 ? (
                              <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                                专属图标 {assocOverview.availableIconsCount} / {assocOverview.expectedIconsCount}（缺 {assocOverview.missingIconsCount}）
                              </span>
                            ) : (
                              <span className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[10px] text-[#6e6e73] dark:bg-white/[0.1] dark:text-[#a1a1aa]">
                                便携版模式（使用应用图标）
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-[#6e6e73] dark:text-[#98989f]">
                            免管理员权限（当前用户生效）· 已默认{" "}
                            <strong className="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                              {assocStats.defaults}
                            </strong>{" "}
                            种 · 已注册{" "}
                            <strong className="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                              {assocStats.registered} / {assocStats.total}
                            </strong>{" "}
                            种
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => void loadAssociations()}
                          disabled={assocLoading || assocBusy}
                          title="刷新系统默认关联状态"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#6e6e73] transition-colors hover:bg-black/[0.05] hover:text-[#1d1d1f] disabled:opacity-50 dark:border-white/[0.1] dark:text-[#a1a1aa] dark:hover:bg-white/[0.08] dark:hover:text-white"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${assocLoading ? "animate-spin" : ""}`}
                          />
                        </button>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={assocBusy}
                          onClick={() => void handleOpenSystemDefaultApps()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#007AFF] px-3 py-1.5 text-[11.5px] font-medium text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50 dark:bg-[#0A84FF]"
                        >
                          {assocBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ExternalLink className="h-3.5 w-3.5" />
                          )}
                          打开 Windows 默认应用设置
                        </button>

                        <button
                          type="button"
                          disabled={assocBusy}
                          onClick={() =>
                            void handleRegisterExts(
                              RECOMMENDED_TEXT_EXTS,
                              false,
                              "已将 17 种常用文本与配置格式注册到「打开方式」"
                            )
                          }
                          className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.04] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#2c2c2e] dark:text-[#f2f2f7] dark:hover:bg-[#3a3a3c]"
                        >
                          注册常用到打开方式 (17)
                        </button>

                        <button
                          type="button"
                          disabled={assocBusy}
                          onClick={() =>
                            void handleRegisterExts(
                              RECOMMENDED_TEXT_EXTS,
                              true,
                              "已尝试将 17 种常用文本格式设为默认"
                            )
                          }
                          className="rounded-lg border border-[#007AFF]/35 bg-[#007AFF]/8 px-2.5 py-1.5 text-[11.5px] font-medium text-[#0066D6] transition-colors hover:bg-[#007AFF]/15 disabled:opacity-50 dark:border-[#0A84FF]/40 dark:bg-[#0A84FF]/15 dark:text-[#60A5FA] dark:hover:bg-[#0A84FF]/25"
                        >
                          将常用设为默认 (17)
                        </button>

                        <button
                          type="button"
                          disabled={assocBusy || !assocOverview}
                          onClick={() =>
                            void handleRegisterExts(
                              (assocOverview?.items ?? []).map((i) => i.ext),
                              false,
                              "已将全部 63 种格式注册到「打开方式」"
                            )
                          }
                          className="rounded-lg border border-black/[0.08] px-2.5 py-1.5 text-[11.5px] text-[#48484a] transition-colors hover:bg-black/[0.05] disabled:opacity-50 dark:border-white/[0.1] dark:text-[#c7c7cc] dark:hover:bg-white/[0.07]"
                        >
                          全部注册到打开方式 (63)
                        </button>

                        {assocStats.registered > 0 && (
                          <button
                            type="button"
                            disabled={assocBusy || !assocOverview}
                            onClick={() =>
                              void handleUnregisterExts(
                                (assocOverview?.items ?? [])
                                  .filter((i) => i.registered)
                                  .map((i) => i.ext),
                                "已取消全部梨简文件关联"
                              )
                            }
                            className="rounded-lg px-2 py-1.5 text-[11.5px] text-[#8e8e93] transition-colors hover:bg-red-500/10 hover:text-red-600 disabled:opacity-50 dark:hover:text-red-400"
                          >
                            全部取消
                          </button>
                        )}
                      </div>

                      <div className="mt-2.5 flex items-center gap-3 text-[10.5px] text-[#8e8e93]">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-full bg-[#10B981]" />
                          已设为系统默认
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                          已注册（右键「打开方式」与系统默认应用可选）
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2 w-2 rounded-full bg-black/20 dark:bg-white/25" />
                          未注册
                        </span>
                      </div>
                    </div>

                    {assocNotice && (
                      <div
                        className={[
                          "rounded-xl border px-3.5 py-2.5 text-[11.5px] leading-relaxed",
                          assocNotice.tone === "success"
                            ? "border-[#10B981]/30 bg-[#10B981]/10 text-[#065F46] dark:text-[#6EE7B7]"
                            : assocNotice.tone === "error"
                              ? "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
                              : "border-[#007AFF]/25 bg-[#007AFF]/8 text-[#1d4ed8] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-[#93C5FD]",
                        ].join(" ")}
                      >
                        {assocNotice.text}
                      </div>
                    )}

                    {/* Grouped Extensions */}
                    <div className="space-y-3">
                      {ASSOC_GROUPS.map((grp) => {
                        const grpItems = (assocOverview?.items ?? []).filter(
                          (i) => i.group === grp.id
                        );
                        if (grpItems.length === 0) return null;
                        const grpRegCount = grpItems.filter((i) => i.registered).length;
                        const grpDefCount = grpItems.filter((i) => i.isDefault).length;
                        const allRegistered = grpRegCount === grpItems.length;

                        return (
                          <div
                            key={grp.id}
                            className="rounded-xl border border-black/[0.06] bg-black/[0.015] p-3 dark:border-white/[0.08] dark:bg-white/[0.02]"
                          >
                            <div className="mb-2 flex items-center justify-between gap-2">
                              <div>
                                <span className="text-[12px] font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">
                                  {grp.label}
                                </span>
                                <span className="ml-2 text-[10.5px] text-[#8e8e93]">
                                  默认 {grpDefCount} · 已注册 {grpRegCount}/{grpItems.length}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={assocBusy}
                                onClick={() =>
                                  allRegistered
                                    ? void handleUnregisterExts(
                                        grpItems.map((i) => i.ext),
                                        `已取消「${grp.label}」全部 ${grpItems.length} 种关联`
                                      )
                                    : void handleRegisterExts(
                                        grpItems.map((i) => i.ext),
                                        false,
                                        `已将「${grp.label}」全部 ${grpItems.length} 种格式注册到「打开方式」`
                                      )
                                }
                                className="rounded-md px-2 py-0.5 text-[11px] text-[#007AFF] transition-colors hover:bg-[#007AFF]/10 disabled:opacity-50 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/15"
                              >
                                {allRegistered ? "取消本组" : "整组注册"}
                              </button>
                            </div>

                            <div className="flex flex-wrap gap-1.5">
                              {grpItems.map((item) => {
                                const stateClass = item.isDefault
                                  ? "border-[#10B981]/45 bg-[#10B981]/12 text-[#047857] dark:border-[#34D399]/40 dark:bg-[#10B981]/18 dark:text-[#6EE7B7]"
                                  : item.registered
                                    ? "border-[#007AFF]/35 bg-[#007AFF]/10 text-[#0066D6] dark:border-[#0A84FF]/40 dark:bg-[#0A84FF]/16 dark:text-[#60A5FA]"
                                    : "border-black/[0.08] bg-white/70 text-[#48484a] hover:border-black/[0.18] dark:border-white/[0.09] dark:bg-white/[0.04] dark:text-[#c7c7cc] dark:hover:border-white/[0.2]";

                                const statusTip = item.isDefault
                                  ? "当前系统默认打开方式：梨简 PearEdit（点击取消关联）"
                                  : item.registered
                                    ? item.hasUserChoiceLock
                                      ? `已注册专属图标；当前默认由 ${item.currentHandler ?? "其他应用"} 锁定，可在 Windows 默认应用设置中切换（点击取消关联）`
                                      : "已注册至打开方式（点击取消关联）"
                                    : "未注册（点击立即注册梨简关联与专属图标）";

                                return (
                                  <button
                                    key={item.ext}
                                    type="button"
                                    disabled={assocBusy}
                                    onClick={() => void handleToggleExt(item)}
                                    title={`.${item.ext} · ${item.description}\n${statusTip}`}
                                    className={[
                                      "inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] transition-colors disabled:opacity-50",
                                      stateClass,
                                    ].join(" ")}
                                  >
                                    {item.isDefault ? (
                                      <Check className="h-3 w-3 shrink-0" />
                                    ) : item.registered ? (
                                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                                    ) : null}
                                    <span>.{item.ext}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {activeTab === "shortcuts" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between rounded-xl border border-black/[0.07] bg-black/[0.02] px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.025]">
                  <div className="flex items-center gap-3">
                    <img
                      src="/logo.png"
                      alt="PearEdit Logo"
                      className="h-10 w-10 rounded-xl shadow-sm"
                    />
                    <div>
                      <div className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                        梨简 PearEdit
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#6e6e73] dark:text-[#98989f]">
                        写字，就只是写字 · 克制、轻盈、专注、原生
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="inline-block rounded-full bg-[#007AFF]/12 px-2.5 py-0.5 text-[11px] font-medium text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                      v1.1.0
                    </span>
                    <div className="mt-1 text-[10px] text-[#8e8e93]">MIT License</div>
                  </div>
                </div>

                {/* GitHub Auto-Update Card */}
                <div className="space-y-2.5 rounded-xl border border-black/[0.07] bg-black/[0.02] p-3.5 dark:border-white/[0.08] dark:bg-white/[0.025]">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                        软件更新（GitHub Releases）
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#6e6e73] dark:text-[#98989f]">
                        仅当 GitHub 线上版本严格高于当前版本时更新，下载后校验 SHA-256
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={
                        !isTauriRuntime() ||
                        updateState.phase === "checking" ||
                        updateState.phase === "downloading"
                      }
                      onClick={onCheckUpdate}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.04] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#2c2c2e] dark:text-[#f2f2f7] dark:hover:bg-[#3a3a3c]"
                    >
                      {updateState.phase === "checking" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      检查更新
                    </button>
                  </div>

                  {/* Live update status */}
                  {updateState.phase === "up-to-date" && updateState.info && (
                    <div className="rounded-lg bg-[#10B981]/10 px-3 py-2 text-[11.5px] text-[#065F46] dark:text-[#6EE7B7]">
                      当前已是最新版本（v{updateState.info.currentVersion}）。
                    </div>
                  )}

                  {updateState.phase === "remote-older" && updateState.info && (
                    <div className="rounded-lg bg-black/[0.045] px-3 py-2 text-[11.5px] text-[#52525b] dark:bg-white/[0.06] dark:text-[#c7c7cc]">
                      当前版本（v{updateState.info.currentVersion}）高于 GitHub 最新发布（v
                      {updateState.info.latestVersion}），已按版本规则跳过更新。
                    </div>
                  )}

                  {updateState.phase === "available" && updateState.info && (
                    <div className="space-y-2 rounded-lg border border-[#007AFF]/25 bg-[#007AFF]/8 px-3 py-2 text-[11.5px] text-[#1d4ed8] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-[#93C5FD]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          发现新版本 <strong>v{updateState.info.latestVersion}</strong>
                          {updateState.info.assetSize
                            ? `（${formatBytes(updateState.info.assetSize)}）`
                            : ""}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {updateState.info.canAutoDownload && updateState.info.assetUrl && (
                            <button
                              type="button"
                              onClick={onDownloadUpdate}
                              className="inline-flex items-center gap-1 rounded-md bg-[#007AFF] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 dark:bg-[#0A84FF]"
                            >
                              <Download className="h-3 w-3" />
                              下载更新
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void openReleasePage(updateState.info!.releaseUrl)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] underline-offset-2 hover:underline"
                          >
                            <ExternalLink className="h-3 w-3" />
                            前往 Release 页面
                          </button>
                        </div>
                      </div>
                      {!updateState.info.canAutoDownload && updateState.info.verificationError && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-300">
                          {updateState.info.verificationError}
                        </div>
                      )}
                    </div>
                  )}

                  {updateState.phase === "downloading" && (
                    <div className="space-y-1.5 rounded-lg bg-[#007AFF]/8 px-3 py-2 text-[11.5px] text-[#1d4ed8] dark:bg-[#0A84FF]/15 dark:text-[#93C5FD]">
                      <div className="flex items-center justify-between">
                        <span>
                          正在下载 v{updateState.info?.latestVersion}…
                        </span>
                        <span className="tabular-nums">
                          {updateState.progress?.percent != null
                            ? `${updateState.progress.percent}%`
                            : updateState.progress
                              ? formatBytes(updateState.progress.downloadedBytes)
                              : "连接中"}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12]">
                        <div
                          className="h-full rounded-full bg-[#007AFF] transition-all duration-150 dark:bg-[#0A84FF]"
                          style={{
                            width: `${updateState.progress?.percent ?? 15}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {updateState.phase === "ready" && updateState.downloaded && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 px-3 py-2 text-[11.5px] text-[#065F46] dark:text-[#6EE7B7]">
                      <span className="flex items-center gap-1.5">
                        <ShieldCheck className="h-4 w-4 shrink-0" />
                        <span>
                          v{updateState.downloaded.version} 已下载就绪
                          {updateState.downloaded.verifiedChecksum
                            ? "（SHA-256 校验通过）"
                            : ""}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={onApplyUpdate}
                        className="rounded-md bg-[#059669] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
                      >
                        {updateState.downloaded.installKind === "portable"
                          ? "打开新版所在目录"
                          : "立即安装更新"}
                      </button>
                    </div>
                  )}

                  {updateState.phase === "error" && updateState.error && (
                    <div className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-700 dark:text-red-300">
                      {updateState.error}
                    </div>
                  )}

                  <div className="space-y-2 pt-1">
                    <PreferenceToggle
                      title="启动时自动检查更新"
                      description="每次打开梨简时在后台静默检查 GitHub 最新稳定版，可随时关闭"
                      checked={preferences.autoCheckUpdates}
                      onChange={(checked) => onUpdate({ autoCheckUpdates: checked })}
                    />
                    <PreferenceToggle
                      title="发现新版本时自动后台下载"
                      description="检测到更高版本后自动下载安装包并校验 SHA-256，安装前仍由您确认"
                      checked={preferences.autoDownloadUpdates}
                      onChange={(checked) => onUpdate({ autoDownloadUpdates: checked })}
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  {SHORTCUT_GROUPS.map((sec) => (
                    <div key={sec.group}>
                      <div className="mb-1.5 text-[11px] font-medium text-[#8e8e93]">
                        {sec.group}
                      </div>
                      <div className="overflow-hidden rounded-xl border border-black/[0.06] dark:border-white/[0.08]">
                        {sec.items.map(([label, keys]) => (
                          <div
                            key={label}
                            className="flex items-center justify-between border-b border-black/[0.05] px-3 py-1.5 text-[11.5px] last:border-b-0 dark:border-white/[0.06]"
                          >
                            <span className="text-[#3a3a3c] dark:text-[#d1d1d6]">
                              {label}
                            </span>
                            <kbd className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10.5px] text-[#636366] dark:bg-white/[0.08] dark:text-[#aeaeb2]">
                              {keys}
                            </kbd>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};

interface PreferenceToggleProps {
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

const PreferenceToggle: React.FC<PreferenceToggleProps> = ({
  title,
  description,
  checked,
  onChange,
}) => (
  <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-black/[0.06] bg-black/[0.015] px-4 py-2.5 transition-colors hover:bg-black/[0.03] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:bg-white/[0.04]">
    <div>
      <div className="font-medium text-[#1d1d1f] dark:text-[#e5e5ea]">{title}</div>
      <div className="text-[11px] text-[#8e8e93]">{description}</div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={[
        "relative h-5 w-9 shrink-0 rounded-full transition-colors",
        checked
          ? "bg-[#007AFF] dark:bg-[#0A84FF]"
          : "bg-black/[0.16] dark:bg-white/[0.2]",
      ].join(" ")}
    >
      <span
        className={[
          "absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-4" : "translate-x-0",
        ].join(" ")}
      />
    </button>
  </label>
);
