import React, { useCallback, useEffect, useRef, useState } from "react";
import { EditorSelection, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import {
  SearchQuery,
  findNext,
  findPrevious,
  replaceAll,
  replaceNext,
  setSearchQuery,
} from "@codemirror/search";
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  List,
  Replace,
  ReplaceAll,
  Undo2,
  X,
} from "lucide-react";
import {
  LineHit,
  LineMatchGroup,
  MAX_SCAN_COUNT,
  MatchScanSummary,
  PREVIEW_PAGE_SIZE,
  countExactReplaceableMatches,
  hasMorePreviewHits,
  scanPreciseMatches,
} from "../utils/findHelpers";

interface FindReplaceBarProps {
  isOpen: boolean;
  showReplace: boolean;
  onToggleReplace: () => void;
  onClose: () => void;
  getEditorView: () => EditorView | null;
  activeTabId: string;
  docTick: number;
}

interface SnippetSegment {
  text: string;
  hitIndex: number | null; // index into group.hits if highlighted, null for plain text
}

/**
 * Build a context snippet around matches on a line so long lines (e.g. match at col 500)
 * always display the keyword with inline highlights and ellipses.
 */
function buildLineSnippet(
  lineText: string,
  hits: LineHit[],
  maxChars = 92
): { segments: SnippetSegment[]; truncatedLeft: boolean; truncatedRight: boolean } {
  if (hits.length === 0) {
    const trimmed = lineText.slice(0, maxChars);
    return {
      segments: [{ text: trimmed, hitIndex: null }],
      truncatedLeft: false,
      truncatedRight: lineText.length > maxChars,
    };
  }

  const firstHit = hits[0];
  const lastHit = hits[hits.length - 1];
  let winStart = 0;
  let winEnd = lineText.length;

  if (lineText.length > maxChars) {
    const leadContext = 24;
    // Try to include as many hits on this line as fit within maxChars, anchored near firstHit
    if (lastHit.endInLine <= maxChars) {
      winStart = 0;
      winEnd = maxChars;
    } else {
      winStart = Math.max(0, firstHit.startInLine - leadContext);
      winEnd = Math.min(lineText.length, winStart + maxChars);
      if (winEnd - winStart < maxChars) {
        winStart = Math.max(0, winEnd - maxChars);
      }
    }
  }

  const segments: SnippetSegment[] = [];
  let cursor = winStart;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.endInLine <= winStart) continue;
    if (h.startInLine >= winEnd) break;
    const s = Math.max(h.startInLine, winStart);
    const e = Math.min(h.endInLine, winEnd);
    if (s > cursor) {
      segments.push({ text: lineText.slice(cursor, s), hitIndex: null });
    }
    if (e > s) {
      segments.push({ text: lineText.slice(s, e), hitIndex: i });
    }
    cursor = Math.max(cursor, e);
  }
  if (cursor < winEnd) {
    segments.push({ text: lineText.slice(cursor, winEnd), hitIndex: null });
  }

  return {
    segments,
    truncatedLeft: winStart > 0,
    truncatedRight: winEnd < lineText.length,
  };
}

