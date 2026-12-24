import React, { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import {
  SearchQuery,
  findNext,
  findPrevious,
  replaceAll,
  replaceNext,
  setSearchQuery,
} from "@codemirror/search";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  List,
  Replace,
  ReplaceAll,
  X,
} from "lucide-react";

interface FindReplaceBarProps {
  isOpen: boolean;
  showReplace: boolean;
  onToggleReplace: () => void;
  onClose: () => void;
  getEditorView: () => EditorView | null;
  activeTabId: string;
  docTick: number;
}

interface MatchPreview {
  from: number;
  to: number;
  line: number;
  preview: string;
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
  const [matchCount, setMatchCount] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [allMatches, setAllMatches] = useState<MatchPreview[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [regexError, setRegexError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const countTimerRef = useRef<number | null>(null);
  const queryRef = useRef<SearchQuery | null>(null);

  const countMatches = useCallback(() => {
    const view = getEditorView();
    const query = queryRef.current;
    if (!view || !query || !query.search || !query.valid) {
      setMatchCount({ current: 0, total: 0 });
      setAllMatches([]);
      return;
    }

    if (query.regexp && view.state.doc.length > 2_000_000) {
      setMatchCount({ current: 0, total: -1 });
      setAllMatches([]);
      return;
    }

    const sel = view.state.selection.main;
    const cursor = query.getCursor(view.state.doc);
    const MAX_COUNT = 9999;
    let total = 0;
    let current = 0;
    const collected: MatchPreview[] = [];

    let step = cursor.next();
    while (!step.done && total < MAX_COUNT) {
      total++;
      if (step.value.from === sel.from && step.value.to === sel.to) {
        current = total;
      } else if (current === 0 && step.value.to <= sel.from) {
        current = total;
      }
      if (collected.length < 200) {
        const line = view.state.doc.lineAt(step.value.from);
        collected.push({
          from: step.value.from,
          to: step.value.to,
          line: line.number,
          preview: line.text.trim().slice(0, 80),
        });
      }
      step = cursor.next();
    }

    setMatchCount({ current, total });
    setAllMatches(collected);
  }, [getEditorView]);

  const scheduleCount = useCallback(
    (delayMs = 100) => {
      if (countTimerRef.current) window.clearTimeout(countTimerRef.current);
      countTimerRef.current = window.setTimeout(countMatches, delayMs);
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
          setMatchCount({ current: 0, total: 0 });
          setAllMatches([]);
          queryRef.current = null;
          return;
        }
        try {
          new RegExp(searchStr);
          setRegexError(null);
        } catch (err) {
          setRegexError(err instanceof Error ? err.message : "正则表达式无效");
          setMatchCount({ current: 0, total: 0 });
          setAllMatches([]);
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
      setMatchCount({ current: 0, total: 0 });
      setAllMatches([]);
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
    scheduleCount(120);
  }, [docTick, isOpen, scheduleCount]);

  if (!isOpen) return null;

  const handleFindNext = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    findNext(view);
    scheduleCount(0);
  };

  const handleFindPrev = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    findPrevious(view);
    scheduleCount(0);
  };

