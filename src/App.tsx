import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, ExternalLink, EyeOff, FileUp, ShieldCheck, X } from "lucide-react";
import {
  CursorInfo,
  DocumentStats,
  DocumentTab,
  EditorPreferences,
  EncodingId,
  LineEnding,
  SaveFileResult,
  SaveTextFileOptions,
  SyntaxId,
  TabSummary,
  UpdateCheckResult,
  getEncodingLabel,
} from "./types/editor";
import { usePreferences } from "./store/usePreferences";
import { TitleBar } from "./components/TitleBar";
import { PathBreadcrumbBar } from "./components/PathBreadcrumbBar";
import { EditorCore, EditorCoreHandle } from "./components/EditorCore";
import { FindReplaceBar } from "./components/FindReplaceBar";
import { SizeLabelMode, StatusBar } from "./components/StatusBar";
import { ConfirmCloseModal } from "./components/ConfirmCloseModal";
import { GotoLineBar } from "./components/GotoLineBar";
import { OutlinePanel, parseDocumentOutline } from "./components/OutlinePanel";
import { AppUpdateState, PreferencesModal } from "./components/PreferencesModal";
import { ActionFeedback } from "./components/ActionFeedback";
import {
  FEEDBACK_PRESETS,
  useActionFeedback,
} from "./hooks/useActionFeedback";
import { computeDocumentStats, estimateEncodedBytes } from "./utils/stats";
import { detectSyntaxFromFilename } from "./utils/syntax";
import {
  applyDownloadedUpdate,
  checkForUpdates,
  confirmDialog,
  destroyAppWindow,
  downloadUpdateAsset,
  getStartupFiles,
  isTauriRuntime,
  openReleasePage,
  pickOpenFilePaths,
  pickSaveFilePath,
  readTextFile,
  reopenTextFileWithEncoding,
  saveTextFile,
  setNativeWindowTitle,
  setWindowFullscreen,
  subscribeCloseRequestedEvent,
  subscribeDragDrop,
  subscribeOpenFilesEvent,
  subscribeUpdateDownloadProgress,
  subscribeWindowCloseRequested,
  syncDirtyState,
} from "./services/tauriBridge";

const RECOVERY_KEY = "pearedit:recovery:v1";
const RECENT_KEY = "pearedit:recent:v1";
const RECOVERY_MAX_CHARS = 4_000_000;

interface RecoveryEntry {
  tabId?: string;
  title: string;
  path: string | null;
  content: string;
  encoding: EncodingId;
  lineEnding: LineEnding;
  savedAt: number;
  sourceModifiedMs?: number | null;
  sourceSizeBytes?: number;
  sourceContentHash?: string | null;
}

interface RecoveryPayloadV2 {
  version: 2;
  updatedAt: number;
  skippedLargeTabs: string[];
  entries: RecoveryEntry[];
}

function normalizePathKey(p: string): string {
  return p.trim().replace(/\//g, "\\").toLowerCase();
}

function enqueueSerialized<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, tail);
  tail.finally(() => {
    if (queues.get(key) === tail) {
      queues.delete(key);
    }
  });
  return next;
}

let untitledCounter = 1;

function createEmptyTab(
  initialContent = "",
  defaultEncoding: EncodingId = "utf-8",
  defaultLineEnding: LineEnding = "CRLF"
): DocumentTab {
  const index = untitledCounter++;
  const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const size = new TextEncoder().encode(initialContent).length;
  return {
    id,
    title: index === 1 ? "未命名.txt" : `未命名 ${index}.txt`,
    path: null,
    content: initialContent,
    savedContent: initialContent,
    encoding: defaultEncoding,
    lineEnding: defaultLineEnding,
    savedEncoding: defaultEncoding,
    savedLineEnding: defaultLineEnding,
    syntax: "plain",
    isDirty: false,
    isLargeFile: false,
    isReadonly: false,
    sizeBytes: size,
    modifiedMs: null,
    savedSizeBytes: 0,
    savedContentHash: null,
    revision: 0,
    hadDecodeErrors: false,
    hasMixedLineEndings: false,
    externalVersion: 0,
  };
}

function normalizeEncoding(enc: string): EncodingId {
  const lower = enc.toLowerCase();
  const valid: EncodingId[] = [
    "utf-8",
    "utf-8-bom",
    "gb18030",
    "gbk",
    "gb2312",
    "big5",
    "utf-16le",
    "utf-16be",
    "utf-32le",
    "utf-32be",
    "shift_jis",
    "euc-kr",
    "windows-1252",
  ];
  return valid.includes(lower as EncodingId) ? (lower as EncodingId) : "utf-8";
}

function normalizeLineEnding(eol: string): LineEnding {
  const upper = eol.toUpperCase();
  if (upper === "LF" || upper === "CRLF" || upper === "CR") return upper;
  return "CRLF";
}

function applySaveTransforms(content: string, prefs: EditorPreferences): string {
  let out = content;
  if (prefs.trimTrailingWhitespace) {
    out = out.replace(/[ \t]+$/gm, "");
  }
  if (prefs.ensureFinalNewline && out.length > 0 && !out.endsWith("\n")) {
    out += "\n";
  }
  return out;
}

function recomputeDirty(t: DocumentTab, patch: Partial<DocumentTab>): boolean {
  const next = { ...t, ...patch };
  return (
    next.content !== next.savedContent ||
    next.encoding !== next.savedEncoding ||
    next.lineEnding !== next.savedLineEnding
  );
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim().length > 0) return err;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return fallback;
}

type PersistRecoveryResult =
  | { status: "ok" }
  | { status: "skipped-large"; skippedTabs: string[] }
  | { status: "quota-failed"; unprotectedTabs: string[] };

function persistRecovery(tabs: DocumentTab[]): PersistRecoveryResult {
  const dirty = tabs.filter((t) => t.isDirty && t.content.length > 0);
  if (dirty.length === 0) {
    try {
      localStorage.removeItem(RECOVERY_KEY);
    } catch {
      // ignore
    }
    return { status: "ok" };
  }

  try {
    const entries: RecoveryEntry[] = [];
    const skippedLargeTabs: string[] = [];
    let usedChars = 0;

    for (const t of dirty) {
      if (usedChars + t.content.length <= RECOVERY_MAX_CHARS) {
        usedChars += t.content.length;
        entries.push({
          tabId: t.id,
          title: t.title,
          path: t.path,
          content: t.content,
          encoding: t.encoding,
          lineEnding: t.lineEnding,
          savedAt: Date.now(),
          sourceModifiedMs: t.modifiedMs,
          sourceSizeBytes: t.savedSizeBytes,
          sourceContentHash: t.savedContentHash,
        });
      } else {
        skippedLargeTabs.push(t.title);
      }
    }

    if (entries.length === 0) {
      localStorage.removeItem(RECOVERY_KEY);
      return { status: "skipped-large", skippedTabs: skippedLargeTabs };
    }

    const payload: RecoveryPayloadV2 = {
      version: 2,
      updatedAt: Date.now(),
      skippedLargeTabs,
      entries,
    };
    localStorage.setItem(RECOVERY_KEY, JSON.stringify(payload));
    if (skippedLargeTabs.length > 0) {
      return { status: "skipped-large", skippedTabs: skippedLargeTabs };
    }
    return { status: "ok" };
  } catch {
    // Do NOT silently clear prior recovery without warning; inform user which dirty tabs are unprotected
    return { status: "quota-failed", unprotectedTabs: dirty.map((t) => t.title) };
  }
}

function parseRecoveryPayload(raw: string): { entries: RecoveryEntry[]; skippedLargeTabs: string[] } | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const isValidEntry = (e: unknown): e is RecoveryEntry =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as RecoveryEntry).title === "string" &&
      typeof (e as RecoveryEntry).content === "string" &&
      typeof (e as RecoveryEntry).encoding === "string" &&
      typeof (e as RecoveryEntry).lineEnding === "string";

    if (Array.isArray(parsed)) {
      const entries = parsed.filter(isValidEntry);
      return entries.length > 0 ? { entries, skippedLargeTabs: [] } : null;
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as RecoveryPayloadV2).version === 2 &&
      Array.isArray((parsed as RecoveryPayloadV2).entries)
    ) {
      const p = parsed as RecoveryPayloadV2;
      const entries = p.entries.filter(isValidEntry);
      const skipped = Array.isArray(p.skippedLargeTabs)
        ? p.skippedLargeTabs.filter((x): x is string => typeof x === "string")
        : [];
      return entries.length > 0 ? { entries, skippedLargeTabs: skipped } : null;
    }
    return null;
  } catch {
    return null;
  }
}

type PendingCloseAction =
  | { type: "tab"; tabId: string }
  | { type: "window" }
  | null;

