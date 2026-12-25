import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import {
  FeedbackPlacement,
  chooseFeedbackPlacement,
  collectOccupiedEditorRects,
} from "../utils/feedbackPlacement";

export type ActionFeedbackIcon =
  | "copy"
  | "cut"
  | "paste"
  | "undo"
  | "redo"
  | "wordWrap"
  | "lineNumbers"
  | "fontSize"
  | "save"
  | "encoding"
  | "lineEnding"
  | "readonly"
  | "error"
  | "info";

export type ActionFeedbackTone = "normal" | "warning";

export interface ActionFeedbackInput {
  icon: ActionFeedbackIcon;
  text: string;
  durationMs: number;
  tone?: ActionFeedbackTone;
  isCritical?: boolean;
}

export interface ActionFeedbackState {
  visible: boolean;
  phase: "entering" | "shown" | "exiting";
  icon: ActionFeedbackIcon;
  text: string;
  tone: ActionFeedbackTone;
  isCritical: boolean;
  pulseSeq: number; // Increments ONLY on in-place continuous refresh (drives icon-only micro-pulse)
  placement: FeedbackPlacement;
  srAnnouncement: string;
}

const EXIT_DURATION_MS = 160;
const SR_THROTTLE_MS = 450;

export const FEEDBACK_PRESETS = {
  copyPlain: (): ActionFeedbackInput => ({
    icon: "copy",
    text: "已复制",
    durationMs: 900,
    tone: "normal",
  }),
  copyChars: (count: number): ActionFeedbackInput => ({
    icon: "copy",
    text: `已复制 ${count} 字符`,
    durationMs: 1050,
    tone: "normal",
  }),
  copyLines: (count: number): ActionFeedbackInput => ({
    icon: "copy",
    text: `已复制 ${count} 行`,
    durationMs: 1050,
    tone: "normal",
  }),
  cutChars: (count: number): ActionFeedbackInput => ({
    icon: "cut",
    text: `已剪切 ${count} 字符`,
    durationMs: 1050,
    tone: "normal",
  }),
  cutLines: (count: number): ActionFeedbackInput => ({
    icon: "cut",
    text: `已剪切 ${count} 行`,
    durationMs: 1050,
    tone: "normal",
  }),
  pasteLines: (count: number): ActionFeedbackInput => ({
    icon: "paste",
    text: `已粘贴 ${count} 行`,
    durationMs: 1000,
    tone: "normal",
  }),
  undo: (): ActionFeedbackInput => ({
    icon: "undo",
    text: "已撤销",
    durationMs: 850,
    tone: "normal",
  }),
  redo: (): ActionFeedbackInput => ({
    icon: "redo",
    text: "已重做",
    durationMs: 850,
    tone: "normal",
  }),
  wordWrap: (enabled: boolean): ActionFeedbackInput => ({
    icon: "wordWrap",
    text: enabled ? "已开启自动换行" : "已关闭自动换行",
    durationMs: 1350,
    tone: "normal",
  }),
  lineNumbers: (enabled: boolean): ActionFeedbackInput => ({
    icon: "lineNumbers",
    text: enabled ? "已显示行号" : "已隐藏行号",
    durationMs: 1300,
    tone: "normal",
  }),
  fontSize: (size: number): ActionFeedbackInput => ({
    icon: "fontSize",
    text: `字号 ${size} px`,
    durationMs: 950,
    tone: "normal",
  }),
  saved: (): ActionFeedbackInput => ({
    icon: "save",
    text: "已保存",
    durationMs: 1450,
    tone: "normal",
  }),
  encoding: (shortLabel: string): ActionFeedbackInput => ({
    icon: "encoding",
    text: `编码 ${shortLabel}`,
    durationMs: 1450,
    tone: "normal",
  }),
  lineEnding: (eol: string): ActionFeedbackInput => ({
    icon: "lineEnding",
    text: `换行符 ${eol}`,
    durationMs: 1450,
    tone: "normal",
  }),
  readonlyWarning: (): ActionFeedbackInput => ({
    icon: "readonly",
    text: "文件只读，请另存为",
    durationMs: 2600,
    tone: "warning",
    isCritical: true,
  }),
  error: (message: string): ActionFeedbackInput => ({
    icon: "error",
    text: message.replace(/[！!。.]+\s*$/, ""),
    durationMs: 2600,
    tone: "warning",
    isCritical: true,
  }),
  warning: (message: string): ActionFeedbackInput => ({
    icon: "readonly",
    text: message.replace(/[！!。.]+\s*$/, ""),
    durationMs: 2400,
    tone: "warning",
    isCritical: true,
  }),
  notice: (message: string, durationMs = 1450): ActionFeedbackInput => ({
    icon: "info",
    text: message.replace(/[！!。.]+\s*$/, ""),
    durationMs,
    tone: "normal",
  }),
};

/**
 * Estimate capsule width in px before DOM measurement so initial placement is accurate.
 */
function estimateCapsuleWidth(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 127 ? 12.5 : 7.2;
  }
  // 11px left + 14px icon + 7px gap + text + 13px right + 4px safety
  return Math.min(280, Math.max(72, Math.ceil(49 + units)));
}

interface UseActionFeedbackOptions {
  hostRef: React.RefObject<HTMLDivElement | null>;
  getEditorView: () => EditorView | null;
  zenMode: boolean;
  overlayDepKey: string;
}

