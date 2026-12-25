import { useCallback, useEffect, useRef, useState } from "react";
import {
  ENCODING_OPTIONS,
  EditorPreferences,
  EncodingId,
  LineEnding,
} from "../types/editor";
import { syncWindowBackdropTheme } from "../services/tauriBridge";

const STORAGE_KEY = "pearedit:preferences:v1";

const DEFAULT_PREFERENCES: EditorPreferences = {
  theme: "system",
  fontFamily: "mono",
  fontSize: 14,
  lineHeight: 1.65,
  wordWrap: true,
  showLineNumbers: true,
  showInvisibles: false,
  showPathBar: true,
  tabSize: 4,
  zenMode: false,
  trimTrailingWhitespace: false,
  ensureFinalNewline: false,
  defaultEncoding: "utf-8",
  defaultLineEnding: "CRLF",
  autoCheckUpdates: true,
  autoDownloadUpdates: true,
};

const VALID_ENCODINGS = new Set<string>(ENCODING_OPTIONS.map((o) => o.id));

function sanitizePreferences(p: Partial<EditorPreferences>): EditorPreferences {
  const clamp = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.min(max, Math.max(min, v))
      : fallback;

  const defaultEncoding: EncodingId =
    typeof p.defaultEncoding === "string" && VALID_ENCODINGS.has(p.defaultEncoding)
      ? (p.defaultEncoding as EncodingId)
      : DEFAULT_PREFERENCES.defaultEncoding;

  const defaultLineEnding: LineEnding =
    p.defaultLineEnding === "LF" ||
    p.defaultLineEnding === "CRLF" ||
    p.defaultLineEnding === "CR"
      ? p.defaultLineEnding
      : DEFAULT_PREFERENCES.defaultLineEnding;

  return {
    theme: p.theme === "light" || p.theme === "dark" ? p.theme : "system",
    fontFamily: p.fontFamily === "sans" ? "sans" : "mono",
    fontSize: clamp(p.fontSize, 11, 28, DEFAULT_PREFERENCES.fontSize),
    lineHeight: Number(
      clamp(p.lineHeight, 1.2, 2.2, DEFAULT_PREFERENCES.lineHeight).toFixed(2)
    ),
    wordWrap: p.wordWrap !== false,
    showLineNumbers: p.showLineNumbers !== false,
    showInvisibles: p.showInvisibles === true,
    showPathBar: p.showPathBar !== false,
    tabSize: [2, 4, 8].includes(p.tabSize as number) ? (p.tabSize as number) : 4,
    zenMode: p.zenMode === true,
    trimTrailingWhitespace: p.trimTrailingWhitespace === true,
    ensureFinalNewline: p.ensureFinalNewline === true,
    defaultEncoding,
    defaultLineEnding,
    autoCheckUpdates: p.autoCheckUpdates !== false,
    autoDownloadUpdates: p.autoDownloadUpdates !== false,
  };
}

function loadPreferences(): EditorPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    return {
      ...sanitizePreferences(JSON.parse(raw) as Partial<EditorPreferences>),
      zenMode: false,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function usePreferences() {
  const [preferences, setPreferences] = useState<EditorPreferences>(loadPreferences);
  const [systemDark, setSystemDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const [micaSupported, setMicaSupported] = useState<boolean>(false);
  const backdropRequestIdRef = useRef(0);

  const isDark =
    preferences.theme === "dark" || (preferences.theme === "system" && systemDark);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", isDark);

    const reqId = ++backdropRequestIdRef.current;
    syncWindowBackdropTheme(isDark).then((supported) => {
      if (reqId !== backdropRequestIdRef.current) return;
      setMicaSupported(supported);
      root.classList.toggle("has-mica", supported);
    });
  }, [isDark]);

  useEffect(() => {
    try {
      const toPersist = { ...preferences, zenMode: false };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
    } catch {
      // ignore
    }
  }, [preferences]);

  const updatePreferences = useCallback((patch: Partial<EditorPreferences>) => {
    setPreferences((prev) =>
      sanitizePreferences({
        ...prev,
        ...patch,
        zenMode: patch.zenMode ?? prev.zenMode,
      })
    );
  }, []);

  const resetPreferences = useCallback(() => {
    setPreferences(DEFAULT_PREFERENCES);
  }, []);

  const zoomIn = useCallback(() => {
    setPreferences((prev) =>
      sanitizePreferences({ ...prev, fontSize: prev.fontSize + 1 })
    );
  }, []);

  const zoomOut = useCallback(() => {
    setPreferences((prev) =>
      sanitizePreferences({ ...prev, fontSize: prev.fontSize - 1 })
    );
  }, []);

  const resetZoom = useCallback(() => {
    setPreferences((prev) => sanitizePreferences({ ...prev, fontSize: 14 }));
  }, []);

  return {
    preferences,
    isDark,
    micaSupported,
    updatePreferences,
    resetPreferences,
    zoomIn,
    zoomOut,
    resetZoom,
  };
}
