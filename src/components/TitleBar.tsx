import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Clock,
  Eye,
  FolderOpen,
  Hash,
  ListTree,
  Minimize2,
  Minus,
  MoreHorizontal,
  Pilcrow,
  Plus,
  Printer,
  Route,
  Search,
  Settings,
  Square,
  WrapText,
  X,
} from "lucide-react";
import { EditorPreferences, TabSummary } from "../types/editor";
import {
  copyTextToClipboard,
  getIsWindowMaximized,
  minimizeWindow,
  revealInExplorer,
  subscribeWindowResized,
  toggleMaximizeWindow,
} from "../services/tauriBridge";

interface TitleBarProps {
  tabs: TabSummary[];
  activeTabId: string;
  preferences: EditorPreferences;
  findOpen: boolean;
  outlineOpen: boolean;
  recentFiles: string[];
  onSelectTab: (id: string) => void;
  onNewTab: () => void;
  onCloseTab: (id: string) => void;
  onReorderTabs: (fromId: string, toId: string) => void;
  onCloseOtherTabs: (id: string) => void;
  onCloseTabsToRight: (id: string) => void;
  onOpenFile: () => void;
  onOpenRecent: (path: string) => void;
  onToggleFind: () => void;
  onToggleOutline: () => void;
  onOpenPreferences: () => void;
  onPrint: () => void;
  onCopyPathResult?: (ok: boolean) => void;
  onUpdatePreferences: (patch: Partial<EditorPreferences>) => void;
  onRequestWindowClose: () => void;
}