  const handleReplaceNext = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    replaceNext(view);
    scheduleCount(0);
  };

  const handleReplaceAll = () => {
    const view = getEditorView();
    if (!view || !searchText || regexError) return;
    replaceAll(view);
    scheduleCount(0);
  };

  const handleClose = () => {
    onClose();
    requestAnimationFrame(() => getEditorView()?.focus());
  };

  return (
    <div
      className="pear-popover absolute right-4 top-3 z-40 w-[408px] max-w-[calc(100vw-32px)] rounded-xl p-2.5 text-[12px]"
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
          title={showReplace ? "收起替换栏" : "展开替换栏"}
          className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-[#6e6e73] hover:bg-black/[0.06] dark:text-[#98989f] dark:hover:bg-white/[0.08]"
        >
          {showReplace ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>

        <div
          className={[
            "flex h-[28px] flex-1 items-center rounded-lg border bg-white/80 px-2 transition-colors dark:bg-[#1c1c1e]/90",
            regexError
              ? "border-red-500/70"
              : "border-black/[0.1] focus-within:border-[#007AFF] dark:border-white/[0.12] dark:focus-within:border-[#0A84FF]",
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
            className="w-full bg-transparent text-[12px] text-[#1d1d1f] placeholder-[#98989f] outline-none dark:text-[#f2f2f7]"
          />

          {searchText && (
            <span
              className={[
                "ml-1.5 shrink-0 text-[10px] tabular-nums",
                matchCount.total === 0
                  ? "text-red-500/80 dark:text-red-400"
                  : "text-[#8e8e93]",
              ].join(" ")}
            >
              {matchCount.total === -1
                ? "大文件不计数"
                : matchCount.total === 0
                ? "无匹配"
                : `${matchCount.current}/${matchCount.total >= 9999 ? "9999+" : matchCount.total}`}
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
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#636366] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={handleFindNext}
          title="下一个匹配 (Enter)"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#636366] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={handleClose}
          title="关闭 (Esc)"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#636366] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {regexError && (
        <div className="mt-1 pl-6 text-[10px] text-red-500 dark:text-red-400">
          正则语法错误：{regexError}
        </div>
      )}

      {showReplace && (
        <div className="mt-2 flex items-center gap-1.5 pl-6">
          <div className="flex h-[28px] flex-1 items-center rounded-lg border border-black/[0.1] bg-white/80 px-2 focus-within:border-[#007AFF] dark:border-white/[0.12] dark:bg-[#1c1c1e]/90 dark:focus-within:border-[#0A84FF]">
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
              className="w-full bg-transparent text-[12px] text-[#1d1d1f] placeholder-[#98989f] outline-none dark:text-[#f2f2f7]"
            />
          </div>

          <button
            onClick={handleReplaceNext}
            title="替换当前匹配"
            className="flex h-[28px] shrink-0 items-center gap-1 rounded-lg bg-black/[0.05] px-2 text-[11px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.09] dark:bg-white/[0.08] dark:text-[#e5e5ea] dark:hover:bg-white/[0.14]"
          >
            <Replace className="h-3 w-3" />
            替换
          </button>

          <button
            onClick={handleReplaceAll}
            title="全部替换"
            className="flex h-[28px] shrink-0 items-center gap-1 rounded-lg bg-[#007AFF] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#0066d6] dark:bg-[#0A84FF] dark:hover:bg-[#0071e3]"
          >
            <ReplaceAll className="h-3 w-3" />
            全部
          </button>
        </div>
      )}

      {searchText && allMatches.length > 0 && (
        <div className="mt-1.5 pl-6">
          <button
            onClick={() => setShowAll((v) => !v)}
            className="flex items-center gap-1 text-[11px] text-[#007AFF] hover:underline dark:text-[#0A84FF]"
          >
            <List className="h-3 w-3" />
            <span>
              {showAll
                ? "收起全部结果"
                : `查看全部结果（${allMatches.length}${matchCount.total > 200 ? "+" : ""}）`}
            </span>
          </button>

          {showAll && (
            <div className="mt-1.5 max-h-[210px] overflow-y-auto rounded-lg border border-black/[0.08] bg-white/60 dark:border-white/[0.1] dark:bg-[#1c1c1e]/70">
              {allMatches.map((m, idx) => (
                <button
                  key={`${m.from}-${idx}`}
                  onClick={() => {
                    const view = getEditorView();
                    if (!view) return;
                    const docLen = view.state.doc.length;
                    const from = Math.min(m.from, docLen);
                    const to = Math.min(m.to, docLen);
                    view.dispatch({
                      selection: { anchor: from, head: to },
                      scrollIntoView: true,
                    });
                    view.focus();
                    scheduleCount(0);
                  }}
                  className="flex w-full items-baseline gap-2.5 border-b border-black/[0.04] px-2.5 py-1 text-left text-[11px] last:border-b-0 hover:bg-[#007AFF]/10 dark:border-white/[0.05] dark:hover:bg-[#0A84FF]/15"
                >
                  <span className="w-8 shrink-0 text-right tabular-nums text-[#8e8e93]">
                    {m.line}
                  </span>
                  <span className="truncate font-mono text-[#1d1d1f] dark:text-[#e5e5ea]">
                    {m.preview}
                  </span>
                </button>
              ))}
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
      "flex h-6 min-w-[24px] shrink-0 items-center justify-center rounded-md px-1 font-mono text-[10.5px] font-medium transition-colors",
      active
        ? "bg-[#007AFF] text-white dark:bg-[#0A84FF]"
        : "text-[#636366] hover:bg-black/[0.06] hover:text-[#1d1d1f] dark:text-[#aeaeb2] dark:hover:bg-white/[0.08] dark:hover:text-white",
    ].join(" ")}
  >
    {label}
  </button>
);
