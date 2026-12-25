import React, { useEffect, useRef, useState } from "react";

interface GotoLineBarProps {
  maxLine: number;
  onGoto: (line: number) => void;
  onClose: () => void;
}

export const GotoLineBar: React.FC<GotoLineBarProps> = ({
  maxLine,
  onGoto,
  onClose,
}) => {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      data-pear-overlay="goto-bar"
      className="pear-popover absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-xl px-3 py-2 text-[12px]"
    >
      <span className="text-[#6e6e73] dark:text-[#a1a1aa]">
        跳转到行 (1–{maxLine.toLocaleString()})
      </span>
      <input
        ref={inputRef}
        value={value}
        inputMode="numeric"
        placeholder="行号"
        onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ""))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const n = parseInt(value, 10);
            if (Number.isFinite(n)) {
              onGoto(Math.min(maxLine, Math.max(1, n)));
            }
            onClose();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        className="w-24 rounded-md border border-black/[0.1] bg-white/80 px-2 py-1 text-[12px] text-[#1d1d1f] outline-none focus:border-[#007AFF] dark:border-white/[0.12] dark:bg-[#1c1c1e]/90 dark:text-[#f2f2f7] dark:focus:border-[#0A84FF]"
      />
    </div>
  );
};