export function useActionFeedback({
  hostRef,
  getEditorView,
  zenMode,
  overlayDepKey,
}: UseActionFeedbackOptions) {
  const [feedback, setFeedback] = useState<ActionFeedbackState>({
    visible: false,
    phase: "shown",
    icon: "copy",
    text: "",
    tone: "normal",
    isCritical: false,
    pulseSeq: 0,
    placement: "bottom",
    srAnnouncement: "",
  });

  const hideTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const srTimerRef = useRef<number | null>(null);
  const rafMeasureRef = useRef<number | null>(null);
  const capsuleWidthRef = useRef<number>(140);
  const stateRef = useRef(feedback);
  stateRef.current = feedback;
  const zenModeRef = useRef(zenMode);
  zenModeRef.current = zenMode;
  const lastSrAtRef = useRef<number>(0);

  const clearAllTimers = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    if (srTimerRef.current !== null) {
      window.clearTimeout(srTimerRef.current);
      srTimerRef.current = null;
    }
    if (rafMeasureRef.current !== null) {
      window.cancelAnimationFrame(rafMeasureRef.current);
      rafMeasureRef.current = null;
    }
  }, []);

  const computeCurrentPlacement = useCallback(
    (textForWidth: string, isCritical: boolean): FeedbackPlacement => {
      const hostEl = hostRef.current;
      if (!hostEl) {
        return zenModeRef.current ? (isCritical ? "top" : "hidden") : "statusbar";
      }
      const hostRect = hostEl.getBoundingClientRect();
      const view = getEditorView();
      const occupied = collectOccupiedEditorRects(hostEl, view);
      const width = Math.max(estimateCapsuleWidth(textForWidth), capsuleWidthRef.current);
      return chooseFeedbackPlacement(hostRect, width, occupied, {
        zenMode: zenModeRef.current,
        isCritical,
      });
    },
    [getEditorView, hostRef]
  );

  const reevaluatePlacement = useCallback(() => {
    if (!stateRef.current.visible) return;
    if (rafMeasureRef.current !== null) return;
    rafMeasureRef.current = window.requestAnimationFrame(() => {
      rafMeasureRef.current = null;
      const cur = stateRef.current;
      if (!cur.visible) return;
      const nextPlacement = computeCurrentPlacement(cur.text, cur.isCritical);
      if (nextPlacement !== cur.placement) {
        setFeedback((prev) =>
          prev.visible ? { ...prev, placement: nextPlacement } : prev
        );
      }
    });
  }, [computeCurrentPlacement]);

  const reportMeasuredWidth = useCallback(
    (width: number) => {
      if (width > 0 && Math.abs(width - capsuleWidthRef.current) > 2) {
        capsuleWidthRef.current = width;
        reevaluatePlacement();
      }
    },
    [reevaluatePlacement]
  );

  const showFeedback = useCallback(
    (input: ActionFeedbackInput) => {
      const cleanText = input.text.trim();
      if (!cleanText) return;

      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }

      const isCritical = input.isCritical === true;
      const estWidth = estimateCapsuleWidth(cleanText);
      capsuleWidthRef.current = estWidth;
      const placement = computeCurrentPlacement(cleanText, isCritical);

      // Zen Mode with no safe space: normal operations stay silent
      if (placement === "hidden" && !isCritical) {
        if (stateRef.current.visible) {
          setFeedback((prev) => ({ ...prev, visible: false }));
        }
        return;
      }

      const wasAlive = stateRef.current.visible && stateRef.current.phase !== "exiting";
      const now = Date.now();
      const shouldAnnounceNow = now - lastSrAtRef.current >= SR_THROTTLE_MS;

      if (srTimerRef.current !== null) {
        window.clearTimeout(srTimerRef.current);
        srTimerRef.current = null;
      }

      if (shouldAnnounceNow) {
        lastSrAtRef.current = now;
      } else {
        srTimerRef.current = window.setTimeout(() => {
          srTimerRef.current = null;
          lastSrAtRef.current = Date.now();
          setFeedback((prev) =>
            prev.visible ? { ...prev, srAnnouncement: prev.text } : prev
          );
        }, SR_THROTTLE_MS);
      }

      setFeedback((prev) => ({
        visible: true,
        phase: wasAlive ? "shown" : "entering",
        icon: input.icon,
        text: cleanText,
        tone: input.tone ?? "normal",
        isCritical,
        pulseSeq: wasAlive ? prev.pulseSeq + 1 : 0,
        placement,
        srAnnouncement: shouldAnnounceNow ? cleanText : prev.srAnnouncement,
      }));

      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setFeedback((prev) =>
          prev.visible ? { ...prev, phase: "exiting" } : prev
        );
        unmountTimerRef.current = window.setTimeout(() => {
          unmountTimerRef.current = null;
          setFeedback((prev) => ({
            ...prev,
            visible: false,
            phase: "shown",
          }));
        }, EXIT_DURATION_MS);
      }, input.durationMs);
    },
    [computeCurrentPlacement]
  );

  // Re-evaluate placement when Zen mode or overlay visibility (Find/Goto/Update) changes
  useEffect(() => {
    reevaluatePlacement();
  }, [zenMode, overlayDepKey, reevaluatePlacement]);

  // Re-evaluate placement on host resize
  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      reevaluatePlacement();
    });
    observer.observe(hostEl);
    return () => observer.disconnect();
  }, [hostRef, reevaluatePlacement]);

  // Cleanup all timers/RAF on unmount
  useEffect(() => clearAllTimers, [clearAllTimers]);

  return {
    feedback,
    showFeedback,
    reevaluatePlacement,
    reportMeasuredWidth,
  };
}