export function App() {
  const {
    preferences,
    isDark,
    updatePreferences,
    resetPreferences,
    zoomIn,
    zoomOut,
    resetZoom,
  } = usePreferences();

  const [tabs, setTabs] = useState<DocumentTab[]>(() => [
    createEmptyTab("", preferences.defaultEncoding, preferences.defaultLineEnding),
  ]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [cursor, setCursor] = useState<CursorInfo>({
    line: 1,
    column: 1,
    selectionLength: 0,
    selectionWords: 0,
    selectedLines: 0,
  });
  const [docTick, setDocTick] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [pendingClose, setPendingClose] = useState<PendingCloseAction>(null);
  const [updateState, setUpdateState] = useState<AppUpdateState>({
    phase: "idle",
    info: null,
    progress: null,
    downloaded: null,
    error: null,
    bannerDismissed: false,
  });
  const updateBusyRef = useRef(false);
  const [recoveryReady, setRecoveryReady] = useState<boolean>(() => {
    try {
      return !localStorage.getItem(RECOVERY_KEY);
    } catch {
      return true;
    }
  });
  const lastRecoveryWarnKeyRef = useRef<string>("");
  const editorViewportRef = useRef<HTMLDivElement | null>(null);
  const [recentFiles, setRecentFiles] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  });

  const editorRef = useRef<EditorCoreHandle | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const openingPathsRef = useRef<Set<string>>(new Set());
  const tabSaveQueuesRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const pathSaveQueuesRef = useRef<Map<string, Promise<unknown>>>(new Map());
  const reinterpretingTabsRef = useRef<Set<string>>(new Set());
  const tabRevisionsRef = useRef<Map<string, number>>(new Map());
  const closingRef = useRef(false);

  const getTabRevision = useCallback(
    (tabId: string) => tabRevisionsRef.current.get(tabId) ?? 0,
    []
  );
  const bumpTabRevision = useCallback((tabId: string) => {
    const next = (tabRevisionsRef.current.get(tabId) ?? 0) + 1;
    tabRevisionsRef.current.set(tabId, next);
    return next;
  }, []);
  const closedStackRef = useRef<DocumentTab[]>([]);

  const getEditorView = useCallback(() => editorRef.current?.getView() ?? null, []);

  const updateBannerVisible =
    !updateState.bannerDismissed &&
    (updateState.phase === "ready" || updateState.phase === "available");

  const overlayDepKey = `${findOpen ? 1 : 0}-${showReplace ? 1 : 0}-${gotoOpen ? 1 : 0}-${updateBannerVisible ? 1 : 0}`;

  const {
    feedback: actionFeedback,
    showFeedback,
    reevaluatePlacement,
    reportMeasuredWidth,
  } = useActionFeedback({
    hostRef: editorViewportRef,
    getEditorView,
    zenMode: preferences.zenMode,
    overlayDepKey,
  });

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const tabSummaries = useMemo<TabSummary[]>(
    () =>
      tabs.map((t) => ({
        id: t.id,
        title: t.title,
        path: t.path,
        isDirty: t.isDirty,
      })),
    [tabs]
  );

  // Active Markdown heading for the top path breadcrumb bar
  const outlineItems = useMemo(() => {
    if (activeTab.isLargeFile || activeTab.syntax !== "markdown") return [];
    return parseDocumentOutline(activeTab.content);
  }, [activeTab.content, activeTab.isLargeFile, activeTab.syntax]);

  const activeHeading = useMemo(() => {
    if (outlineItems.length === 0) return null;
    let current: string | null = null;
    for (const item of outlineItems) {
      if (item.line <= cursor.line) current = item.text;
      else break;
    }
    return current;
  }, [outlineItems, cursor.line]);

  const [stats, setStats] = useState<DocumentStats>(() =>
    computeDocumentStats(activeTab.content, activeTab.isLargeFile)
  );
  const sizeLabelMode: SizeLabelMode =
    !activeTab.isDirty && activeTab.path !== null
      ? "exact"
      : activeTab.isLargeFile && activeTab.path !== null
        ? "last-saved"
        : "estimated";

  const [liveSizeBytes, setLiveSizeBytes] = useState<number>(() => {
    if (!activeTab.isDirty && activeTab.path !== null) return activeTab.sizeBytes;
    if (activeTab.isLargeFile) return activeTab.sizeBytes;
    const effectiveText = applySaveTransforms(activeTab.content, preferences);
    return estimateEncodedBytes(
      effectiveText,
      activeTab.encoding,
      activeTab.lineEnding
    );
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setStats(computeDocumentStats(activeTab.content, activeTab.isLargeFile));
      if (!activeTab.isDirty && activeTab.path !== null) {
        setLiveSizeBytes(activeTab.sizeBytes);
      } else if (activeTab.isLargeFile) {
        setLiveSizeBytes(activeTab.sizeBytes);
      } else {
        const effectiveText = applySaveTransforms(activeTab.content, preferences);
        setLiveSizeBytes(
          estimateEncodedBytes(
            effectiveText,
            activeTab.encoding,
            activeTab.lineEnding
          )
        );
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    activeTab.id,
    activeTab.content,
    activeTab.encoding,
    activeTab.lineEnding,
    activeTab.isDirty,
    activeTab.path,
    activeTab.isLargeFile,
    activeTab.sizeBytes,
    preferences.trimTrailingWhitespace,
    preferences.ensureFinalNewline,
  ]);

  const pushRecent = useCallback((filePath: string) => {
    setRecentFiles((prev) => {
      const next = [
        filePath,
        ...prev.filter((p) => p.toLowerCase() !== filePath.toLowerCase()),
      ].slice(0, 20);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const jumpToLine = useCallback((lineNumber: number) => {
    const view = editorRef.current?.getView();
    if (!view) return;
    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      scrollIntoView: true,
    });
    view.focus();
  }, []);

  useEffect(() => {
    const prefix = activeTab.isDirty ? "● " : "";
    setNativeWindowTitle(`${prefix}${activeTab.title} — 梨简 PearEdit`);
  }, [activeTab.title, activeTab.isDirty]);

  const hasAnyDirty = tabs.some((t) => t.isDirty);
  useEffect(() => {
    syncDirtyState(hasAnyDirty);
  }, [hasAnyDirty]);

  useEffect(() => {
    // Pause auto-persistence until startup recovery confirmation finishes (P1-2)
    if (!recoveryReady) return;
    const timer = window.setTimeout(() => {
      const res = persistRecovery(tabs);
      if (res.status === "quota-failed") {
        const key = `quota:${res.unprotectedTabs.join("|")}`;
        if (lastRecoveryWarnKeyRef.current !== key) {
          lastRecoveryWarnKeyRef.current = key;
          showFeedback(
            FEEDBACK_PRESETS.warning("恢复缓存空间不足，请及时手动保存")
          );
        }
      } else if (res.status === "skipped-large") {
        const key = `large:${res.skippedTabs.join("|")}`;
        if (lastRecoveryWarnKeyRef.current !== key) {
          lastRecoveryWarnKeyRef.current = key;
          showFeedback(
            FEEDBACK_PRESETS.warning("大文档超出恢复缓存上限，请及时保存")
          );
        }
      } else {
        lastRecoveryWarnKeyRef.current = "";
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [tabs, recoveryReady, showFeedback]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECOVERY_KEY);
      if (!raw) {
        setRecoveryReady(true);
        return;
      }
      const parsed = parseRecoveryPayload(raw);
      if (!parsed || parsed.entries.length === 0) {
        localStorage.removeItem(RECOVERY_KEY);
        setRecoveryReady(true);
        return;
      }
      const { entries, skippedLargeTabs } = parsed;
      const skippedNote =
        skippedLargeTabs.length > 0
          ? `\n（另有 ${skippedLargeTabs.length} 个超大容量文档未纳入自动恢复缓存）`
          : "";
      confirmDialog(
        `检测到 ${entries.length} 个上次未保存的文档，是否恢复？${skippedNote}`,
        { title: "恢复未保存文档", okLabel: "恢复", cancelLabel: "丢弃" }
      )
        .then((ok) => {
          if (!ok) {
            localStorage.removeItem(RECOVERY_KEY);
            setRecoveryReady(true);
            return;
          }
          const restored: DocumentTab[] = entries.map((e) => ({
            ...createEmptyTab(e.content),
            title: e.title,
            path: e.path,
            savedContent: "",
            encoding: normalizeEncoding(e.encoding),
            savedEncoding: normalizeEncoding(e.encoding),
            lineEnding: normalizeLineEnding(e.lineEnding),
            savedLineEnding: normalizeLineEnding(e.lineEnding),
            modifiedMs: e.sourceModifiedMs ?? null,
            savedSizeBytes: e.sourceSizeBytes ?? 0,
            savedContentHash: e.sourceContentHash ?? null,
            revision: 1,
            syntax: detectSyntaxFromFilename(e.title),
            isDirty: true,
          }));
          setTabs((prev) => {
            const blankOnly =
              prev.length === 1 &&
              !prev[0].path &&
              !prev[0].isDirty &&
              prev[0].content === "";
            return blankOnly ? restored : [...prev, ...restored];
          });
          setActiveTabId(restored[0].id);
          // Re-enable recovery persistence AFTER restored tabs are queued in state
          setRecoveryReady(true);
        })
        .catch(() => {
          setRecoveryReady(true);
        });
    } catch {
      try {
        localStorage.removeItem(RECOVERY_KEY);
      } catch {
        // ignore
      }
      setRecoveryReady(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openFilesByPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;

      let lastOpenedId: string | null = null;

      for (const filePath of paths) {
        const key = normalizePathKey(filePath);
        const existing = tabsRef.current.find(
          (t) => t.path && normalizePathKey(t.path) === key
        );
        if (existing) {
          lastOpenedId = existing.id;
          continue;
        }
        if (openingPathsRef.current.has(key)) continue;
        openingPathsRef.current.add(key);

        try {
          const payload = await readTextFile(filePath);
          const canonicalKey = normalizePathKey(payload.path);
          const alreadyOpen = tabsRef.current.find(
            (t) => t.path && normalizePathKey(t.path) === canonicalKey
          );
          if (alreadyOpen) {
            lastOpenedId = alreadyOpen.id;
            continue;
          }

          const enc = normalizeEncoding(payload.encoding);
          const eol = normalizeLineEnding(payload.lineEnding);
          const newTab: DocumentTab = {
            id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            title: payload.fileName,
            path: payload.path,
            content: payload.content,
            savedContent: payload.content,
            encoding: enc,
            lineEnding: eol,
            savedEncoding: enc,
            savedLineEnding: eol,
            syntax: detectSyntaxFromFilename(payload.fileName),
            isDirty: false,
            isLargeFile: payload.isLargeFile,
            isReadonly: payload.isReadonly,
            sizeBytes: payload.sizeBytes,
            modifiedMs: payload.modifiedMs,
            savedSizeBytes: payload.sizeBytes,
            savedContentHash: payload.contentHash,
            revision: 0,
            hadDecodeErrors: payload.hadDecodeErrors,
            hasMixedLineEndings: payload.hasMixedLineEndings,
            externalVersion: 0,
          };

          setTabs((prev) => {
            if (
              prev.length === 1 &&
              !prev[0].path &&
              !prev[0].isDirty &&
              prev[0].content === ""
            ) {
              editorRef.current?.evictTabState(prev[0].id);
              return [newTab];
            }
            return [...prev, newTab];
          });

          pushRecent(payload.path);
          lastOpenedId = newTab.id;

          if (payload.hadDecodeErrors) {
            showFeedback(
              FEEDBACK_PRESETS.warning("检测到异常字节，可切换编码重新解释")
            );
          } else if (payload.isLargeFile) {
            showFeedback(FEEDBACK_PRESETS.notice("已启用大文件极速模式"));
          }
        } catch (err) {
          const rawMsg = extractErrorMessage(err, "打开文件失败");
          showFeedback(
            FEEDBACK_PRESETS.error(
              rawMsg.replace(/^(FILE_TOO_LARGE|BINARY_FILE):/, "")
            )
          );
        } finally {
          openingPathsRef.current.delete(key);
        }
      }

      if (lastOpenedId) {
        setActiveTabId(lastOpenedId);
        requestAnimationFrame(() => editorRef.current?.focus());
      }
    },
    [pushRecent, showFeedback]
  );

  useEffect(() => {
    let disposed = false;
    let unlistenOpen: (() => void) | null = null;
    let unlistenDrag: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;
    let unlistenCloseEvent: (() => void) | null = null;

    const isTabDirtyLive = (t: DocumentTab): boolean => {
      if (t.id === activeTabIdRef.current) {
        const live = editorRef.current?.getActiveContent();
        if (live !== null && live !== undefined) {
          return (
            live !== t.savedContent ||
            t.encoding !== t.savedEncoding ||
            t.lineEnding !== t.savedLineEnding
          );
        }
      }
      return t.isDirty;
    };

    const triggerWindowCloseCheck = () => {
      if (closingRef.current) return true;
      editorRef.current?.flushPendingContent();
      const hasDirty = tabsRef.current.some(isTabDirtyLive);
      if (hasDirty) {
        setPendingClose({ type: "window" });
        return false;
      }
      localStorage.removeItem(RECOVERY_KEY);
      return true;
    };

    subscribeOpenFilesEvent((paths) => {
      if (!disposed) openFilesByPaths(paths);
    }).then((fn) => {
      if (disposed) fn();
      else {
        unlistenOpen = fn;
        getStartupFiles().then((files) => {
          if (!disposed && files.length > 0) openFilesByPaths(files);
        });
      }
    });

    subscribeDragDrop({
      onHover: (hovering) => {
        if (!disposed) setIsDraggingOver(hovering);
      },
      onDrop: (paths) => {
        if (!disposed) openFilesByPaths(paths);
      },
    }).then((fn) => {
      if (disposed) fn();
      else unlistenDrag = fn;
    });

    subscribeWindowCloseRequested(() => triggerWindowCloseCheck()).then((fn) => {
      if (disposed) fn();
      else unlistenClose = fn;
    });

    subscribeCloseRequestedEvent(() => {
      if (disposed) return;
      if (triggerWindowCloseCheck()) {
        syncDirtyState(false).then(() => destroyAppWindow());
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenCloseEvent = fn;
    });

    return () => {
      disposed = true;
      unlistenOpen?.();
      unlistenDrag?.();
      unlistenClose?.();
      unlistenCloseEvent?.();
    };
  }, [openFilesByPaths]);

  const handleNewTab = useCallback(() => {
    const tab = createEmptyTab(
      "",
      preferencesRef.current.defaultEncoding,
      preferencesRef.current.defaultLineEnding
    );
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.id);
    requestAnimationFrame(() => editorRef.current?.focus());
  }, []);

  const handleOpenFileDialog = useCallback(async () => {
    if (!isTauriRuntime()) {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.onchange = async () => {
        if (!input.files) return;
        for (const file of Array.from(input.files)) {
          const text = await file.text();
          const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
          const eol: LineEnding = text.includes("\r\n") ? "CRLF" : "LF";
          const newTab: DocumentTab = {
            id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            title: file.name,
            path: null,
            content: normalized,
            savedContent: normalized,
            encoding: "utf-8",
            lineEnding: eol,
            savedEncoding: "utf-8",
            savedLineEnding: eol,
            syntax: detectSyntaxFromFilename(file.name),
            isDirty: false,
            isLargeFile: file.size >= 10 * 1024 * 1024,
            isReadonly: false,
            sizeBytes: file.size,
            modifiedMs: null,
            savedSizeBytes: file.size,
            savedContentHash: null,
            revision: 0,
            hadDecodeErrors: false,
            hasMixedLineEndings: false,
            externalVersion: 0,
          };
          setTabs((prev) => [...prev, newTab]);
          setActiveTabId(newTab.id);
        }
      };
      input.click();
      return;
    }

    const paths = await pickOpenFilePaths();
    if (paths && paths.length > 0) {
      await openFilesByPaths(paths);
    }
  }, [openFilesByPaths]);

  const saveTabById = useCallback(
    (tabId: string, forceSaveAs = false): Promise<boolean> => {
      // Serialize per-tab saves so rapid Ctrl+S / close-save never execute out of order
      return enqueueSerialized(tabSaveQueuesRef.current, tabId, async () => {
        editorRef.current?.flushPendingContent();
        const initialTarget = tabsRef.current.find((t) => t.id === tabId);
        if (!initialTarget) return false;

        let targetPath = forceSaveAs ? null : initialTarget.path;
        if (!targetPath) {
          const chosen = await pickSaveFilePath(initialTarget.title);
          if (!chosen) return false;
          targetPath = chosen;
        }

        // Re-check tab existence after save dialog returns (C-02)
        if (!tabsRef.current.some((t) => t.id === tabId)) return false;

        const pathKey = normalizePathKey(targetPath);

        // Serialize per-normalized-path writes so two tabs saving to the same file never race
        return enqueueSerialized(pathSaveQueuesRef.current, pathKey, async () => {
          editorRef.current?.flushPendingContent();
          const target = tabsRef.current.find((t) => t.id === tabId);
          if (!target) return false;

          const isSaveAs =
            !target.path || normalizePathKey(targetPath!) !== normalizePathKey(target.path);

          if (target.hadDecodeErrors && !isSaveAs) {
            const ok = await confirmDialog(
              `“${target.title}”打开时检测到异常字节，直接保存会把这些字节永久替换为替换符。\n\n仍要保存到原文件吗？（建议取消后使用 Ctrl+Shift+S 另存为）`,
              { title: "解码异常保护", okLabel: "仍要保存", cancelLabel: "取消" }
            );
            if (!ok) return false;
            if (!tabsRef.current.some((t) => t.id === tabId)) return false;
          }

          const latestTarget = tabsRef.current.find((t) => t.id === tabId);
          if (!latestTarget) return false;

          const snapshotLive =
            tabId === activeTabIdRef.current
              ? editorRef.current?.getActiveContent() ?? latestTarget.content
              : latestTarget.content;
          const snapshot = applySaveTransforms(snapshotLive, preferencesRef.current);
          let effectiveEncoding: EncodingId = latestTarget.encoding;
          const snapshotLineEnding = latestTarget.lineEnding;
          const snapshotRevision = getTabRevision(tabId);
          const expectedExists = !isSaveAs;
          const expectedModifiedMs = isSaveAs ? null : latestTarget.modifiedMs;
          const expectedSizeBytes = isSaveAs ? null : latestTarget.savedSizeBytes;
          const expectedContentHash = isSaveAs ? null : latestTarget.savedContentHash;

          const attemptSave = (enc: EncodingId, opts: SaveTextFileOptions) =>
            saveTextFile(
              targetPath!,
              snapshot,
              enc,
              snapshotLineEnding,
              opts
            );

          const saveWithUnmappablePrompt = async (
            baseOpts: SaveTextFileOptions
          ): Promise<SaveFileResult | null> => {
            try {
              return await attemptSave(effectiveEncoding, baseOpts);
            } catch (err) {
              const msg = extractErrorMessage(err, "保存失败");
              if (msg.startsWith("UNMAPPABLE_CHARS:")) {
                const chars = msg.slice("UNMAPPABLE_CHARS:".length);
                // P1-3: Prioritize recommending lossless UTF-8 first
                const useUtf8 = await confirmDialog(
                  `当前编码 ${getEncodingLabel(effectiveEncoding)} 无法表示以下字符：${chars}\n\n推荐切换为 UTF-8 无损保存（保留全部字符）。是否改用 UTF-8 保存？`,
                  { title: "字符无法映射", okLabel: "改用 UTF-8 保存", cancelLabel: "保留原编码" }
                );
                if (useUtf8) {
                  effectiveEncoding = "utf-8";
                  return await attemptSave("utf-8", baseOpts);
                }
                const allowLossy = await confirmDialog(
                  `仍以 ${getEncodingLabel(effectiveEncoding)} 写入磁盘吗？无法映射的字符将被替换为替代符，且磁盘内容将与当前编辑器内容不一致。`,
                  { title: "确认有损保存", okLabel: "确认有损写入", cancelLabel: "取消保存" }
                );
                if (!allowLossy) return null;
                return await attemptSave(effectiveEncoding, {
                  ...baseOpts,
                  allowUnmappable: true,
                });
              }
              throw err;
            }
          };

          try {
            let result: SaveFileResult | null;
            try {
              result = await saveWithUnmappablePrompt({
                expectedExists,
                expectedModifiedMs,
                expectedSizeBytes,
                expectedContentHash,
              });
            } catch (err) {
              const msg = extractErrorMessage(err, "保存失败");
              if (msg.startsWith("EXTERNAL_DELETED:")) {
                const ok = await confirmDialog(
                  `“${latestTarget.title}”在磁盘上已被外部程序删除或移动。\n\n是否使用当前内容在该路径重新创建文件？（取消后可使用 Ctrl+Shift+S 另存为）`,
                  { title: "原文件已被删除", okLabel: "重新写入", cancelLabel: "取消" }
                );
                if (!ok) return false;
                result = await saveWithUnmappablePrompt({
                  expectedExists: false,
                  forceOverwrite: true,
                });
              } else if (msg.startsWith("EXTERNAL_MODIFIED:")) {
                const ok = await confirmDialog(
                  `“${latestTarget.title}”在打开后已被其他程序修改。\n\n继续保存将覆盖外部更改，是否强制覆盖？（取消后可另存为以保留两个版本）`,
                  { title: "外部修改冲突", okLabel: "强制覆盖", cancelLabel: "取消" }
                );
                if (!ok) return false;
                result = await saveWithUnmappablePrompt({
                  expectedExists: false,
                  forceOverwrite: true,
                });
              } else if (msg.startsWith("READONLY:")) {
                showFeedback(FEEDBACK_PRESETS.readonlyWarning());
                return false;
              } else if (msg.startsWith("METADATA_ERROR:")) {
                showFeedback(FEEDBACK_PRESETS.error("保存失败"));
                return false;
              } else {
                throw err;
              }
            }

            if (!result) return false;

            const currentLiveAfterSave =
              tabId === activeTabIdRef.current
                ? editorRef.current?.getActiveContent() ?? null
                : null;

            // P1-3: When lossy save occurred, disk holds `actualSavedContent` (with replacements),
            // so `savedContent` tracks actual disk content and `isDirty` honestly reflects divergence.
            const persistedDiskContent =
              result.hadUnmappableChars && result.actualSavedContent !== null
                ? result.actualSavedContent
                : snapshot;

            setTabs((prev) =>
              prev.map((t) => {
                if (t.id !== tabId) return t;
                const latestContent = currentLiveAfterSave ?? t.content;
                const editedDuringSave =
                  getTabRevision(tabId) !== snapshotRevision ||
                  latestContent !== snapshotLive;
                const transformedUnedited =
                  !editedDuringSave && snapshot !== snapshotLive;
                const nextContent = transformedUnedited ? snapshot : latestContent;
                const nextEncoding =
                  effectiveEncoding !== latestTarget.encoding &&
                  t.encoding === latestTarget.encoding
                    ? effectiveEncoding
                    : t.encoding;
                const stillDirty =
                  editedDuringSave ||
                  nextContent !== persistedDiskContent ||
                  nextEncoding !== effectiveEncoding ||
                  t.lineEnding !== snapshotLineEnding;

                return {
                  ...t,
                  path: result!.path,
                  title: result!.fileName,
                  content: nextContent,
                  savedContent: persistedDiskContent,
                  encoding: nextEncoding,
                  savedEncoding: effectiveEncoding,
                  savedLineEnding: snapshotLineEnding,
                  isDirty: stillDirty,
                  isReadonly: false,
                  sizeBytes: result!.bytesWritten,
                  savedSizeBytes: result!.bytesWritten,
                  savedContentHash: result!.contentHash,
                  modifiedMs: result!.modifiedMs,
                  hadDecodeErrors: false,
                  hasMixedLineEndings: false,
                  externalVersion: transformedUnedited
                    ? t.externalVersion + 1
                    : t.externalVersion,
                  syntax:
                    t.syntax === "plain"
                      ? detectSyntaxFromFilename(result!.fileName)
                      : t.syntax,
                };
              })
            );

            pushRecent(result.path);
            if (result.hadUnmappableChars) {
              showFeedback(
                FEEDBACK_PRESETS.warning("已按目标编码写入，部分字符已替换")
              );
            } else {
              showFeedback(FEEDBACK_PRESETS.saved());
            }
            return true;
          } catch {
            showFeedback(FEEDBACK_PRESETS.error("保存失败"));
            return false;
          }
        });
      });
    },
    [getTabRevision, pushRecent, showFeedback]
  );

  const isTabDirtyLive = useCallback((t: DocumentTab): boolean => {
    if (t.id === activeTabIdRef.current) {
      const live = editorRef.current?.getActiveContent();
      if (live !== null && live !== undefined) {
        return (
          live !== t.savedContent ||
          t.encoding !== t.savedEncoding ||
          t.lineEnding !== t.savedLineEnding
        );
      }
    }
    return t.isDirty;
  }, []);

  const forceRemoveTab = useCallback((tabId: string) => {
    const currentTabs = tabsRef.current;
    const idx = currentTabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    const closing = currentTabs[idx];
    if (closing.path || closing.content) {
      closedStackRef.current.push(closing);
      if (closedStackRef.current.length > 20) closedStackRef.current.shift();
    }

    editorRef.current?.evictTabState(tabId);
    tabRevisionsRef.current.delete(tabId);
    const nextTabs = currentTabs.filter((t) => t.id !== tabId);
    if (nextTabs.length === 0) {
      const blank = createEmptyTab(
        "",
        preferencesRef.current.defaultEncoding,
        preferencesRef.current.defaultLineEnding
      );
      setTabs([blank]);
      setActiveTabId(blank.id);
      return;
    }

    setTabs(nextTabs);
    if (activeTabIdRef.current === tabId) {
      const nextIdx = Math.min(idx, nextTabs.length - 1);
      setActiveTabId(nextTabs[nextIdx].id);
    }
  }, []);

  const handleRequestCloseTab = useCallback(
    (tabId: string) => {
      editorRef.current?.flushPendingContent();
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      if (isTabDirtyLive(target)) {
        setPendingClose({ type: "tab", tabId });
      } else {
        forceRemoveTab(tabId);
      }
    },
    [forceRemoveTab, isTabDirtyLive]
  );

  const handleReorderTabs = useCallback((fromId: string, toId: string) => {
    setTabs((prev) => {
      const from = prev.findIndex((t) => t.id === fromId);
      const to = prev.findIndex((t) => t.id === toId);
      if (from === -1 || to === -1 || from === to) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  const closeTabsWhere = useCallback(
    (keep: (t: DocumentTab, idx: number) => boolean) => {
      editorRef.current?.flushPendingContent();
      const currentTabs = tabsRef.current;
      const toClose = currentTabs.filter((t, i) => !keep(t, i));
      const firstDirty = toClose.find(isTabDirtyLive);
      if (firstDirty) {
        setActiveTabId(firstDirty.id);
        setPendingClose({ type: "tab", tabId: firstDirty.id });
        return;
      }
      toClose.forEach((t) => {
        if (t.path || t.content) {
          closedStackRef.current.push(t);
          if (closedStackRef.current.length > 20) closedStackRef.current.shift();
        }
        editorRef.current?.evictTabState(t.id);
      });
      const kept = currentTabs.filter(keep);
      if (kept.length === 0) {
        const blank = createEmptyTab(
          "",
          preferencesRef.current.defaultEncoding,
          preferencesRef.current.defaultLineEnding
        );
        setTabs([blank]);
        setActiveTabId(blank.id);
        return;
      }
      setTabs(kept);
      if (!kept.some((t) => t.id === activeTabIdRef.current)) {
        setActiveTabId(kept[0].id);
      }
    },
    [isTabDirtyLive]
  );

  const handleCloseOtherTabs = useCallback(
    (keepId: string) => closeTabsWhere((t) => t.id === keepId),
    [closeTabsWhere]
  );

  const handleCloseTabsToRight = useCallback(
    (anchorId: string) => {
      const anchorIdx = tabsRef.current.findIndex((t) => t.id === anchorId);
      if (anchorIdx === -1) return;
      closeTabsWhere((_, idx) => idx <= anchorIdx);
    },
    [closeTabsWhere]
  );

  const handleDownloadUpdate = useCallback(
    async (explicitInfo?: UpdateCheckResult) => {
      const targetInfo = explicitInfo ?? updateState.info;
      if (
        !targetInfo ||
        !targetInfo.hasUpdate ||
        !targetInfo.canAutoDownload ||
        !targetInfo.assetName ||
        !targetInfo.assetUrl
      ) {
        return;
      }
      if (updateBusyRef.current) return;
      updateBusyRef.current = true;
      setUpdateState((prev) => ({
        ...prev,
        phase: "downloading",
        info: targetInfo,
        progress: { downloadedBytes: 0, totalBytes: targetInfo.assetSize, percent: 0 },
        error: null,
        bannerDismissed: false,
      }));
      try {
        // Backend strictly downloads from its own verified release record & enforces SHA-256
        const downloaded = await downloadUpdateAsset();
        setUpdateState((prev) => ({
          ...prev,
          phase: "ready",
          downloaded,
          progress: {
            downloadedBytes: downloaded.bytesWritten,
            totalBytes: downloaded.bytesWritten,
            percent: 100,
          },
          error: null,
          bannerDismissed: false,
        }));
      } catch (err) {
        setUpdateState((prev) => ({
          ...prev,
          phase: "error",
          error: extractErrorMessage(err, "下载更新失败"),
        }));
      } finally {
        updateBusyRef.current = false;
      }
    },
    [updateState.info]
  );

  const handleCheckForUpdates = useCallback(
    async (silent = false) => {
      if (!isTauriRuntime() || updateBusyRef.current) return;
      updateBusyRef.current = true;
      if (!silent) {
        setUpdateState((prev) => ({
          ...prev,
          phase: "checking",
          error: null,
        }));
      }
      let autoDownloadInfo: UpdateCheckResult | null = null;
      try {
        const res = await checkForUpdates();
        if (res.hasUpdate) {
          setUpdateState({
            phase: "available",
            info: res,
            progress: null,
            downloaded: null,
            error: null,
            bannerDismissed: false,
          });
          if (
            preferencesRef.current.autoDownloadUpdates &&
            res.canAutoDownload &&
            res.assetName &&
            res.assetUrl
          ) {
            autoDownloadInfo = res;
          }
        } else if (res.isRemoteOlder) {
          setUpdateState({
            phase: "remote-older",
            info: res,
            progress: null,
            downloaded: null,
            error: null,
            bannerDismissed: true,
          });
        } else {
          setUpdateState({
            phase: "up-to-date",
            info: res,
            progress: null,
            downloaded: null,
            error: null,
            bannerDismissed: true,
          });
        }
      } catch (err) {
        if (!silent) {
          setUpdateState((prev) => ({
            ...prev,
            phase: "error",
            error: extractErrorMessage(err, "检查更新失败"),
          }));
        }
      } finally {
        updateBusyRef.current = false;
      }

      if (autoDownloadInfo) {
        await handleDownloadUpdate(autoDownloadInfo);
      }
    },
    [handleDownloadUpdate]
  );

  /**
   * P0-3: Save every dirty tab sequentially and re-verify ALL tabs live afterwards
   * (content, encoding, lineEnding, revision). Returns true ONLY when every tab is verified clean.
   */
  const saveAllDirtyTabs = useCallback(async (): Promise<boolean> => {
    editorRef.current?.flushPendingContent();
    const snapshotDirty = tabsRef.current.filter(isTabDirtyLive);
    for (const dt of snapshotDirty) {
      const ok = await saveTabById(dt.id);
      if (!ok) {
        setActiveTabId(dt.id);
        return false;
      }
    }
    // Re-verify live after all async saves complete (catches concurrent edits or lossy divergence)
    editorRef.current?.flushPendingContent();
    const stillDirty = tabsRef.current.find(isTabDirtyLive);
    if (stillDirty) {
      setActiveTabId(stillDirty.id);
      return false;
    }
    return true;
  }, [isTabDirtyLive, saveTabById]);

  const handleApplyUpdate = useCallback(async () => {
    const dl = updateState.downloaded;
    if (!dl || closingRef.current) return;

    editorRef.current?.flushPendingContent();
    const dirtyTabs = tabsRef.current.filter(isTabDirtyLive);
    if (dirtyTabs.length > 0 && dl.installKind === "installed") {
      const saveAndInstall = await confirmDialog(
        `当前有 ${dirtyTabs.length} 个未保存的文档。启动安装程序前需先保存全部文档，否则将取消安装以保护您的数据。`,
        {
          title: "保存文档并安装更新",
          okLabel: "保存全部并安装",
          cancelLabel: "取消",
        }
      );
      if (!saveAndInstall) return;

      const allClean = await saveAllDirtyTabs();
      if (!allClean) {
        showFeedback(FEEDBACK_PRESETS.warning("仍有未保存文档，已取消安装"));
        return;
      }
    }

    try {
      await applyDownloadedUpdate();
      if (dl.installKind === "portable") {
        showFeedback(FEEDBACK_PRESETS.notice("已定位新版便携程序"));
      } else {
        closingRef.current = true;
        localStorage.removeItem(RECOVERY_KEY);
        await syncDirtyState(false);
        await destroyAppWindow();
      }
    } catch (err) {
      showFeedback(
        FEEDBACK_PRESETS.error(extractErrorMessage(err, "启动更新安装程序失败"))
      );
    }
  }, [isTabDirtyLive, saveAllDirtyTabs, showFeedback, updateState.downloaded]);

  // Subscribe to download progress & run quiet startup update check
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenProgress: (() => void) | null = null;

    subscribeUpdateDownloadProgress((progress) => {
      if (!disposed) {
        setUpdateState((prev) =>
          prev.phase === "downloading" ? { ...prev, progress } : prev
        );
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenProgress = fn;
    });

    const timer = window.setTimeout(() => {
      if (!disposed && preferencesRef.current.autoCheckUpdates) {
        void handleCheckForUpdates(true);
      }
    }, 2500);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlistenProgress?.();
    };
    // Run startup check once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRequestWindowClose = useCallback(async () => {
    if (closingRef.current) return;
    editorRef.current?.flushPendingContent();
    const hasDirty = tabsRef.current.some(isTabDirtyLive);
    if (hasDirty) {
      setPendingClose({ type: "window" });
    } else {
      closingRef.current = true;
      localStorage.removeItem(RECOVERY_KEY);
      await syncDirtyState(false);
      await destroyAppWindow();
    }
  }, [isTabDirtyLive]);

  const handleDirtyMark = useCallback(
    (tabId: string) => {
      bumpTabRevision(tabId);
      setTabs((prev) => {
        const existing = prev.find((t) => t.id === tabId);
        if (!existing || existing.isDirty) return prev;
        return prev.map((t) => (t.id === tabId ? { ...t, isDirty: true } : t));
      });
    },
    [bumpTabRevision]
  );

  const handleContentChange = useCallback(
    (tabId: string, content: string) => {
      setDocTick((v) => v + 1);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          if (t.content !== content) bumpTabRevision(tabId);
          return {
            ...t,
            content,
            isDirty: recomputeDirty(t, { content }),
          };
        })
      );
    },
    [bumpTabRevision]
  );

  const handleChangeLineEnding = useCallback(
    (lineEnding: LineEnding) => {
      const current = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
      if (!current || current.lineEnding === lineEnding) return;
      bumpTabRevision(current.id);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === current.id
            ? {
                ...t,
                lineEnding,
                isDirty: recomputeDirty(t, { lineEnding }),
              }
            : t
        )
      );
      showFeedback(FEEDBACK_PRESETS.lineEnding(lineEnding));
    },
    [bumpTabRevision, showFeedback]
  );

  const handleConvertEncoding = useCallback(
    (encoding: EncodingId) => {
      const current = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
      if (!current || current.encoding === encoding) return;
      bumpTabRevision(current.id);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === current.id
            ? {
                ...t,
                encoding,
                isDirty: recomputeDirty(t, { encoding }),
              }
            : t
        )
      );
      showFeedback(FEEDBACK_PRESETS.encoding(getEncodingLabel(encoding)));
    },
    [bumpTabRevision, showFeedback]
  );

  const handleReinterpretEncoding = useCallback(
    async (encoding: EncodingId) => {
      editorRef.current?.flushPendingContent();
      const current = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
      if (!current || !current.path) return;
      if (reinterpretingTabsRef.current.has(current.id)) return;

      const targetId = current.id;
      const targetPath = current.path;
      const startRevision = getTabRevision(targetId);
      const startExternalVersion = current.externalVersion;
      const startLiveContent =
        editorRef.current?.getActiveContent() ?? current.content;
      const isActuallyDirty =
        current.isDirty || startLiveContent !== current.savedContent;

      reinterpretingTabsRef.current.add(targetId);
      try {
        const payload = await reopenTextFileWithEncoding(targetPath, encoding);

        // Re-verify tab state after async disk read (P2-04)
        const afterReadTab = tabsRef.current.find((t) => t.id === targetId);
        if (!afterReadTab) return;
        const afterReadRevision = getTabRevision(targetId);
        const afterReadLive =
          targetId === activeTabIdRef.current
            ? editorRef.current?.getActiveContent() ?? afterReadTab.content
            : afterReadTab.content;

        if (
          afterReadTab.path !== targetPath ||
          afterReadTab.externalVersion !== startExternalVersion
        ) {
          showFeedback(FEEDBACK_PRESETS.warning("文档状态已变化，已取消重新解释"));
          return;
        }

        const editedDuringRead =
          afterReadRevision !== startRevision ||
          afterReadLive !== startLiveContent;

        const eol = normalizeLineEnding(payload.lineEnding);
        const reinterpreted: DocumentTab = {
          ...afterReadTab,
          content: payload.content,
          savedContent: payload.content,
          encoding,
          savedEncoding: encoding,
          lineEnding: eol,
          savedLineEnding: eol,
          isDirty: false,
          isReadonly: payload.isReadonly,
          sizeBytes: payload.sizeBytes,
          savedSizeBytes: payload.sizeBytes,
          savedContentHash: payload.contentHash,
          modifiedMs: payload.modifiedMs,
          hadDecodeErrors: payload.hadDecodeErrors,
          hasMixedLineEndings: payload.hasMixedLineEndings,
          externalVersion: afterReadTab.externalVersion + 1,
        };

        if (isActuallyDirty || editedDuringRead) {
          const reason = editedDuringRead
            ? "重新解释编码期间您进行了新的编辑。"
            : `“${afterReadTab.title}”有未保存的更改。`;
          const discard = await confirmDialog(
            `${reason}以 ${getEncodingLabel(encoding)} 重新解释会丢弃当前修改。\n\n选择“丢弃并重新解释”替换当前标签，或选择“新标签打开”保留未保存草稿。`,
            {
              title: "保护未保存的更改",
              okLabel: "丢弃并重新解释",
              cancelLabel: "新标签打开",
            }
          );
          if (!discard) {
            const newTab: DocumentTab = {
              ...reinterpreted,
              id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              externalVersion: 0,
            };
            setTabs((prev) => [...prev, newTab]);
            setActiveTabId(newTab.id);
            showFeedback(FEEDBACK_PRESETS.encoding(getEncodingLabel(encoding)));
            return;
          }

          // Re-verify again after confirmation dialog in case user closed or edited the tab
          const afterConfirmTab = tabsRef.current.find((t) => t.id === targetId);
          if (!afterConfirmTab) return;
          const afterConfirmLive =
            targetId === activeTabIdRef.current
              ? editorRef.current?.getActiveContent() ?? afterConfirmTab.content
              : afterConfirmTab.content;
          if (
            afterConfirmTab.path !== targetPath ||
            afterConfirmTab.externalVersion !== startExternalVersion ||
            getTabRevision(targetId) !== afterReadRevision ||
            afterConfirmLive !== afterReadLive
          ) {
            showFeedback(FEEDBACK_PRESETS.warning("文档已变化，已取消覆盖"));
            return;
          }
        }

        bumpTabRevision(targetId);
        setTabs((prev) =>
          prev.map((t) => (t.id === targetId ? reinterpreted : t))
        );
        showFeedback(FEEDBACK_PRESETS.encoding(getEncodingLabel(encoding)));
      } catch {
        showFeedback(FEEDBACK_PRESETS.error("重新解释编码失败"));
      } finally {
        reinterpretingTabsRef.current.delete(targetId);
      }
    },
    [bumpTabRevision, getTabRevision, showFeedback]
  );

  const handleUpdatePreferencesWithFeedback = useCallback(
    (patch: Partial<EditorPreferences>) => {
      const prev = preferencesRef.current;
      updatePreferences(patch);
      if (typeof patch.zenMode === "boolean") {
        setWindowFullscreen(patch.zenMode);
      }
      if (typeof patch.wordWrap === "boolean" && patch.wordWrap !== prev.wordWrap) {
        showFeedback(FEEDBACK_PRESETS.wordWrap(patch.wordWrap));
      } else if (
        typeof patch.showLineNumbers === "boolean" &&
        patch.showLineNumbers !== prev.showLineNumbers
      ) {
        showFeedback(FEEDBACK_PRESETS.lineNumbers(patch.showLineNumbers));
      }
    },
    [showFeedback, updatePreferences]
  );

  const handleCopyPathResult = useCallback(
    (ok: boolean) => {
      if (ok) {
        showFeedback(FEEDBACK_PRESETS.copyPlain());
      } else {
        showFeedback(FEEDBACK_PRESETS.error("复制失败"));
      }
    },
    [showFeedback]
  );

  const handleChangeSyntax = useCallback((syntax: SyntaxId) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTabIdRef.current ? { ...t, syntax } : t
      )
    );
  }, []);

  const handlePrint = useCallback(async () => {
    editorRef.current?.flushPendingContent();
    const current = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (current?.isLargeFile) {
      const ok = await confirmDialog(
        "当前是大文件，直接打印可能耗时较长。确定要继续打印吗？",
        { title: "打印大文件确认", okLabel: "继续打印", cancelLabel: "取消" }
      );
      if (!ok) return;
    }
    window.print();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;

      // Block background editor shortcuts while modal dialogs are active
      if (pendingClose) return;
      if (preferencesOpen) {
        if (mod && e.key === ",") {
          e.preventDefault();
          setPreferencesOpen(false);
        }
        return;
      }

      if (e.key === "F11") {
        e.preventDefault();
        const nextZen = !preferences.zenMode;
        updatePreferences({ zenMode: nextZen });
        setWindowFullscreen(nextZen);
        return;
      }

      if (
        e.key === "Escape" &&
        preferences.zenMode &&
        !findOpen &&
        !gotoOpen &&
        !preferencesOpen
      ) {
        e.preventDefault();
        updatePreferences({ zenMode: false });
        setWindowFullscreen(false);
        return;
      }

      if (e.altKey && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        const nextWrap = !preferencesRef.current.wordWrap;
        updatePreferences({ wordWrap: nextWrap });
        showFeedback(FEEDBACK_PRESETS.wordWrap(nextWrap));
        return;
      }

      if (!mod) return;

      const key = e.key.toLowerCase();
      if (e.key === ",") {
        e.preventDefault();
        setPreferencesOpen((v) => !v);
      } else if (key === "n") {
        e.preventDefault();
        handleNewTab();
      } else if (key === "o" && e.shiftKey) {
        e.preventDefault();
        setOutlineOpen((v) => !v);
      } else if (key === "o") {
        e.preventDefault();
        handleOpenFileDialog();
      } else if (key === "s") {
        e.preventDefault();
        saveTabById(activeTabIdRef.current, e.shiftKey);
      } else if (key === "w") {
        e.preventDefault();
        handleRequestCloseTab(activeTabIdRef.current);
      } else if (key === "t" && e.shiftKey) {
        e.preventDefault();
        const last = closedStackRef.current.pop();
        if (!last) return;
        if (last.path && !last.isDirty) {
          openFilesByPaths([last.path]);
        } else {
          const restored: DocumentTab = {
            ...last,
            id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            externalVersion: 0,
          };
          setTabs((prev) => [...prev, restored]);
          setActiveTabId(restored.id);
        }
      } else if (key === "f") {
        e.preventDefault();
        setFindOpen(true);
        setShowReplace(false);
      } else if (key === "h") {
        e.preventDefault();
        setFindOpen(true);
        setShowReplace(true);
      } else if (key === "g" && !e.shiftKey) {
        e.preventDefault();
        setGotoOpen(true);
      } else if (key === "p") {
        e.preventDefault();
        handlePrint();
      } else if (key === "l") {
        e.preventDefault();
        const nextLineNumbers = !preferencesRef.current.showLineNumbers;
        updatePreferences({ showLineNumbers: nextLineNumbers });
        showFeedback(FEEDBACK_PRESETS.lineNumbers(nextLineNumbers));
      } else if (key === "i" && e.shiftKey) {
        e.preventDefault();
        updatePreferences({ showInvisibles: !preferences.showInvisibles });
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        const curSize = preferencesRef.current.fontSize;
        const nextSize = Math.min(28, curSize + 1);
        if (nextSize !== curSize) {
          zoomIn();
          showFeedback(FEEDBACK_PRESETS.fontSize(nextSize));
        }
      } else if (e.key === "-") {
        e.preventDefault();
        const curSize = preferencesRef.current.fontSize;
        const nextSize = Math.max(11, curSize - 1);
        if (nextSize !== curSize) {
          zoomOut();
          showFeedback(FEEDBACK_PRESETS.fontSize(nextSize));
        }
      } else if (e.key === "0") {
        e.preventDefault();
        if (preferencesRef.current.fontSize !== 14) {
          resetZoom();
          showFeedback(FEEDBACK_PRESETS.fontSize(14));
        }
      } else if (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") {
        e.preventDefault();
        const list = tabsRef.current;
        if (list.length <= 1) return;
        const idx = list.findIndex((t) => t.id === activeTabIdRef.current);
        const backward =
          (e.key === "Tab" && e.shiftKey) || e.key === "PageUp";
        const nextIdx = backward
          ? (idx - 1 + list.length) % list.length
          : (idx + 1) % list.length;
        setActiveTabId(list[nextIdx].id);
      } else if (/^[1-9]$/.test(e.key)) {
        e.preventDefault();
        const target = tabsRef.current[Number(e.key) - 1];
        if (target) setActiveTabId(target.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    preferences.zenMode,
    preferences.wordWrap,
    preferences.showLineNumbers,
    preferences.showInvisibles,
    findOpen,
    gotoOpen,
    preferencesOpen,
    pendingClose,
    updatePreferences,
    handleNewTab,
    handleOpenFileDialog,
    openFilesByPaths,
    saveTabById,
    handleRequestCloseTab,
    handlePrint,
    showFeedback,
    zoomIn,
    zoomOut,
    resetZoom,
  ]);

  const pendingTab =
    pendingClose?.type === "tab"
      ? tabs.find((t) => t.id === pendingClose.tabId) ?? null
      : null;

  const handleConfirmSave = async () => {
    if (!pendingClose || closingRef.current) return;
    if (pendingClose.type === "tab") {
      const targetId = pendingClose.tabId;
      const ok = await saveTabById(targetId);
      if (!ok) return;
      const latest = tabsRef.current.find((t) => t.id === targetId);
      if (latest && isTabDirtyLive(latest)) {
        // User edited again while save was in flight: keep tab open to protect new edits
        setPendingClose(null);
        return;
      }
      setPendingClose(null);
      forceRemoveTab(targetId);
    } else {
      closingRef.current = true;
      try {
        const allClean = await saveAllDirtyTabs();
        if (!allClean) {
          closingRef.current = false;
          return;
        }
        setPendingClose(null);
        localStorage.removeItem(RECOVERY_KEY);
        await syncDirtyState(false);
        await destroyAppWindow();
      } catch {
        closingRef.current = false;
      }
    }
  };

  const handleConfirmDiscard = async () => {
    if (!pendingClose || closingRef.current) return;
    if (pendingClose.type === "tab") {
      const id = pendingClose.tabId;
      setPendingClose(null);
      forceRemoveTab(id);
    } else {
      closingRef.current = true;
      setPendingClose(null);
      localStorage.removeItem(RECOVERY_KEY);
      await syncDirtyState(false);
      await destroyAppWindow();
    }
  };

  const handleHtmlDragOver = (e: React.DragEvent) => {
    if (isTauriRuntime() || e.dataTransfer.types.includes("text/pear-tab")) return;
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleHtmlDrop = async (e: React.DragEvent) => {
    if (isTauriRuntime() || e.dataTransfer.types.includes("text/pear-tab")) return;
    e.preventDefault();
    setIsDraggingOver(false);
    const files = Array.from(e.dataTransfer.files);
    for (const file of files) {
      const text = await file.text();
      const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const eol: LineEnding = text.includes("\r\n") ? "CRLF" : "LF";
      const newTab: DocumentTab = {
        id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: file.name,
        path: null,
        content: normalized,
        savedContent: normalized,
        encoding: "utf-8",
        lineEnding: eol,
        savedEncoding: "utf-8",
        savedLineEnding: eol,
        syntax: detectSyntaxFromFilename(file.name),
        isDirty: false,
        isLargeFile: file.size >= 10 * 1024 * 1024,
        isReadonly: false,
        sizeBytes: file.size,
        modifiedMs: null,
        savedSizeBytes: file.size,
        savedContentHash: null,
        revision: 0,
        hadDecodeErrors: false,
        hasMixedLineEndings: false,
        externalVersion: 0,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
    }
  };

  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-hidden"
      onDragOver={handleHtmlDragOver}
      onDragLeave={() => {
        if (!isTauriRuntime()) setIsDraggingOver(false);
      }}
      onDrop={handleHtmlDrop}
    >
      {/* Layer 1: Restrained 38px Integrated Title Bar */}
      {!preferences.zenMode && (
        <TitleBar
          tabs={tabSummaries}
          activeTabId={activeTab.id}
          preferences={preferences}
          findOpen={findOpen}
          outlineOpen={outlineOpen}
          recentFiles={recentFiles}
          onSelectTab={(id) => {
            setActiveTabId(id);
            requestAnimationFrame(() => editorRef.current?.focus());
          }}
          onNewTab={handleNewTab}
          onCloseTab={handleRequestCloseTab}
          onReorderTabs={handleReorderTabs}
          onCloseOtherTabs={handleCloseOtherTabs}
          onCloseTabsToRight={handleCloseTabsToRight}
          onOpenFile={handleOpenFileDialog}
          onOpenRecent={(path) => openFilesByPaths([path])}
          onToggleFind={() => setFindOpen((v) => !v)}
          onToggleOutline={() => setOutlineOpen((v) => !v)}
          onOpenPreferences={() => setPreferencesOpen(true)}
          onPrint={handlePrint}
          onCopyPathResult={handleCopyPathResult}
          onUpdatePreferences={handleUpdatePreferencesWithFeedback}
          onRequestWindowClose={handleRequestWindowClose}
        />
      )}

      {/* Layer 1.5: Interactive Path Breadcrumb Navigation Bar */}
      {!preferences.zenMode && preferences.showPathBar && (
        <PathBreadcrumbBar
          path={activeTab.path}
          title={activeTab.title}
          isDirty={activeTab.isDirty}
          isReadonly={activeTab.isReadonly}
          activeHeading={activeHeading}
          onSaveUntitled={() => saveTabById(activeTab.id, false)}
          onToggleOutline={() => setOutlineOpen((v) => !v)}
          onCopyPathResult={handleCopyPathResult}
        />
      )}

      {/* Zen Mode floating exit pill */}
      {preferences.zenMode && (
        <div className="group fixed inset-x-0 top-0 z-40 flex h-12 items-start justify-center pt-2">
          <button
            onClick={() => {
              updatePreferences({ zenMode: false });
              setWindowFullscreen(false);
            }}
            className="pear-popover flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium text-[#6e6e73] opacity-0 transition-opacity duration-200 hover:text-[#1d1d1f] group-hover:opacity-100 dark:text-[#aeaeb2] dark:hover:text-white"
          >
            <EyeOff className="h-3 w-3" />
            退出免打扰全屏 (Esc / F11)
          </button>
        </div>
      )}

      {/* Large File Fast-Mode Banner */}
      {activeTab.isLargeFile && !preferences.zenMode && (
        <div className="flex items-center justify-between border-b border-amber-500/20 bg-amber-500/[0.08] px-3 py-1 text-[11px] text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              大文件极速模式已启用：为保持流畅滚动，已自动关闭语法高亮、自动换行与实时词数统计。
            </span>
          </div>
          <button
            onClick={() =>
              setTabs((prev) =>
                prev.map((t) =>
                  t.id === activeTab.id ? { ...t, isLargeFile: false } : t
                )
              )
            }
            className="rounded px-2 py-0.5 text-[11px] font-medium underline-offset-2 hover:underline"
          >
            恢复完整功能
          </button>
        </div>
      )}

      {/* Layer 2: Main CodeMirror 6 Editor Viewport + Optional Outline Sidebar */}
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={editorViewportRef}
          className="relative min-w-0 flex-1 overflow-hidden"
        >
          <EditorCore
            ref={editorRef}
            tab={activeTab}
            preferences={preferences}
            isDark={isDark}
            onDirtyMark={handleDirtyMark}
            onContentChange={handleContentChange}
            onCursorChange={setCursor}
            onOpenFind={(withReplace) => {
              setFindOpen(true);
              setShowReplace(withReplace);
            }}
            onEditorAction={showFeedback}
            onViewportLayoutChange={reevaluatePlacement}
          />

          <FindReplaceBar
            isOpen={findOpen}
            showReplace={showReplace}
            onToggleReplace={() => setShowReplace((v) => !v)}
            onClose={() => setFindOpen(false)}
            getEditorView={getEditorView}
            activeTabId={activeTab.id}
            docTick={docTick}
          />

          {gotoOpen && (
            <GotoLineBar
              maxLine={stats.lines}
              onGoto={jumpToLine}
              onClose={() => {
                setGotoOpen(false);
                requestAnimationFrame(() => editorRef.current?.focus());
              }}
            />
          )}

          {/* Scheme B Frosted-Glass Micro-Capsule Action Feedback */}
          <ActionFeedback
            feedback={actionFeedback}
            onMeasureWidth={reportMeasuredWidth}
          />

          {/* Unobtrusive update ready / available pill */}
          {updateBannerVisible && (
              <div
                data-pear-overlay="update-banner"
                className="pear-popover absolute right-4 bottom-4 z-40 flex items-center gap-2.5 rounded-xl px-3.5 py-2 text-[12px]"
              >
                {updateState.phase === "ready" && updateState.downloaded ? (
                  <>
                    <ShieldCheck className="h-4 w-4 shrink-0 text-[#059669] dark:text-[#34D399]" />
                    <span className="text-[#1d1d1f] dark:text-[#f2f2f7]">
                      梨简 <strong>v{updateState.downloaded.version}</strong> 已下载就绪
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleApplyUpdate()}
                      className="rounded-lg bg-[#007AFF] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 dark:bg-[#0A84FF]"
                    >
                      {updateState.downloaded.installKind === "portable"
                        ? "查看新版"
                        : "立即安装"}
                    </button>
                  </>
                ) : updateState.info ? (
                  <>
                    <Download className="h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                    <span className="text-[#1d1d1f] dark:text-[#f2f2f7]">
                      发现新版本 <strong>v{updateState.info.latestVersion}</strong>
                    </span>
                    {updateState.info.canAutoDownload && updateState.info.assetUrl ? (
                      <button
                        type="button"
                        onClick={() => void handleDownloadUpdate()}
                        className="rounded-lg bg-[#007AFF] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 dark:bg-[#0A84FF]"
                      >
                        下载更新
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void openReleasePage(updateState.info!.releaseUrl)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#007AFF] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 dark:bg-[#0A84FF]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        前往下载
                      </button>
                    )}
                  </>
                ) : null}
                <button
                  type="button"
                  title="稍后提醒"
                  onClick={() =>
                    setUpdateState((prev) => ({ ...prev, bannerDismissed: true }))
                  }
                  className="flex h-5 w-5 items-center justify-center rounded text-[#8e8e93] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:hover:bg-white/[0.08] dark:hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
        </div>

        {outlineOpen && !preferences.zenMode && (
          <OutlinePanel
            content={activeTab.content}
            onJump={jumpToLine}
            onClose={() => setOutlineOpen(false)}
          />
        )}
      </main>

      {/* Layer 3: Serene 28px Bottom Status Bar */}
      {!preferences.zenMode && (
        <StatusBar
          tab={activeTab}
          cursor={cursor}
          stats={stats}
          liveSizeBytes={liveSizeBytes}
          sizeLabelMode={sizeLabelMode}
          inlineFeedback={actionFeedback}
          onChangeLineEnding={handleChangeLineEnding}
          onConvertEncoding={handleConvertEncoding}
          onReinterpretEncoding={handleReinterpretEncoding}
          onChangeSyntax={handleChangeSyntax}
        />
      )}

      {/* Drag & Drop File Overlay */}
      {isDraggingOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#007AFF]/[0.08] backdrop-blur-[3px] dark:bg-[#0A84FF]/[0.12]">
          <div className="pear-popover flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-[#007AFF]/60 px-10 py-7 dark:border-[#0A84FF]/60">
            <FileUp
              className="h-8 w-8 text-[#007AFF] dark:text-[#0A84FF]"
              strokeWidth={1.6}
            />
            <div className="text-[13px] font-medium text-[#1d1d1f] dark:text-[#f2f2f7]">
              松开鼠标以在梨简 PearEdit 中打开
            </div>
            <div className="text-[11px] text-[#6e6e73] dark:text-[#98989f]">
              自动识别 UTF-8 / GBK / GB18030 / UTF-16 / UTF-32，并拦截二进制文件
            </div>
          </div>
        </div>
      )}

      {/* Full Native-Style Preferences Modal */}
      <PreferencesModal
        isOpen={preferencesOpen}
        preferences={preferences}
        isDark={isDark}
        updateState={updateState}
        onCheckUpdate={() => void handleCheckForUpdates(false)}
        onDownloadUpdate={() => void handleDownloadUpdate()}
        onApplyUpdate={() => void handleApplyUpdate()}
        onUpdate={handleUpdatePreferencesWithFeedback}
        onReset={() => {
          resetPreferences();
          showFeedback(FEEDBACK_PRESETS.notice("已恢复默认设置"));
        }}
        onClose={() => {
          setPreferencesOpen(false);
          requestAnimationFrame(() => editorRef.current?.focus());
        }}
      />

      {/* Unsaved Changes Confirmation Sheet */}
      {pendingClose && (
        <ConfirmCloseModal
          title={
            pendingClose.type === "tab"
              ? `是否保存对“${pendingTab?.title ?? "文档"}”的更改？`
              : `有 ${tabs.filter((t) => t.isDirty).length} 个文档尚未保存`
          }
          message={
            pendingClose.type === "tab"
              ? pendingTab?.path
                ? `路径：${pendingTab.path}\n如果不保存，您所做的更改将会丢失。`
                : "如果不保存，您所做的更改将会丢失。"
              : "关闭窗口前是否逐个保存所有未保存的文档更改？"
          }
          onSave={handleConfirmSave}
          onDiscard={handleConfirmDiscard}
          onCancel={() => setPendingClose(null)}
        />
      )}

      <pre className="pear-print-area" aria-hidden="true">
        {activeTab.content}
      </pre>
    </div>
  );
}

export default App;
