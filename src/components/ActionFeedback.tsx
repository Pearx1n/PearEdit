import React, { useLayoutEffect, useRef } from "react";
import {
  ALargeSmall,
  Check,
  CircleAlert,
  ClipboardCheck,
  Copy,
  CornerDownLeft,
  FileCode2,
  Info,
  ListOrdered,
  Redo2,
  Scissors,
  TriangleAlert,
  Undo2,
  WrapText,
} from "lucide-react";
import type {
  ActionFeedbackIcon,
  ActionFeedbackState,
} from "../hooks/useActionFeedback";

interface ActionFeedbackProps {
  feedback: ActionFeedbackState;
  onMeasureWidth?: (width: number) => void;
}

function renderFeedbackIcon(
  icon: ActionFeedbackIcon,
  tone: "normal" | "warning",
  compact = false
): React.ReactNode {
  const sizeClass = compact ? "h-[13px] w-[13px] shrink-0" : "h-[14px] w-[14px] shrink-0";
  const colorClass =
    tone === "warning"
      ? "text-[#9E650B] dark:text-[#E6BB73]"
      : "text-[#136DC1] dark:text-[#75BAFF]";
  const strokeWidth = icon === "save" ? 2 : 1.7;
  const props = {
    className: `${sizeClass} ${colorClass}`,
    strokeWidth,
    "aria-hidden": true as const,
  };

  switch (icon) {
    case "copy":
      return <Copy {...props} />;
    case "cut":
      return <Scissors {...props} />;
    case "paste":
      return <ClipboardCheck {...props} />;
    case "undo":
      return <Undo2 {...props} />;
    case "redo":
      return <Redo2 {...props} />;
    case "wordWrap":
      return <WrapText {...props} />;
    case "lineNumbers":
      return <ListOrdered {...props} />;
    case "fontSize":
      return <ALargeSmall {...props} />;
    case "save":
      return <Check {...props} />;
    case "encoding":
      return <FileCode2 {...props} />;
    case "lineEnding":
      return <CornerDownLeft {...props} />;
    case "readonly":
      return <TriangleAlert {...props} />;
    case "error":
      return <CircleAlert {...props} />;
    case "info":
    default:
      return <Info {...props} />;
  }
}

/**
 * Scheme B「毛玻璃微胶囊」— Floating micro-capsule rendered inside the editor viewport
 * when placement is "bottom" (default) or "top" (smart avoidance).
 * Outer wrapper owns horizontal centering & vertical placement; inner capsule owns
 * opacity/scale animations so transforms never conflict or jump.
 */
export const ActionFeedback: React.FC<ActionFeedbackProps> = ({
  feedback,
  onMeasureWidth,
}) => {
  const capsuleRef = useRef<HTMLDivElement | null>(null);

  const showFloating =
    feedback.visible &&
    (feedback.placement === "bottom" || feedback.placement === "top");

  useLayoutEffect(() => {
    if (!showFloating || !capsuleRef.current || !onMeasureWidth) return;
    const width = capsuleRef.current.getBoundingClientRect().width;
    if (width > 0) onMeasureWidth(width);
  }, [showFloating, feedback.text, feedback.icon, onMeasureWidth]);

  return (
    <>
      {/* Persistent polite live region (throttled updates, never steals focus) */}
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {feedback.visible ? feedback.srAnnouncement : ""}
      </span>

      {showFloating && (
        <div
          className={[
            "pointer-events-none select-none absolute left-1/2 z-40 -translate-x-1/2 max-w-[calc(100%-24px)]",
            feedback.placement === "top" ? "top-[15px]" : "bottom-[15px]",
          ].join(" ")}
        >
          <div
            ref={capsuleRef}
            className={[
              "pear-action-capsule",
              "inline-flex h-[30px] min-w-[72px] max-w-[280px] items-center justify-center gap-[7px]",
              "rounded-full border pl-[11px] pr-[13px]",
              "text-[12.5px] font-medium leading-[18px] tabular-nums whitespace-nowrap",
              feedback.phase === "entering"
                ? "pear-action-enter"
                : feedback.phase === "exiting"
                  ? "pear-action-exit"
                  : "",
            ].join(" ")}
          >
            <span
              key={feedback.pulseSeq}
              className={
                feedback.pulseSeq > 0
                  ? "inline-flex items-center justify-center pear-action-icon-pulse"
                  : "inline-flex items-center justify-center"
              }
            >
              {renderFeedbackIcon(feedback.icon, feedback.tone, false)}
            </span>
            <span className="truncate">{feedback.text}</span>
          </div>
        </div>
      )}
    </>
  );
};

/**
 * Tier-3 degraded inline feedback rendered inside the 28px StatusBar
 * when both bottom and top editor edges are occupied by text/cursor/overlays.
 */
export const StatusBarInlineFeedback: React.FC<{
  feedback: ActionFeedbackState;
}> = ({ feedback }) => {
  if (!feedback.visible || feedback.placement !== "statusbar") return null;

  return (
    <div
      className={[
        "pointer-events-none select-none inline-flex h-[20px] max-w-[220px] items-center gap-[5px]",
        "rounded-full border border-black/[0.09] bg-white/80 px-2 text-[11.5px] font-medium leading-none",
        "text-[#222832] tabular-nums whitespace-nowrap",
        "dark:border-white/[0.12] dark:bg-[#303136]/85 dark:text-[#F0F3F8]",
        feedback.phase === "entering"
          ? "pear-action-enter"
          : feedback.phase === "exiting"
            ? "pear-action-exit"
            : "",
      ].join(" ")}
    >
      <span
        key={feedback.pulseSeq}
        className={
          feedback.pulseSeq > 0
            ? "inline-flex items-center justify-center pear-action-icon-pulse"
            : "inline-flex items-center justify-center"
        }
      >
        {renderFeedbackIcon(feedback.icon, feedback.tone, true)}
      </span>
      <span className="truncate">{feedback.text}</span>
    </div>
  );
};
