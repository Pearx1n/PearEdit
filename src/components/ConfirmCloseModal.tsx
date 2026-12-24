import React, { useEffect, useRef } from "react";
import { FileWarning } from "lucide-react";

interface ConfirmCloseModalProps {
  title: string;
  message: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export const ConfirmCloseModal: React.FC<ConfirmCloseModalProps> = ({
  title,
  message,
  onSave,
  onDiscard,
  onCancel,
}) => {
  const saveRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    saveRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter") {
        const active = document.activeElement;
        if (active instanceof HTMLButtonElement && active !== saveRef.current) {
          return;
        }
        e.preventDefault();
        onSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, onSave]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[2px] dark:bg-black/45"
      onClick={onCancel}
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="pear-popover w-[372px] rounded-2xl p-5 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
          <FileWarning className="h-5 w-5" strokeWidth={1.7} />
        </div>

        <h3 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
          {title}
        </h3>
        <p className="mt-1.5 whitespace-pre-line text-[12px] leading-relaxed text-[#6e6e73] dark:text-[#a1a1aa]">
          {message}
        </p>

        <div className="mt-5 flex items-center justify-center gap-2">
          <button
            onClick={onDiscard}
            className="flex-1 rounded-lg bg-black/[0.06] py-1.5 text-[12px] font-medium text-[#d92d20] transition-colors hover:bg-red-500/12 dark:bg-white/[0.08] dark:text-red-400 dark:hover:bg-red-500/20"
          >
            不保存
          </button>
          <button
            onClick={onCancel}
            className="flex-1 rounded-lg bg-black/[0.06] py-1.5 text-[12px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.1] dark:bg-white/[0.08] dark:text-[#e5e5ea] dark:hover:bg-white/[0.14]"
          >
            取消 (Esc)
          </button>
          <button
            ref={saveRef}
            onClick={onSave}
            className="flex-1 rounded-lg bg-[#007AFF] py-1.5 text-[12px] font-medium text-white shadow-sm transition-colors hover:bg-[#0066d6] dark:bg-[#0A84FF] dark:hover:bg-[#0071e3]"
          >
            保存 (Enter)
          </button>
        </div>
      </div>
    </div>
  );
};