export const TitleBar = React.memo(function TitleBar({
  tabs,
  activeTabId,
  preferences,
  findOpen,
  outlineOpen,
  recentFiles,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onReorderTabs,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onOpenFile,
  onOpenRecent,
  onToggleFind,
  onToggleOutline,
  onOpenPreferences,
  onPrint,
  onCopyPathResult,
  onUpdatePreferences,
  onRequestWindowClose,
}: TitleBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    getIsWindowMaximized()
      .then((max) => {
        if (!disposed) setIsMaximized(max);
      })
      .catch(() => {});

    subscribeWindowResized((max) => {
      if (!disposed) setIsMaximized(max);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen && !tabMenu) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuOpen && menuRef.current && !menuRef.current.contains(target)) {
        setMenuOpen(false);
        setRecentExpanded(false);
      }
      if (tabMenu && tabMenuRef.current && !tabMenuRef.current.contains(target)) {
        setTabMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setRecentExpanded(false);
        setTabMenu(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [menuOpen, tabMenu]);

  const handleToggleMaximize = async () => {
    const next = await toggleMaximizeWindow();
    setIsMaximized(next);
  };

  const handleTabWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (tabStripRef.current && Math.abs(e.deltaY) > 0) {
      tabStripRef.current.scrollLeft += e.deltaY;
    }
  };

  const menuTab = tabMenu ? tabs.find((t) => t.id === tabMenu.id) ?? null : null;

  return (
    <header className="pear-chrome-bar relative z-30 flex h-[38px] w-full shrink-0 items-center justify-between border-b border-black/[0.07] pl-2.5 dark:border-white/[0.08]">
      {/* Left: New Tab + Airy Capsule Tabs + Dedicated Drag Region */}
      <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-3">
        <button
          data-no-drag
          onClick={onNewTab}
          title="新建标签页 (Ctrl+N)"
          className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-md text-[#4b4b52] transition-colors hover:bg-black/[0.07] hover:text-[#18181b] dark:text-[#a1a1aa] dark:hover:bg-white/[0.09] dark:hover:text-[#f2f2f7]"
        >
          <Plus className="h-4 w-4" strokeWidth={1.85} />
        </button>

        <div
          ref={tabStripRef}
          onWheel={handleTabWheel}
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) {
              e.stopPropagation();
              onNewTab();
            }
          }}
          className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto py-1"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                data-no-drag
                role="tab"
                aria-selected={active}
                title={tab.path ?? tab.title}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/pear-tab", tab.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes("text/pear-tab")) {
                    e.preventDefault();
                  }
                }}
                onDrop={(e) => {
                  const fromId = e.dataTransfer.getData("text/pear-tab");
                  if (fromId) {
                    e.preventDefault();
                    e.stopPropagation();
                    onReorderTabs(fromId, tab.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTabMenu({ id: tab.id, x: e.clientX, y: e.clientY });
                }}
                onClick={() => onSelectTab(tab.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.id);
                  }
                }}
                className={[
                  "group relative flex h-[26px] max-w-[208px] min-w-[96px] shrink-0 cursor-default items-center gap-1.5 rounded-full px-3 text-[12px] transition-all duration-150",
                  active
                    ? "bg-white/95 font-medium text-[#1d1d1f] shadow-[0_1px_2px_rgba(0,0,0,0.06),0_0_0_1px_rgba(0,0,0,0.06)] dark:bg-[#323237]/95 dark:text-[#f5f5f7] dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_0_0_1px_rgba(255,255,255,0.09)]"
                    : "text-[#636368] hover:bg-black/[0.045] hover:text-[#1d1d1f] dark:text-[#98989f] dark:hover:bg-white/[0.06] dark:hover:text-[#e5e5ea]",
                ].join(" ")}
              >
                <span className="flex-1 truncate text-left leading-none">
                  {tab.title}
                </span>

                <button
                  data-no-drag
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="关闭标签页 (Ctrl+W)"
                  className="relative flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[#8e8e93] transition-colors hover:bg-black/[0.09] hover:text-[#1d1d1f] dark:hover:bg-white/[0.14] dark:hover:text-white"
                >
                  {tab.isDirty && (
                    <span className="h-[6px] w-[6px] rounded-full bg-[#007AFF] transition-opacity group-hover:opacity-0 dark:bg-[#0A84FF]" />
                  )}
                  <X
                    className={[
                      "absolute h-3 w-3 transition-opacity",
                      tab.isDirty
                        ? "opacity-0 group-hover:opacity-100"
                        : active
                        ? "opacity-65 group-hover:opacity-100"
                        : "opacity-0 group-hover:opacity-100",
                    ].join(" ")}
                    strokeWidth={1.9}
                  />
                </button>
              </div>
            );
          })}
        </div>

        {/* Dedicated Window Drag Region */}
        <div
          data-tauri-drag-region
          className="h-full min-w-[36px] flex-1 self-stretch"
          onDoubleClick={handleToggleMaximize}
        />
      </div>

      {/* Right: Restrained 3-Icon Action Group + Native 46x38 Window Controls */}
      <div className="flex h-full shrink-0 items-center" data-no-drag>
        <div className="flex items-center gap-1.5 pr-2">
          <ToolbarIconButton
            title="查找与替换 (Ctrl+F)"
            active={findOpen}
            onClick={onToggleFind}
          >
            <Search className="h-4 w-4" strokeWidth={1.7} />
          </ToolbarIconButton>

          <ToolbarIconButton
            title="偏好设置 (Ctrl+,)"
            onClick={onOpenPreferences}
          >
            <Settings className="h-4 w-4" strokeWidth={1.7} />
          </ToolbarIconButton>

          {/* Clean View & File Menu */}
          <div className="relative" ref={menuRef}>
            <ToolbarIconButton
              title="文档与视图选项"
              active={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} />
            </ToolbarIconButton>

            {menuOpen && (
              <div className="pear-popover absolute right-0 top-[34px] z-50 w-[236px] rounded-xl p-1.5 text-[12px]">
                <MenuActionRow
                  icon={<FolderOpen className="h-3.5 w-3.5" />}
                  label="打开文件…"
                  shortcut="Ctrl+O"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenFile();
                  }}
                />

                {recentFiles.length > 0 && (
                  <div>
                    <button
                      onClick={() => setRecentExpanded((v) => !v)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
                    >
                      <span className="flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 opacity-80" />
                        最近打开 ({recentFiles.length})
                      </span>
                      <span className="text-[10px] opacity-65">
                        {recentExpanded ? "收起" : "展开"}
                      </span>
                    </button>
                    {recentExpanded && (
                      <div className="my-1 max-h-[160px] overflow-y-auto rounded-lg bg-black/[0.03] p-1 dark:bg-white/[0.04]">
                        {recentFiles.slice(0, 10).map((filePath) => {
                          const name = filePath.split(/[\\/]/).pop() || filePath;
                          return (
                            <button
                              key={filePath}
                              title={filePath}
                              onClick={() => {
                                setMenuOpen(false);
                                setRecentExpanded(false);
                                onOpenRecent(filePath);
                              }}
                              className="flex w-full flex-col rounded-md px-2 py-1 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
                            >
                              <span className="truncate text-[11.5px] font-medium">
                                {name}
                              </span>
                              <span className="truncate text-[10px] opacity-65">
                                {filePath}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="my-1 h-[1px] bg-black/[0.07] dark:bg-white/[0.09]" />

                <MenuToggleRow
                  icon={<Route className="h-3.5 w-3.5" />}
                  label="显示路径面包屑栏"
                  checked={preferences.showPathBar}
                  onClick={() =>
                    onUpdatePreferences({ showPathBar: !preferences.showPathBar })
                  }
                />
                <MenuToggleRow
                  icon={<ListTree className="h-3.5 w-3.5" />}
                  label="文档大纲侧边栏"
                  shortcut="Ctrl+Shift+O"
                  checked={outlineOpen}
                  onClick={() => {
                    onToggleOutline();
                    setMenuOpen(false);
                  }}
                />
                <MenuToggleRow
                  icon={<WrapText className="h-3.5 w-3.5" />}
                  label="自动换行"
                  shortcut="Alt+Z"
                  checked={preferences.wordWrap}
                  onClick={() =>
                    onUpdatePreferences({ wordWrap: !preferences.wordWrap })
                  }
                />
                <MenuToggleRow
                  icon={<Hash className="h-3.5 w-3.5" />}
                  label="显示行号栏"
                  shortcut="Ctrl+L"
                  checked={preferences.showLineNumbers}
                  onClick={() =>
                    onUpdatePreferences({
                      showLineNumbers: !preferences.showLineNumbers,
                    })
                  }
                />
                <MenuToggleRow
                  icon={<Pilcrow className="h-3.5 w-3.5" />}
                  label="显示不可见字符"
                  shortcut="Ctrl+Shift+I"
                  checked={preferences.showInvisibles}
                  onClick={() =>
                    onUpdatePreferences({
                      showInvisibles: !preferences.showInvisibles,
                    })
                  }
                />

                <div className="my-1 h-[1px] bg-black/[0.07] dark:bg-white/[0.09]" />

                <MenuActionRow
                  icon={<Eye className="h-3.5 w-3.5" />}
                  label="免打扰专注全屏"
                  shortcut="F11"
                  onClick={() => {
                    setMenuOpen(false);
                    onUpdatePreferences({ zenMode: !preferences.zenMode });
                  }}
                />
                <MenuActionRow
                  icon={<Printer className="h-3.5 w-3.5" />}
                  label="打印 / 导出 PDF…"
                  shortcut="Ctrl+P"
                  onClick={() => {
                    setMenuOpen(false);
                    onPrint();
                  }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="h-4 w-[1px] bg-black/[0.08] dark:bg-white/[0.1]" />

        {/* Standard Windows 11 46x38 flush caption buttons */}
        <button
          onClick={minimizeWindow}
          title="最小化"
          className="flex h-[38px] w-[46px] items-center justify-center text-[#5c5c63] transition-colors hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#9c9ca4] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <Minus className="h-3.5 w-3.5" strokeWidth={1.6} />
        </button>
        <button
          onClick={handleToggleMaximize}
          title={isMaximized ? "还原窗口" : "最大化"}
          className="flex h-[38px] w-[46px] items-center justify-center text-[#5c5c63] transition-colors hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#9c9ca4] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          {isMaximized ? (
            <Minimize2 className="h-3 w-3" strokeWidth={1.6} />
          ) : (
            <Square className="h-3 w-3" strokeWidth={1.6} />
          )}
        </button>
        <button
          onClick={onRequestWindowClose}
          title="关闭窗口"
          className="flex h-[38px] w-[46px] items-center justify-center text-[#5c5c63] transition-colors hover:bg-[#E81123] hover:text-white dark:text-[#9c9ca4] dark:hover:bg-[#E81123] dark:hover:text-white"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.7} />
        </button>
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabMenu && menuTab && (
        <div
          ref={tabMenuRef}
          className="pear-popover fixed z-50 w-[184px] rounded-xl p-1 text-[12px]"
          style={{ left: tabMenu.x, top: tabMenu.y }}
        >
          <button
            onClick={() => {
              onCloseTab(menuTab.id);
              setTabMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
          >
            关闭标签页
          </button>
          <button
            onClick={() => {
              onCloseOtherTabs(menuTab.id);
              setTabMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
          >
            关闭其他标签页
          </button>
          <button
            onClick={() => {
              onCloseTabsToRight(menuTab.id);
              setTabMenu(null);
            }}
            className="flex w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
          >
            关闭右侧标签页
          </button>
          {menuTab.path && (
            <>
              <div className="my-1 h-[1px] bg-black/[0.07] dark:bg-white/[0.09]" />
              <button
                onClick={() => {
                  const targetPath = menuTab.path!;
                  setTabMenu(null);
                  copyTextToClipboard(targetPath)
                    .then(() => onCopyPathResult?.(true))
                    .catch(() => onCopyPathResult?.(false));
                }}
                className="flex w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
              >
                复制完整路径
              </button>
              <button
                onClick={() => {
                  revealInExplorer(menuTab.path!);
                  setTabMenu(null);
                }}
                className="flex w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
              >
                在资源管理器中显示
              </button>
            </>
          )}
        </div>
      )}
    </header>
  );
});

interface ToolbarIconButtonProps {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

const ToolbarIconButton: React.FC<ToolbarIconButtonProps> = ({
  title,
  active,
  onClick,
  children,
}) => (
  <button
    onClick={onClick}
    title={title}
    className={[
      "flex h-[28px] w-[28px] items-center justify-center rounded-md transition-colors",
      active
        ? "bg-[#007AFF]/[0.14] text-[#0066D6] dark:bg-[#0A84FF]/[0.2] dark:text-[#0A84FF]"
        : "text-[#4b4b52] hover:bg-black/[0.07] hover:text-[#18181b] dark:text-[#a1a1aa] dark:hover:bg-white/[0.09] dark:hover:text-[#f2f2f7]",
    ].join(" ")}
  >
    {children}
  </button>
);

const MenuActionRow: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}> = ({ icon, label, shortcut, onClick }) => (
  <button
    onClick={onClick}
    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
  >
    <span className="flex items-center gap-2">
      <span className="opacity-80">{icon}</span>
      <span>{label}</span>
    </span>
    {shortcut && <span className="text-[10.5px] opacity-60">{shortcut}</span>}
  </button>
);

const MenuToggleRow: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  checked: boolean;
  onClick: () => void;
}> = ({ icon, label, shortcut, checked, onClick }) => (
  <button
    onClick={onClick}
    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
  >
    <span className="flex items-center gap-2">
      <span className="opacity-80">{icon}</span>
      <span>{label}</span>
    </span>
    <span className="flex items-center gap-1.5">
      {shortcut && <span className="text-[10px] opacity-55">{shortcut}</span>}
      <span className="flex h-3.5 w-3.5 items-center justify-center">
        {checked && <Check className="h-3.5 w-3.5" strokeWidth={2.2} />}
      </span>
    </span>
  </button>
);
