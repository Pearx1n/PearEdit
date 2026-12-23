import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, RefreshCw } from "lucide-react";
import {
  CursorInfo,
  DocumentStats,
  DocumentTab,
  ENCODING_OPTIONS,
  EncodingId,
  LineEnding,
  SyntaxId,
  getEncodingLabel,
} from "../types/editor";
import { SYNTAX_OPTIONS, getSyntaxLabel } from "../utils/syntax";
import { formatBytes } from "../utils/stats";

interface StatusBarProps {
  tab: DocumentTab;
  cursor: CursorInfo;
  stats: DocumentStats;
  liveSizeBytes: number;
  onChangeLineEnding: (lineEnding: LineEnding) => void;
  onConvertEncoding: (encoding: EncodingId) => void;
  onReinterpretEncoding: (encoding: EncodingId) => void;
  onChangeSyntax: (syntax: SyntaxId) => void;
}

type OpenMenu = "eol" | "encoding" | "syntax" | null;

export const StatusBar = React.memo(
  function StatusBar({
    tab,
    cursor,
    stats,
    liveSizeBytes,
    onChangeLineEnding,
    onConvertEncoding,
    onReinterpretEncoding,
    onChangeSyntax,
  }: StatusBarProps) {
    const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
    const [encodingAction, setEncodingAction] = useState<"convert" | "reinterpret">(
      "convert"
    );
    const menusRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (!openMenu) return;
      const handleOutside = (e: MouseEvent) => {
        if (menusRef.current && !menusRef.current.contains(e.target as Node)) {
          setOpenMenu(null);
        }
      };
      const handleEsc = (e: KeyboardEvent) => {
        if (e.key === "Escape") setOpenMenu(null);
      };
      document.addEventListener("mousedown", handleOutside);
      document.addEventListener("keydown", handleEsc);
      return () => {
        document.removeEventListener("mousedown", handleOutside);
        document.removeEventListener("keydown", handleEsc);
      };
    }, [openMenu]);

    const lineEndings: { id: LineEnding; label: string; desc: string }[] = [
      { id: "LF", label: "LF", desc: "Unix / macOS (\\n)" },
      { id: "CRLF", label: "CRLF", desc: "Windows (\\r\\n)" },
      { id: "CR", label: "CR", desc: "经典 Mac (\\r)" },
    ];

    return (
      <footer className="pear-chrome-bar relative z-20 flex h-[26px] w-full shrink-0 items-center justify-between border-t border-black/[0.07] px-3 text-[11px] text-[#6e6e73] dark:border-white/[0.08] dark:text-[#98989f]">
        {/* Left: Calm Cursor Position, Document Stats & Size */}
        <div className="flex min-w-0 items-center gap-3 tabular-nums">
          <span className="truncate">
            行 {cursor.line}, 列 {cursor.column}
            {cursor.selectionLength > 0 && (
              <span className="ml-1.5 text-[#007AFF] dark:text-[#0A84FF]">
                (已选 {cursor.selectionLength} 字符
                {cursor.selectionWords > 0 ? ` / ${cursor.selectionWords} 词` : ""}
                {cursor.selectedLines > 1 ? ` / ${cursor.selectedLines} 行` : ""})
              </span>
            )}
          </span>

          <span className="h-2.5 w-[1px] bg-black/[0.1] dark:bg-white/[0.12]" />

          <span className="hidden truncate sm:inline">
            {stats.lines.toLocaleString()} 行 · {stats.chars.toLocaleString()} 字符
            {stats.words >= 0 ? ` · ${stats.words.toLocaleString()} 词` : ""}
          </span>

          {liveSizeBytes > 0 && (
            <>
              <span className="hidden h-2.5 w-[1px] bg-black/[0.1] md:inline dark:bg-white/[0.12]" />
              <span className="hidden text-[#8e8e93] md:inline">
                {formatBytes(liveSizeBytes)}
              </span>
            </>
          )}
        </div>

        {/* Right: Three Micro-Capsule Format Controls */}
        <div ref={menusRef} className="relative flex shrink-0 items-center gap-1.5">
          {/* 1. Line Ending */}
          <div className="relative">
            <StatusCapsuleButton
              label={tab.hasMixedLineEndings ? `${tab.lineEnding}·混合` : tab.lineEnding}
              active={openMenu === "eol"}
              title={
                tab.hasMixedLineEndings
                  ? "文件包含混合换行符，保存时将统一为所选格式"
                  : "切换换行符格式"
              }
              onClick={() => setOpenMenu((m) => (m === "eol" ? null : "eol"))}
            />
            {openMenu === "eol" && (
              <div className="pear-popover absolute bottom-[28px] right-0 z-50 w-[184px] rounded-xl p-1 text-[12px]">
                <div className="px-2.5 py-1 text-[10px] font-medium text-[#8e8e93]">
                  行尾换行符
                </div>
                {lineEndings.map((item) => {
                  const selected = tab.lineEnding === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        onChangeLineEnding(item.id);
                        setOpenMenu(null);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
                    >
                      <div>
                        <div className="font-medium leading-tight">{item.label}</div>
                        <div className="text-[10px] opacity-70">{item.desc}</div>
                      </div>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Encoding */}
          <div className="relative">
            <StatusCapsuleButton
              label={getEncodingLabel(tab.encoding)}
              active={openMenu === "encoding"}
              title="切换或重新解释字符编码"
              onClick={() =>
                setOpenMenu((m) => (m === "encoding" ? null : "encoding"))
              }
            />
            {openMenu === "encoding" && (
              <div className="pear-popover absolute bottom-[28px] right-0 z-50 w-[238px] rounded-xl p-1.5 text-[12px]">
                {tab.path && (
                  <div className="mb-1.5 grid grid-cols-2 gap-1 rounded-lg bg-black/[0.045] p-0.5 text-[11px] dark:bg-white/[0.06]">
                    <button
                      onClick={() => setEncodingAction("convert")}
                      className={[
                        "rounded-md py-1 transition-all",
                        encodingAction === "convert"
                          ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                          : "text-[#6e6e73] dark:text-[#98989f]",
                      ].join(" ")}
                    >
                      转换保存编码
                    </button>
                    <button
                      onClick={() => setEncodingAction("reinterpret")}
                      className={[
                        "flex items-center justify-center gap-1 rounded-md py-1 transition-all",
                        encodingAction === "reinterpret"
                          ? "bg-white font-medium text-[#1d1d1f] shadow-sm dark:bg-[#3a3a40] dark:text-white"
                          : "text-[#6e6e73] dark:text-[#98989f]",
                      ].join(" ")}
                    >
                      <RefreshCw className="h-3 w-3" />
                      重新解释
                    </button>
                  </div>
                )}

                <div className="max-h-[260px] overflow-y-auto">
                  {ENCODING_OPTIONS.map((enc) => {
                    const selected = tab.encoding === enc.id;
                    return (
                      <button
                        key={enc.id}
                        onClick={() => {
                          if (tab.path && encodingAction === "reinterpret") {
                            onReinterpretEncoding(enc.id);
                          } else {
                            onConvertEncoding(enc.id);
                          }
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
                      >
                        <span>{enc.label}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 3. Syntax Mode */}
          <div className="relative">
            <StatusCapsuleButton
              label={getSyntaxLabel(tab.syntax)}
              active={openMenu === "syntax"}
              title="选择语法高亮模式"
              onClick={() => setOpenMenu((m) => (m === "syntax" ? null : "syntax"))}
            />
            {openMenu === "syntax" && (
              <div className="pear-popover absolute bottom-[28px] right-0 z-50 w-[184px] rounded-xl p-1 text-[12px]">
                <div className="px-2.5 py-1 text-[10px] font-medium text-[#8e8e93]">
                  语法模式
                </div>
                <div className="max-h-[260px] overflow-y-auto">
                  {SYNTAX_OPTIONS.map((syn) => {
                    const selected = tab.syntax === syn.id;
                    return (
                      <button
                        key={syn.id}
                        onClick={() => {
                          onChangeSyntax(syn.id);
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF] hover:text-white dark:hover:bg-[#0A84FF]"
                      >
                        <span>{syn.label}</span>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </footer>
    );
  },
  (prev, next) =>
    prev.cursor === next.cursor &&
    prev.stats === next.stats &&
    prev.liveSizeBytes === next.liveSizeBytes &&
    prev.tab.id === next.tab.id &&
    prev.tab.encoding === next.tab.encoding &&
    prev.tab.lineEnding === next.tab.lineEnding &&
    prev.tab.syntax === next.tab.syntax &&
    prev.tab.hasMixedLineEndings === next.tab.hasMixedLineEndings &&
    prev.tab.path === next.tab.path
);

interface StatusCapsuleButtonProps {
  label: string;
  title: string;
  active: boolean;
  onClick: () => void;
}

const StatusCapsuleButton: React.FC<StatusCapsuleButtonProps> = ({
  label,
  title,
  active,
  onClick,
}) => (
  <button
    onClick={onClick}
    title={title}
    className={[
      "flex h-[18px] items-center gap-0.5 rounded-full px-2 text-[11px] font-medium transition-colors",
      active
        ? "bg-[#007AFF]/15 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
        : "bg-black/[0.04] text-[#48484a] hover:bg-black/[0.08] hover:text-[#1d1d1f] dark:bg-white/[0.06] dark:text-[#c7c7cc] dark:hover:bg-white/[0.12] dark:hover:text-white",
    ].join(" ")}
  >
    <span>{label}</span>
    <ChevronDown className="h-2.5 w-2.5 opacity-60" strokeWidth={2} />
  </button>
);
