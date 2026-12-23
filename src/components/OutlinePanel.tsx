import React, { useMemo } from "react";
import { X } from "lucide-react";

export interface OutlineItem {
  level: number;
  text: string;
  line: number;
}

export function parseDocumentOutline(content: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = content.split("\n");
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const mdHeading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (mdHeading) {
      items.push({ level: mdHeading[1].length, text: mdHeading[2], line: i + 1 });
    }
  }
  return items;
}

interface OutlinePanelProps {
  content: string;
  onJump: (line: number) => void;
  onClose: () => void;
}

export const OutlinePanel: React.FC<OutlinePanelProps> = ({
  content,
  onJump,
  onClose,
}) => {
  const items = useMemo(() => parseDocumentOutline(content), [content]);

  return (
    <aside className="pear-chrome-bar flex w-[224px] shrink-0 flex-col border-l border-black/[0.07] dark:border-white/[0.08]">
      <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.07]">
        <span className="text-[11px] font-medium text-[#6e6e73] dark:text-[#98989f]">
          文档大纲
        </span>
        <button
          onClick={onClose}
          title="关闭大纲 (Ctrl+Shift+O)"
          className="flex h-5 w-5 items-center justify-center rounded text-[#8e8e93] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5">
        {items.length === 0 ? (
          <div className="px-2 py-4 text-center text-[11px] text-[#8e8e93]">
            未检测到 Markdown 标题
          </div>
        ) : (
          items.map((item, idx) => (
            <button
              key={`${item.line}-${idx}`}
              onClick={() => onJump(item.line)}
              title={`${item.text}（第 ${item.line} 行）`}
              className="block w-full truncate rounded-md py-1 pr-2 text-left text-[12px] text-[#3a3a3c] transition-colors hover:bg-black/[0.05] hover:text-[#1d1d1f] dark:text-[#d1d1d6] dark:hover:bg-white/[0.07] dark:hover:text-white"
              style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
            >
              {item.text}
            </button>
          ))
        )}
      </div>
    </aside>
  );
};
