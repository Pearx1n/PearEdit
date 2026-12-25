import React, { useMemo } from "react";
import {
  ChevronRight,
  Copy,
  FileText,
  Folder,
  Hash,
  Lock,
} from "lucide-react";
import {
  copyTextToClipboard,
  openDirectoryInExplorer,
  revealInExplorer,
} from "../services/tauriBridge";

interface PathBreadcrumbBarProps {
  path: string | null;
  title: string;
  isDirty: boolean;
  isReadonly: boolean;
  activeHeading: string | null;
  onSaveUntitled: () => void;
  onToggleOutline: () => void;
  onCopyPathResult: (ok: boolean) => void;
}

interface PathSegment {
  label: string;
  fullPath: string;
  isFile: boolean;
}

function splitPathSegments(filePath: string): PathSegment[] {
  const normalized = filePath.replace(/\//g, "\\");
  const isUnc = normalized.startsWith("\\\\");
  const parts = normalized.split("\\").filter(Boolean);
  if (parts.length === 0) return [];

  const segments: PathSegment[] = [];
  let acc = isUnc ? "\\" : "";

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i === 0 && !isUnc) {
      // Windows drive letter e.g. "D:" -> open "D:\"
      acc = `${part}\\`;
    } else if (i === 0 && isUnc) {
      acc = `\\\\${part}`;
    } else if (acc.endsWith("\\")) {
      acc = `${acc}${part}`;
    } else {
      acc = `${acc}\\${part}`;
    }

    segments.push({
      label: part,
      fullPath: acc,
      isFile: i === parts.length - 1,
    });
  }
  return segments;
}

export const PathBreadcrumbBar = React.memo(function PathBreadcrumbBar({
  path,
  title,
  isDirty,
  isReadonly,
  activeHeading,
  onSaveUntitled,
  onToggleOutline,
  onCopyPathResult,
}: PathBreadcrumbBarProps) {
  const segments = useMemo(
    () => (path ? splitPathSegments(path) : []),
    [path]
  );

  const handleCopyPath = () => {
    if (!path) return;
    copyTextToClipboard(path)
      .then(() => onCopyPathResult(true))
      .catch(() => onCopyPathResult(false));
  };

  return (
    <nav
      aria-label="文档路径导航"
      onContextMenu={(e) => {
        if (!path) return;
        e.preventDefault();
        handleCopyPath();
      }}
      className="pear-breadcrumb-bar group relative z-20 flex h-[28px] w-full shrink-0 items-center justify-between border-b border-black/[0.07] px-3 text-[12px] text-[#52525b] dark:border-white/[0.07] dark:text-[#a1a1aa]"
    >
      {/* Left: Interactive Path Breadcrumb */}
      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto pr-3">
        {path ? (
          <>
            {segments.map((seg, idx) => (
              <React.Fragment key={`${seg.fullPath}-${idx}`}>
                {idx > 0 && (
                  <ChevronRight
                    className="h-3 w-3 shrink-0 text-[#b0b0b6] dark:text-[#55555c]"
                    strokeWidth={1.7}
                  />
                )}
                <button
                  onClick={() => {
                    if (seg.isFile) {
                      revealInExplorer(seg.fullPath).catch(() => {});
                    } else {
                      openDirectoryInExplorer(seg.fullPath).catch(() => {});
                    }
                  }}
                  title={
                    seg.isFile
                      ? `${seg.fullPath}\n点击在资源管理器中定位 · 右键复制路径`
                      : `在资源管理器中打开 ${seg.fullPath}`
                  }
                  className={[
                    "flex max-w-[200px] shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
                    seg.isFile
                      ? "font-medium text-[#18181b] hover:bg-black/[0.06] dark:text-[#f4f4f5] dark:hover:bg-white/[0.08]"
                      : "text-[#52525b] hover:bg-black/[0.05] hover:text-[#18181b] dark:text-[#a1a1aa] dark:hover:bg-white/[0.07] dark:hover:text-[#f4f4f5]",
                  ].join(" ")}
                >
                  {seg.isFile ? (
                    <FileText
                      className="h-3 w-3 shrink-0 text-[#007AFF] opacity-85 dark:text-[#0A84FF]"
                      strokeWidth={1.7}
                    />
                  ) : idx === 0 ? (
                    <Folder
                      className="h-3 w-3 shrink-0 opacity-65"
                      strokeWidth={1.6}
                    />
                  ) : null}
                  <span className="truncate">{seg.label}</span>
                  {seg.isFile && isDirty && (
                    <span className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                  )}
                </button>
              </React.Fragment>
            ))}

            <button
              onClick={handleCopyPath}
              title="复制完整路径"
              className="ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded text-[#a1a1aa] opacity-0 transition-opacity hover:bg-black/[0.06] hover:text-[#1d1d1f] group-hover:opacity-100 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <Copy className="h-2.5 w-2.5" />
            </button>
          </>
        ) : (
          <div className="flex items-center gap-1.5 text-[#8e8e93]">
            <FileText className="h-3 w-3 shrink-0 opacity-70" strokeWidth={1.6} />
            <span className="font-medium text-[#48484a] dark:text-[#c7c7cc]">
              {title}
            </span>
            <span className="opacity-45">·</span>
            <button
              onClick={onSaveUntitled}
              className="rounded px-1 py-0.5 text-[11px] text-[#8e8e93] transition-colors hover:bg-black/[0.045] hover:text-[#007AFF] dark:hover:bg-white/[0.06] dark:hover:text-[#0A84FF]"
            >
              尚未保存至本地（点击保存）
            </button>
          </div>
        )}
      </div>

      {/* Right: Current Markdown Section Indicator & Readonly Badge */}
      <div className="flex shrink-0 items-center gap-2">
        {activeHeading && (
          <button
            onClick={onToggleOutline}
            title="当前章节（点击开关文档大纲 Ctrl+Shift+O）"
            className="flex max-w-[220px] items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#6e6e73] transition-colors hover:bg-black/[0.05] hover:text-[#1d1d1f] dark:text-[#98989f] dark:hover:bg-white/[0.07] dark:hover:text-white"
          >
            <Hash className="h-2.5 w-2.5 shrink-0 opacity-65" />
            <span className="truncate">{activeHeading}</span>
          </button>
        )}

        {isReadonly && (
          <span
            title="此文档为只读文件，可使用 Ctrl+Shift+S 另存为"
            className="flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
          >
            <Lock className="h-2.5 w-2.5" />
            只读
          </span>
        )}
      </div>
    </nav>
  );
});
