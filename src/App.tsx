import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, EyeOff, FileUp } from "lucide-react";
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
  ToastMessage,
  getEncodingLabel,
} from "./types/editor";
import { usePreferences } from "./store/usePreferences";
import { TitleBar } from "./components/TitleBar";
import { PathBreadcrumbBar } from "./components/PathBreadcrumbBar";
import { EditorCore, EditorCoreHandle } from "./components/EditorCore";
import { FindReplaceBar } from "./components/FindReplaceBar";
import { StatusBar } from "./components/StatusBar";
import { ConfirmCloseModal } from "./components/ConfirmCloseModal";
import { GotoLineBar } from "./components/GotoLineBar";
import { OutlinePanel, parseDocumentOutline } from "./components/OutlinePanel";
import { PreferencesModal } from "./components/PreferencesModal";
import { computeDocumentStats } from "./utils/stats";
import { detectSyntaxFromFilename } from "./utils/syntax";
import {
  confirmDialog,
  destroyAppWindow,
  getStartupFiles,
  isTauriRuntime,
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

function persistRecovery(tabs: DocumentTab[]) {
  try {
    const dirty = tabs.filter((t) => t.isDirty && t.content.length > 0);
    if (dirty.length === 0) {
      localStorage.removeItem(RECOVERY_KEY);
      return;
    }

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

    // Never keep stale older snapshots when dirty tabs exceed budget
    if (entries.length === 0) {
      localStorage.removeItem(RECOVERY_KEY);
      return;
    }

    const payload: RecoveryPayloadV2 = {
      version: 2,
      updatedAt: Date.now(),
      skippedLargeTabs,
      entries,
    };
    localStorage.setItem(RECOVERY_KEY, JSON.stringify(payload));
  } catch {
    // Storage quota exceeded or disabled: remove stale snapshot so outdated content is never restored
    try {
      localStorage.removeItem(RECOVERY_KEY);
    } catch {
      // ignore
    }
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
  const [toast, setToast] = useState<ToastMessage | null>(null);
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
  const toastTimerRef = useRef<number | null>(null);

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
  const [liveSizeBytes, setLiveSizeBytes] = useState<number>(activeTab.sizeBytes);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setStats(computeDocumentStats(activeTab.content, activeTab.isLargeFile));
      if (activeTab.isLargeFile) {
        setLiveSizeBytes(activeTab.sizeBytes);
      } else {
        setLiveSizeBytes(new TextEncoder().encode(activeTab.content).length);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [activeTab.id, activeTab.content, activeTab.isLargeFile, activeTab.sizeBytes]);

  const showToast = useCallback(
    (text: string, tone: ToastMessage["tone"] = "info") => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ id: String(Date.now()), text, tone });
      toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
    },
    []
  );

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
    const timer = window.setTimeout(() => persistRecovery(tabs), 1000);
    return () => window.clearTimeout(timer);
  }, [tabs]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECOVERY_KEY);
      if (!raw) return;
      const parsed = parseRecoveryPayload(raw);
      if (!parsed || parsed.entries.length === 0) {
        localStorage.removeItem(RECOVERY_KEY);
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
      ).then((ok) => {
        localStorage.removeItem(RECOVERY_KEY);
        if (!ok) return;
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
      });
    } catch {
      localStorage.removeItem(RECOVERY_KEY);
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
            showToast(
              `已打开 ${payload.fileName}（检测到异常字节，可在右下角切换编码重新解释）`,
              "warning"
            );
          } else if (payload.isLargeFile) {
            showToast(`已开启大文件极速模式：${payload.fileName}`, "info");
          }
        } catch (err) {
          const rawMsg = extractErrorMessage(err, `无法打开文件: ${filePath}`);
          showToast(
            rawMsg.replace(/^(FILE_TOO_LARGE|BINARY_FILE):/, ""),
            "error"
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
    [pushRecent, showToast]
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
          const snapshotEncoding = latestTarget.encoding;
          const snapshotLineEnding = latestTarget.lineEnding;
          const snapshotRevision = getTabRevision(tabId);
          const expectedExists = !isSaveAs;
          const expectedModifiedMs = isSaveAs ? null : latestTarget.modifiedMs;
          const expectedSizeBytes = isSaveAs ? null : latestTarget.savedSizeBytes;
          const expectedContentHash = isSaveAs ? null : latestTarget.savedContentHash;

          const attemptSave = (opts: SaveTextFileOptions) =>
            saveTextFile(
              targetPath!,
              snapshot,
              snapshotEncoding,
              snapshotLineEnding,
              opts
            );

          const saveWithUnmappablePrompt = async (
            baseOpts: SaveTextFileOptions
          ): Promise<SaveFileResult | null> => {
            try {
              return await attemptSave(baseOpts);
            } catch (err) {
              const msg = extractErrorMessage(err, "保存文件失败");
              if (msg.startsWith("UNMAPPABLE_CHARS:")) {
                const chars = msg.slice("UNMAPPABLE_CHARS:".length);
                const ok = await confirmDialog(
                  `当前编码 ${getEncodingLabel(snapshotEncoding)} 无法表示以下字符：${chars}\n\n继续保存会替换为替代字符且不可恢复，建议取消后切换为 UTF-8 保存。是否仍要继续？`,
                  { title: "字符无法映射", okLabel: "继续保存", cancelLabel: "取消" }
                );
                if (!ok) return null;
                return await attemptSave({ ...baseOpts, allowUnmappable: true });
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
              const msg = extractErrorMessage(err, "保存文件失败");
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
                showToast(
                  `“${latestTarget.title}”为只读文件，请使用 Ctrl+Shift+S 另存为`,
                  "error"
                );
                return false;
              } else if (msg.startsWith("METADATA_ERROR:")) {
                showToast(msg.slice("METADATA_ERROR:".length), "error");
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
                const stillDirty =
                  editedDuringSave ||
                  nextContent !== snapshot ||
                  t.encoding !== snapshotEncoding ||
                  t.lineEnding !== snapshotLineEnding;

                return {
                  ...t,
                  path: result!.path,
                  title: result!.fileName,
                  content: nextContent,
                  savedContent: snapshot,
                  savedEncoding: snapshotEncoding,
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
            showToast(
              `已保存 ${result.fileName} (${getEncodingLabel(snapshotEncoding)} · ${snapshotLineEnding})`,
              "success"
            );
            return true;
          } catch (err) {
            showToast(extractErrorMessage(err, "保存文件失败"), "error");
            return false;
          }
        });
      });
    },
    [getTabRevision, pushRecent, showToast]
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
      showToast(`换行符已切换为 ${lineEnding}（保存时写入）`, "info");
    },
    [bumpTabRevision, showToast]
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
      const extraNote = encoding === "gb2312" ? "（保存按兼容超集 GB18030 写入）" : "";
      showToast(
        `保存编码已切换为 ${getEncodingLabel(encoding)}${extraNote}（按 Ctrl+S 保存生效）`,
        "info"
      );
    },
    [bumpTabRevision, showToast]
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
          showToast("文档状态已变化，已取消重新解释编码，请重试", "warning");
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
            showToast(`已在新标签以 ${getEncodingLabel(encoding)} 打开`, "success");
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
            showToast("确认期间文档已发生变化，已取消覆盖以保护您的修改", "warning");
            return;
          }
        }

        bumpTabRevision(targetId);
        setTabs((prev) =>
          prev.map((t) => (t.id === targetId ? reinterpreted : t))
        );
        showToast(`已使用 ${getEncodingLabel(encoding)} 重新解释文档`, "success");
      } catch (err) {
        showToast(extractErrorMessage(err, "重新解释编码失败"), "error");
      } finally {
        reinterpretingTabsRef.current.delete(targetId);
      }
    },
    [bumpTabRevision, getTabRevision, showToast]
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
        updatePreferences({ wordWrap: !preferences.wordWrap });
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
        updatePreferences({ showLineNumbers: !preferences.showLineNumbers });
      } else if (key === "i" && e.shiftKey) {
        e.preventDefault();
        updatePreferences({ showInvisibles: !preferences.showInvisibles });
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        zoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        zoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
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
        const dirtyTabs = tabsRef.current.filter((t) => t.isDirty);
        for (const dt of dirtyTabs) {
          const ok = await saveTabById(dt.id);
          if (!ok) {
            setActiveTabId(dt.id);
            closingRef.current = false;
            return;
          }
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
          onUpdatePreferences={(patch) => {
            updatePreferences(patch);
            if (typeof patch.zenMode === "boolean") {
              setWindowFullscreen(patch.zenMode);
            }
          }}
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
          onCopyPathNotify={() => showToast("已复制文件完整路径", "info")}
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
        <div className="relative min-w-0 flex-1 overflow-hidden">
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
          />

          <FindReplaceBar
            isOpen={findOpen}
            showReplace={showReplace}
            onToggleReplace={() => setShowReplace((v) => !v)}
            onClose={() => setFindOpen(false)}
            getEditorView={() => editorRef.current?.getView() ?? null}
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

          {toast && (
            <div className="pointer-events-none absolute bottom-4 left-1/2 z-40 -translate-x-1/2">
              <div
                className={[
                  "pear-popover flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11.5px] font-medium",
                  toast.tone === "error"
                    ? "text-red-600 dark:text-red-400"
                    : toast.tone === "warning"
                    ? "text-amber-700 dark:text-amber-300"
                    : "text-[#1d1d1f] dark:text-[#f2f2f7]",
                ].join(" ")}
              >
                {toast.text}
              </div>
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

      {/* Layer 3: Serene 26px Bottom Status Bar */}
      {!preferences.zenMode && (
        <StatusBar
          tab={activeTab}
          cursor={cursor}
          stats={stats}
          liveSizeBytes={liveSizeBytes}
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
        onUpdate={updatePreferences}
        onReset={() => {
          resetPreferences();
          showToast("已恢复默认偏好设置", "info");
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