export const FindReplaceBar: React.FC<FindReplaceBarProps> = ({
  isOpen,
  showReplace,
  onToggleReplace,
  onClose,
  getEditorView,
  activeTabId,
  docTick,
}) => {
  const [searchText, setSearchText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regexp, setRegexp] = useState(false);
  const [dockSide, setDockSide] = useState<"right" | "left">("right");
  const [previewLimit, setPreviewLimit] = useState(PREVIEW_PAGE_SIZE);
  const [summary, setSummary] = useState<MatchScanSummary>({
    current: 0,
    total: 0,
    totalLines: 0,
    cappedAtMax: false,
    isLargeSkip: false,
  });
  const [lineGroups, setLineGroups] = useState<LineMatchGroup[]>([]);
  const [shownHitsCount, setShownHitsCount] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [regexError, setRegexError] = useState<string | null>(null);
  const [replaceFeedback, setReplaceFeedback] = useState<{
    count: number | null;
    remaining: number;
    docSnapshot: Text;
    tabId: string;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const countTimerRef = useRef<number | null>(null);
  const queryRef = useRef<SearchQuery | null>(null);
  const previewLimitRef = useRef(previewLimit);
  previewLimitRef.current = previewLimit;

  const jumpToRange = useCallback(
    (from: number, to: number) => {
      const view = getEditorView();
      if (!view) return;
      const docLen = view.state.doc.length;
      const safeFrom = Math.min(Math.max(0, from), docLen);
      const safeTo = Math.min(Math.max(safeFrom, to), docLen);
      view.dispatch({
        selection: EditorSelection.range(safeFrom, safeTo),
        effects: EditorView.scrollIntoView(EditorSelection.range(safeFrom, safeTo), {
          y: "center",
        }),
      });
      view.focus();
    },
    [getEditorView]
  );

  const countMatches = useCallback(
    (overrideLimit?: number) => {
      const view = getEditorView();
      const query = queryRef.current;
      if (!view || !query || !query.search || !query.valid) {
        setSummary({
          current: 0,
          total: 0,
          totalLines: 0,
          cappedAtMax: false,
          isLargeSkip: false,
        });
        setLineGroups([]);
        setShownHitsCount(0);
        return 0;
      }

      const limit = overrideLimit ?? previewLimitRef.current;
      const sel = view.state.selection.main;
      const result = scanPreciseMatches(
        view.state.doc,
        query,
        sel.from,
        sel.to,
        limit
      );

      setSummary(result.summary);
      setLineGroups(result.lineGroups);
      setShownHitsCount(result.shownHitsCount);
      return result.summary.total;
    },
    [getEditorView]
  );

  const scheduleCount = useCallback(
    (delayMs = 100) => {
      if (countTimerRef.current) window.clearTimeout(countTimerRef.current);
      countTimerRef.current = window.setTimeout(() => {
        countMatches();
      }, delayMs);
    },
    [countMatches]
  );

  const syncQuery = useCallback(
    (
      searchStr: string,
      replaceStr: string,
      isCase: boolean,
      isWord: boolean,
      isReg: boolean
    ) => {
      const view = getEditorView();
      if (!view) return;

      if (isReg && searchStr) {
        if (/(\([^)]*[+*][^)]*\))[+*]/.test(searchStr)) {
          setRegexError("正则包含可能导致卡顿的嵌套量词，请简化");
          setSummary({
            current: 0,
            total: 0,
            totalLines: 0,
            cappedAtMax: false,
            isLargeSkip: false,
          });
          setLineGroups([]);
          setShownHitsCount(0);
          queryRef.current = null;
          return;
        }
        try {
          new RegExp(searchStr);
          setRegexError(null);
        } catch (err) {
          setRegexError(err instanceof Error ? err.message : "正则表达式无效");
          setSummary({
            current: 0,
            total: 0,
            totalLines: 0,
            cappedAtMax: false,
            isLargeSkip: false,
          });
          setLineGroups([]);
          setShownHitsCount(0);
          view.dispatch({
            effects: setSearchQuery.of(
              new SearchQuery({ search: "", replace: replaceStr })
            ),
          });
          queryRef.current = null;
          return;
        }
      } else {
        setRegexError(null);
      }

      const query = new SearchQuery({
        search: searchStr,
        replace: replaceStr,
        caseSensitive: isCase,
        wholeWord: isWord,
        regexp: isReg,
      });

      queryRef.current = query;
      view.dispatch({ effects: setSearchQuery.of(query) });
      scheduleCount(60);
    },
    [getEditorView, scheduleCount]
  );

  useEffect(() => {
    return () => {
      if (countTimerRef.current) window.clearTimeout(countTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      const view = getEditorView();
      if (view) {
        view.dispatch({
          effects: setSearchQuery.of(new SearchQuery({ search: "" })),
        });
      }
      queryRef.current = null;
      setSummary({
        current: 0,
        total: 0,
        totalLines: 0,
        cappedAtMax: false,
        isLargeSkip: false,
      });
      setLineGroups([]);
      setShownHitsCount(0);
      setReplaceFeedback(null);
      return;
    }

    const view = getEditorView();
    if (view) {
      const sel = view.state.selection.main;
      if (!sel.empty && sel.to - sel.from < 200) {
        const selected = view.state.sliceDoc(sel.from, sel.to);
        if (!selected.includes("\n")) {
          setSearchText(selected);
        }
      }
    }

    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Reset pagination & replace feedback when search parameters or active tab change
  useEffect(() => {
    setPreviewLimit(PREVIEW_PAGE_SIZE);
    setReplaceFeedback(null);
  }, [searchText, caseSensitive, wholeWord, regexp, activeTabId]);

  useEffect(() => {
    if (!isOpen) return;
    syncQuery(searchText, replaceText, caseSensitive, wholeWord, regexp);
  }, [
    isOpen,
    activeTabId,
    searchText,
    replaceText,
    caseSensitive,
    wholeWord,
    regexp,
    syncQuery,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    // Invalidate stale replace Undo feedback whenever the document changes after replacement
    setReplaceFeedback((prev) => {
      if (!prev) return null;
      const view = getEditorView();
      if (!view || prev.tabId !== activeTabId || view.state.doc !== prev.docSnapshot) {
        return null;
      }
      return prev;
    });
    scheduleCount(120);
  }, [docTick, isOpen, activeTabId, getEditorView, scheduleCount]);

  if (!isOpen) return null;

  const canReplace =
    Boolean(searchText) && !regexError && (summary.total > 0 || summary.isLargeSkip);

  const handleFindNext = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    setReplaceFeedback(null);
    if (findNext(view)) {
      const sel = view.state.selection.main;
      view.dispatch({
        effects: EditorView.scrollIntoView(sel, { y: "center" }),
      });
    }
    scheduleCount(0);
  };

  const handleFindPrev = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    setReplaceFeedback(null);
    if (findPrevious(view)) {
      const sel = view.state.selection.main;
      view.dispatch({
        effects: EditorView.scrollIntoView(sel, { y: "center" }),
      });
    }
    scheduleCount(0);
  };

  const handleReplaceNext = () => {
    const view = getEditorView();
    if (!view || !canReplace) return;
    const beforeDoc = view.state.doc;
    replaceNext(view);
    const changed = view.state.doc !== beforeDoc;
    const remaining = countMatches();
    if (changed) {
      setReplaceFeedback({
        count: 1,
        remaining: Math.max(0, remaining),
        docSnapshot: view.state.doc,
        tabId: activeTabId,
      });
    }
  };

  const handleReplaceAll = () => {
    const view = getEditorView();
    const query = queryRef.current;
    if (!view || !query || !query.valid || !canReplace) return;

    // On huge files (> 2 MB) with regex, avoid synchronous pre-scan UI freeze:
    // delegate directly to CodeMirror's native replaceAll(view).
    if (summary.isLargeSkip) {
      const beforeDoc = view.state.doc;
      replaceAll(view);
      const changed = view.state.doc !== beforeDoc;
      if (changed) {
        setReplaceFeedback({
          count: null,
          remaining: 0,
          docSnapshot: view.state.doc,
          tabId: activeTabId,
        });
      } else {
        setReplaceFeedback(null);
      }
      countMatches();
      return;
    }

    // Count exact precise matches across the full document (matching CodeMirror's replaceAll
    // `precise` filter), then delegate to native replaceAll(view) for regex groups & single Undo.
    const exactMatchCount = countExactReplaceableMatches(view.state.doc, query);
    if (exactMatchCount === 0) {
      setReplaceFeedback(null);
      countMatches();
      return;
    }

    const beforeDoc = view.state.doc;
    replaceAll(view);
    const changed = view.state.doc !== beforeDoc;
    const remaining = countMatches();
    if (changed) {
      setReplaceFeedback({
        count: exactMatchCount,
        remaining: Math.max(0, remaining),
        docSnapshot: view.state.doc,
        tabId: activeTabId,
      });
    } else {
      setReplaceFeedback(null);
    }
  };

  const handleUndoReplace = () => {
    const view = getEditorView();
    if (!view || !replaceFeedback) return;
    // Guard against undoing an unrelated later edit
    if (
      replaceFeedback.tabId !== activeTabId ||
      view.state.doc !== replaceFeedback.docSnapshot
    ) {
      setReplaceFeedback(null);
      return;
    }
    undo(view);
    setReplaceFeedback(null);
    scheduleCount(0);
    view.focus();
  };

  const handleLoadMore = () => {
    const nextLimit = Math.min(previewLimit + PREVIEW_PAGE_SIZE, summary.total);
    setPreviewLimit(nextLimit);
    countMatches(nextLimit);
  };

  const handleClose = () => {
    onClose();
    requestAnimationFrame(() => getEditorView()?.focus());
  };

  const hasMorePreview = hasMorePreviewHits(shownHitsCount, summary);
  const reachedPreviewCap =
    summary.cappedAtMax && !hasMorePreview && shownHitsCount >= MAX_SCAN_COUNT;

  const badgeText = (() => {
    if (!searchText) return "";
    if (summary.isLargeSkip) return "大文件不计数";
    if (summary.total === 0) {
      return replaceFeedback ? "剩余 0" : "无匹配";
    }
    return `${summary.current}/${summary.cappedAtMax ? `${MAX_SCAN_COUNT.toLocaleString()}+` : summary.total.toLocaleString()}`;
  })();

  return (
    <div
      data-pear-overlay="find-bar"
      className={[
        "pear-popover absolute top-3 z-40 w-[442px] max-w-[calc(100vw-32px)] rounded-xl p-2.5 text-[12px]",
        dockSide === "right" ? "right-4" : "left-4",
      ].join(" ")}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          handleClose();
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <button
          onClick={onToggleReplace}
          title={showReplace ? "收起替换栏" : "展开替换栏 (Ctrl+H)"}
          className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#a1a1aa] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          {showReplace ? (
            <ChevronDown className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          )}
        </button>

        <div
          className={[
            "flex h-[30px] flex-1 items-center rounded-lg border bg-white/85 px-2.5 transition-colors dark:bg-[#1c1c1e]/90",
            regexError
              ? "border-red-500/70"
              : "border-black/[0.12] focus-within:border-[#007AFF] dark:border-white/[0.14] dark:focus-within:border-[#0A84FF]",
          ].join(" ")}
        >
          <input
            ref={searchInputRef}
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) handleFindPrev();
                else handleFindNext();
              }
            }}
            placeholder="查找..."
            className="w-full bg-transparent text-[12.5px] text-[#1d1d1f] placeholder-[#71717a] outline-none dark:text-[#f2f2f7] dark:placeholder-[#8e8e93]"
          />

          {searchText && (
            <span
              className={[
                "ml-1.5 shrink-0 text-[11px] tabular-nums",
                summary.total === 0 && !replaceFeedback
                  ? "text-red-600 dark:text-red-400"
                  : "text-[#52525b] dark:text-[#a1a1aa]",
              ].join(" ")}
            >
              {badgeText}
            </span>
          )}
        </div>

        <OptionToggle
          label="Aa"
          title="区分大小写"
          active={caseSensitive}
          onClick={() => setCaseSensitive((v) => !v)}
        />
        <OptionToggle
          label="W"
          title="全词匹配"
          active={wholeWord}
          onClick={() => setWholeWord((v) => !v)}
        />
        <OptionToggle
          label=".*"
          title="使用正则表达式"
          active={regexp}
          onClick={() => setRegexp((v) => !v)}
        />

        <button
          onClick={handleFindPrev}
          title="上一个匹配 (Shift+Enter)"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          onClick={handleFindNext}
          title="下一个匹配 (Enter)"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        <button
          onClick={() => setDockSide((s) => (s === "right" ? "left" : "right"))}
          title={dockSide === "right" ? "移至左侧（避免遮挡右侧正文）" : "移回右侧"}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={handleClose}
          title="关闭 (Esc)"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {regexError && (
        <div className="mt-1 pl-7 text-[11px] text-red-600 dark:text-red-400">
          正则语法错误：{regexError}
        </div>
      )}

      {showReplace && (
        <div className="mt-2 flex items-center gap-1.5 pl-7">
          <div className="flex h-[30px] flex-1 items-center rounded-lg border border-black/[0.12] bg-white/85 px-2.5 focus-within:border-[#007AFF] dark:border-white/[0.14] dark:bg-[#1c1c1e]/90 dark:focus-within:border-[#0A84FF]">
            <input
              type="text"
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleReplaceNext();
                }
              }}
              placeholder="替换为..."
              className="w-full bg-transparent text-[12.5px] text-[#1d1d1f] placeholder-[#71717a] outline-none dark:text-[#f2f2f7] dark:placeholder-[#8e8e93]"
            />
          </div>

          <button
            onClick={handleReplaceNext}
            disabled={!canReplace}
            title="替换当前选中匹配"
            className="flex h-[30px] shrink-0 items-center gap-1 rounded-lg bg-black/[0.06] px-2.5 text-[11.5px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.1] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white/[0.09] dark:text-[#e5e5ea] dark:hover:bg-white/[0.15]"
          >
            <Replace className="h-3.5 w-3.5" />
            替换当前
          </button>

          <button
            onClick={handleReplaceAll}
            disabled={!canReplace}
            title="替换文档中全部匹配项"
            className="flex h-[30px] shrink-0 items-center gap-1 rounded-lg bg-[#007AFF] px-2.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[#0066d6] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-[#0A84FF] dark:hover:bg-[#0071e3]"
          >
            <ReplaceAll className="h-3.5 w-3.5" />
            全部替换
          </button>
        </div>
      )}

      {/* Operation feedback bar (decoupled from remaining match count) */}
      {replaceFeedback && (
        <div className="mt-2 ml-7 flex items-center justify-between rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1.5 text-[11.5px] text-[#065F46] dark:border-[#34D399]/30 dark:bg-[#10B981]/15 dark:text-[#6EE7B7]">
          <span className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              {replaceFeedback.count === null
                ? "已完成全文批量替换"
                : `已替换 ${replaceFeedback.count.toLocaleString()} 处`}
              {replaceFeedback.remaining > 0
                ? `（剩余 ${replaceFeedback.remaining.toLocaleString()} 处）`
                : ""}
            </span>
          </span>
          <button
            type="button"
            onClick={handleUndoReplace}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium underline-offset-2 hover:bg-[#10B981]/15 hover:underline"
          >
            <Undo2 className="h-3 w-3" />
            撤销
          </button>
        </div>
      )}

      {searchText && lineGroups.length > 0 && (
        <div className="mt-2 pl-7">
          <div className="flex items-center justify-between gap-2">
            <button
              onClick={() => setShowAll((v) => !v)}
              className="flex items-center gap-1 text-[11.5px] font-medium text-[#0066D6] hover:underline dark:text-[#0A84FF]"
            >
              <List className="h-3.5 w-3.5" />
              <span>
                {showAll
                  ? "收起全部结果"
                  : `共 ${summary.cappedAtMax ? `${MAX_SCAN_COUNT.toLocaleString()}+` : summary.total.toLocaleString()} 处，涉及 ${summary.cappedAtMax ? `${summary.totalLines.toLocaleString()}+` : summary.totalLines.toLocaleString()} 行`}
              </span>
            </button>

            {showAll && hasMorePreview && (
              <span className="text-[10.5px] text-[#636369] dark:text-[#98989f]">
                显示前 {shownHitsCount.toLocaleString()} 处
              </span>
            )}
          </div>

          {showAll && (
            <div className="mt-1.5 max-h-[224px] overflow-y-auto rounded-lg border border-black/[0.09] bg-white/75 dark:border-white/[0.11] dark:bg-[#1c1c1e]/80">
              {lineGroups.map((group) => {
                const { segments, truncatedLeft, truncatedRight } =
                  buildLineSnippet(group.lineText, group.hits);

                return (
                  <div
                    key={group.line}
                    className="border-b border-black/[0.05] px-2.5 py-1.5 text-[11.5px] last:border-b-0 hover:bg-[#007AFF]/[0.07] dark:border-white/[0.06] dark:hover:bg-[#0A84FF]/12"
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        const view = getEditorView();
                        const sel = view?.state.selection.main;
                        // Cycle to the next hit on this line after current selection
                        const nextHit =
                          group.hits.find((h) => !sel || h.from > sel.from) ??
                          group.hits[0];
                        jumpToRange(nextHit.from, nextHit.to);
                        scheduleCount(0);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          const first = group.hits[0];
                          jumpToRange(first.from, first.to);
                          scheduleCount(0);
                        }
                      }}
                      className="flex cursor-pointer items-baseline gap-2"
                    >
                      <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[#636369] dark:text-[#98989f]">
                        {group.line}
                      </span>

                      <span className="min-w-0 flex-1 truncate font-mono text-[#1d1d1f] dark:text-[#e5e5ea]">
                        {truncatedLeft && (
                          <span className="text-[#8e8e93]">…</span>
                        )}
                        {segments.map((seg, si) =>
                          seg.hitIndex !== null ? (
                            <mark
                              key={si}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                const hit = group.hits[seg.hitIndex!];
                                jumpToRange(hit.from, hit.to);
                                scheduleCount(0);
                              }}
                              title={`点击跳转至第 ${group.line} 行第 ${group.hits[seg.hitIndex].col} 列`}
                              className="cursor-pointer rounded-[3px] bg-amber-300/80 px-0.5 text-[#111113] hover:bg-amber-400 dark:bg-amber-400/35 dark:text-amber-100 dark:hover:bg-amber-400/55"
                            >
                              {seg.text}
                            </mark>
                          ) : (
                            <React.Fragment key={si}>{seg.text}</React.Fragment>
                          )
                        )}
                        {truncatedRight && (
                          <span className="text-[#8e8e93]">…</span>
                        )}
                      </span>

                      {group.hits.length > 1 && (
                        <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#52525b] dark:bg-white/[0.1] dark:text-[#c7c7cc]">
                          {group.hits.length} 处
                        </span>
                      )}
                    </div>

                    {group.hits.length > 1 && (
                      <div className="mt-1 flex flex-wrap items-center gap-1 pl-10">
                        {group.hits.map((hit, hi) => (
                          <button
                            key={`${hit.from}-${hi}`}
                            type="button"
                            onClick={() => {
                              jumpToRange(hit.from, hit.to);
                              scheduleCount(0);
                            }}
                            className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#52525b] transition-colors hover:bg-[#007AFF] hover:text-white dark:bg-white/[0.08] dark:text-[#c7c7cc] dark:hover:bg-[#0A84FF] dark:hover:text-white"
                          >
                            列 {hit.col}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {hasMorePreview && (
                <div className="border-t border-black/[0.06] p-1.5 text-center dark:border-white/[0.08]">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    className="rounded-md px-3 py-1 text-[11px] font-medium text-[#0066D6] transition-colors hover:bg-[#007AFF]/10 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/15"
                  >
                    加载更多（已显示 {shownHitsCount.toLocaleString()} / {summary.total.toLocaleString()} 处）
                  </button>
                </div>
              )}

              {reachedPreviewCap && (
                <div className="border-t border-black/[0.06] px-2.5 py-1.5 text-center text-[10.5px] text-[#636369] dark:border-white/[0.08] dark:text-[#98989f]">
                  已达单次预览上限（{MAX_SCAN_COUNT.toLocaleString()} 处），仍可使用「全部替换」处理全文
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface OptionToggleProps {
  label: string;
  title: string;
  active: boolean;
  onClick: () => void;
}

const OptionToggle: React.FC<OptionToggleProps> = ({
  label,
  title,
  active,
  onClick,
}) => (
  <button
    onClick={onClick}
    title={title}
    className={[
      "flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-md px-1 font-mono text-[11px] font-medium transition-colors",
      active
        ? "bg-[#007AFF] text-white dark:bg-[#0A84FF]"
        : "text-[#52525b] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white",
    ].join(" ")}
  >
    {label}
  </button>
);
