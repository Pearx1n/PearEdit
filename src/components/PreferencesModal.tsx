import React, { useEffect, useState } from "react";
import {
  FileCode2,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Sliders,
  Sun,
  X,
} from "lucide-react";
import {
  ENCODING_OPTIONS,
  EditorPreferences,
  EncodingId,
  LineEnding,
  ThemeMode,
} from "../types/editor";

interface PreferencesModalProps {
  isOpen: boolean;
  preferences: EditorPreferences;
  isDark: boolean;
  onUpdate: (patch: Partial<EditorPreferences>) => void;
  onReset: () => void;
  onClose: () => void;
}

type PrefTab = "appearance" | "editing" | "format" | "shortcuts";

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
  onUpdate,
  onReset,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<PrefTab>("appearance");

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

  if (!isOpen) return null;

  const navItems: { id: PrefTab; label: string; icon: React.ReactNode }[] = [
    { id: "appearance", label: "外观与排版", icon: <Palette className="h-4 w-4" /> },
    { id: "editing", label: "编辑体验", icon: <Sliders className="h-4 w-4" /> },
    { id: "format", label: "格式与编码", icon: <FileCode2 className="h-4 w-4" /> },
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
        className="pear-popover flex h-[488px] w-[660px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] overflow-hidden rounded-2xl text-[12.5px]"
      >
        {/* Left Category Sidebar */}
        <aside className="flex w-[176px] shrink-0 flex-col justify-between border-r border-black/[0.07] bg-black/[0.025] p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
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
                      v1.0.0
                    </span>
                    <div className="mt-1 text-[10px] text-[#8e8e93]">MIT License</div>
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
