import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import {
  Compartment,
  EditorState,
  Extension,
  RangeSetBuilder,
} from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  highlightWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import {
  copyLineDown,
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
} from "@codemirror/commands";
import {
  HighlightStyle,
  bracketMatching,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";
import {
  CursorInfo,
  DocumentTab,
  EditorPreferences,
  SyntaxId,
} from "../types/editor";
import {
  getCachedLanguageExtension,
  loadLanguageExtension,
} from "../utils/syntax";
import { computeDocumentStats, countGraphemes } from "../utils/stats";
import {
  ActionFeedbackInput,
  FEEDBACK_PRESETS,
} from "../hooks/useActionFeedback";

export interface EditorCoreHandle {
  focus: () => void;
  getView: () => EditorView | null;
  evictTabState: (tabId: string) => void;
  flushPendingContent: () => void;
  getActiveContent: () => string | null;
}

interface EditorCoreProps {
  tab: DocumentTab;
  preferences: EditorPreferences;
  isDark: boolean;
  onDirtyMark: (tabId: string) => void;
  onContentChange: (tabId: string, content: string) => void;
  onCursorChange: (info: CursorInfo) => void;
  onOpenFind: (withReplace: boolean) => void;
  onEditorAction?: (action: ActionFeedbackInput) => void;
  onViewportLayoutChange?: () => void;
}

class EolWidget extends WidgetType {
  constructor(private symbol: string) {
    super();
  }
  eq(other: EolWidget) {
    return other.symbol === this.symbol;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-pear-eol";
    span.textContent = this.symbol;
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

function createEolPlugin(symbol: string): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }
      build(view: EditorView) {
        const builder = new RangeSetBuilder<Decoration>();
        const docLines = view.state.doc.lines;
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            if (line.number < docLines) {
              builder.add(
                line.to,
                line.to,
                Decoration.widget({ widget: new EolWidget(symbol), side: 1 })
              );
            }
            if (line.to >= to) break;
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations }
  );
}

const pearLightHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#9B2393" },
  { tag: [t.string, t.special(t.string)], color: "#C41A16" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#1C00CF" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#707F8C", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#326D74" },
  { tag: [t.definition(t.variableName), t.typeName, t.className], color: "#0B4F79" },
  { tag: [t.propertyName, t.attributeName], color: "#643820" },
  { tag: [t.tagName], color: "#1C00CF" },
  { tag: [t.heading], color: "#1D1D1F", fontWeight: "600" },
  { tag: [t.strong], fontWeight: "600" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.link, t.url], color: "#007AFF", textDecoration: "underline" },
  { tag: [t.meta, t.processingInstruction], color: "#643820" },
]);

const pearDarkHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "#FC5FA3" },
  { tag: [t.string, t.special(t.string)], color: "#FC6A5D" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#D0BF69" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#7F8C98", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#67B7A4" },
  { tag: [t.definition(t.variableName), t.typeName, t.className], color: "#5DD8FF" },
  { tag: [t.propertyName, t.attributeName], color: "#A167E6" },
  { tag: [t.tagName], color: "#5DD8FF" },
  { tag: [t.heading], color: "#F2F2F7", fontWeight: "600" },
  { tag: [t.strong], fontWeight: "600" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.link, t.url], color: "#0A84FF", textDecoration: "underline" },
  { tag: [t.meta, t.processingInstruction], color: "#FD8F3F" },
]);

function buildPearTheme(isDark: boolean, prefs: EditorPreferences): Extension {
  const fontStack =
    prefs.fontFamily === "mono"
      ? '"SF Mono", "JetBrains Mono", "Cascadia Mono", "PingFang SC", "Microsoft YaHei UI", monospace'
      : '"SF Pro Text", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif';

  const editorTheme = EditorView.theme(
    {
      "&": {
        height: "100%",
        backgroundColor: isDark
          ? "rgba(30, 30, 32, 0.84)"
          : "rgba(255, 255, 255, 0.86)",
        color: isDark ? "#E5E5EA" : "#1D1D1F",
        fontSize: `${prefs.fontSize}px`,
        fontFamily: fontStack,
      },
      ".cm-scroller": {
        fontFamily: fontStack,
        lineHeight: String(prefs.lineHeight),
        paddingTop: prefs.zenMode ? "32px" : "10px",
        paddingBottom: "36vh",
      },
      ".cm-content": {
        paddingLeft: prefs.zenMode ? "max(24px, calc(50% - 360px))" : "14px",
        paddingRight: prefs.zenMode ? "max(24px, calc(50% - 360px))" : "24px",
        caretColor: isDark ? "#0A84FF" : "#007AFF",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: isDark ? "#0A84FF" : "#007AFF",
        borderLeftWidth: "1.8px",
      },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: isDark
          ? "rgba(10, 132, 255, 0.30)"
          : "rgba(0, 122, 255, 0.17)",
      },
      ".cm-activeLine": {
        backgroundColor: isDark
          ? "rgba(255, 255, 255, 0.032)"
          : "rgba(0, 122, 255, 0.032)",
      },
      ".cm-gutters": {
        backgroundColor: "transparent",
        color: isDark ? "#5E5E66" : "#AEAEB2",
        borderRight: "none",
        paddingLeft: "10px",
        paddingRight: "8px",
        userSelect: "none",
      },
      ".cm-lineNumbers .cm-gutterElement": {
        minWidth: "34px",
        textAlign: "right",
        paddingRight: "8px",
        fontSize: `${Math.max(11, prefs.fontSize - 2)}px`,
        fontVariantNumeric: "tabular-nums",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "transparent",
        color: isDark ? "#A1A1AA" : "#636366",
        fontWeight: "500",
      },
      ".cm-selectionMatch": {
        backgroundColor: isDark
          ? "rgba(255, 255, 255, 0.09)"
          : "rgba(0, 122, 255, 0.09)",
        borderRadius: "2px",
      },
      ".cm-matchingBracket": {
        backgroundColor: isDark
          ? "rgba(10, 132, 255, 0.25)"
          : "rgba(0, 122, 255, 0.14)",
        outline: "none",
        borderRadius: "2px",
      },
    },
    { dark: isDark }
  );

  return [
    editorTheme,
    syntaxHighlighting(isDark ? pearDarkHighlight : pearLightHighlight),
  ];
}

function extractCursorInfo(state: EditorState): CursorInfo {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const startLine = state.doc.lineAt(sel.from).number;
  const endLine = state.doc.lineAt(sel.to).number;

  const beforeCursor =
    sel.head - line.from <= 10_000
      ? state.doc.sliceString(line.from, sel.head)
      : null;
  const column =
    beforeCursor !== null ? countGraphemes(beforeCursor) + 1 : sel.head - line.from + 1;

  const rawSelLen = sel.to - sel.from;
  let selectionLength = 0;
  let selectionWords = 0;
  if (!sel.empty) {
    if (rawSelLen <= 100_000) {
      const selected = state.doc.sliceString(sel.from, sel.to);
      selectionLength = countGraphemes(selected);
      selectionWords = computeDocumentStats(selected, false).words;
    } else {
      selectionLength = rawSelLen;
    }
  }

  return {
    line: line.number,
    column,
    selectionLength,
    selectionWords,
    selectedLines: sel.empty ? 0 : endLine - startLine + 1,
  };
}

interface CachedTabEntry {
  state: EditorState;
  scrollTop: number;
  scrollLeft: number;
  externalVersion: number;
  docChars: number;
}

const MAX_CACHED_TABS = 8;
const MAX_CACHED_CHARS = 8_000_000;
const MAX_SINGLE_CACHE_CHARS = 4_000_000;

export const EditorCore = forwardRef<EditorCoreHandle, EditorCoreProps>(
  function EditorCore(
    {
      tab,
      preferences,
      isDark,
      onDirtyMark,
      onContentChange,
      onCursorChange,
      onOpenFind,
      onEditorAction,
      onViewportLayoutChange,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const cacheRef = useRef<Map<string, CachedTabEntry>>(new Map());
    const closedTabIdsRef = useRef<Set<string>>(new Set());
    const activeTabIdRef = useRef<string>(tab.id);
    const pendingSyncRef = useRef<{ tabId: string; timer: number } | null>(null);

    const compartmentsRef = useRef({
      theme: new Compartment(),
      language: new Compartment(),
      wrap: new Compartment(),
      lineNumbers: new Compartment(),
      invisibles: new Compartment(),
      tabSize: new Compartment(),
    });

    const callbacksRef = useRef({
      onDirtyMark,
      onContentChange,
      onCursorChange,
      onOpenFind,
      onEditorAction,
      onViewportLayoutChange,
    });
    callbacksRef.current = {
      onDirtyMark,
      onContentChange,
      onCursorChange,
      onOpenFind,
      onEditorAction,
      onViewportLayoutChange,
    };

    const flushPendingContent = () => {
      const pending = pendingSyncRef.current;
      if (!pending) return;
      window.clearTimeout(pending.timer);
      pendingSyncRef.current = null;
      const view = viewRef.current;
      if (view && activeTabIdRef.current === pending.tabId) {
        callbacksRef.current.onContentChange(
          pending.tabId,
          view.state.doc.toString()
        );
      }
    };
    const flushRef = useRef(flushPendingContent);
    flushRef.current = flushPendingContent;

    const totalCachedChars = () => {
      let sum = 0;
      for (const entry of cacheRef.current.values()) {
        sum += entry.docChars;
      }
      return sum;
    };

    const pruneCache = (keepId: string) => {
      let chars = totalCachedChars();
      while (cacheRef.current.size > MAX_CACHED_TABS || chars > MAX_CACHED_CHARS) {
        let evictedKey: string | undefined;
        for (const key of cacheRef.current.keys()) {
          if (key !== keepId) {
            evictedKey = key;
            break;
          }
        }
        if (!evictedKey) break;
        const removed = cacheRef.current.get(evictedKey);
        cacheRef.current.delete(evictedKey);
        if (removed) chars -= removed.docChars;
      }
    };

    const getDynamicExtensions = (
      currentTab: DocumentTab,
      prefs: EditorPreferences,
      dark: boolean
    ) => {
      const effectiveSyntax: SyntaxId = currentTab.isLargeFile
        ? "plain"
        : currentTab.syntax;
      const effectiveWrap = currentTab.isLargeFile ? false : prefs.wordWrap;
      const eolSymbol =
        currentTab.lineEnding === "CRLF"
          ? "↵"
          : currentTab.lineEnding === "CR"
          ? "⏎"
          : "¬";

      return {
        theme: buildPearTheme(dark, prefs),
        language: getCachedLanguageExtension(effectiveSyntax),
        wrap: effectiveWrap ? EditorView.lineWrapping : [],
        lineNumbers:
          prefs.showLineNumbers && !prefs.zenMode ? lineNumbers() : [],
        invisibles: prefs.showInvisibles
          ? [highlightWhitespace(), createEolPlugin(eolSymbol)]
          : [],
        tabSize: [
          EditorState.tabSize.of(prefs.tabSize),
          indentUnit.of(" ".repeat(prefs.tabSize)),
        ],
      };
    };

    const createTabState = (
      targetTab: DocumentTab,
      prefs: EditorPreferences,
      dark: boolean
    ) => {
      const c = compartmentsRef.current;
      const dyn = getDynamicExtensions(targetTab, prefs, dark);
      return EditorState.create({
        doc: targetTab.content,
        extensions: [
          history(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          rectangularSelection(),
          highlightSpecialChars(),
          bracketMatching(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          highlightSelectionMatches(),
          search({ createPanel: () => ({ dom: document.createElement("div") }) }),
          keymap.of([
            {
              key: "Mod-f",
              run: () => {
                callbacksRef.current.onOpenFind(false);
                return true;
              },
            },
            {
              key: "Mod-h",
              run: () => {
                callbacksRef.current.onOpenFind(true);
                return true;
              },
            },
            { key: "Alt-ArrowUp", run: moveLineUp },
            { key: "Alt-ArrowDown", run: moveLineDown },
            { key: "Mod-Shift-d", run: copyLineDown },
            { key: "Mod-Shift-k", run: deleteLine },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          c.theme.of(dyn.theme),
          c.language.of(dyn.language),
          c.wrap.of(dyn.wrap),
          c.lineNumbers.of(dyn.lineNumbers),
          c.invisibles.of(dyn.invisibles),
          c.tabSize.of(dyn.tabSize),
          EditorView.domEventObservers({
            copy: (event, view) => {
              // Only report copy when focus/selection is inside the editor and clipboardData is available
              const selObj = window.getSelection();
              if (
                !event.clipboardData ||
                !selObj ||
                !selObj.anchorNode ||
                !view.contentDOM.contains(selObj.anchorNode)
              ) {
                return;
              }
              const doc = view.state.doc;
              const nonEmpty = view.state.selection.ranges.filter((r) => !r.empty);
              if (nonEmpty.length > 0) {
                let totalLines = 0;
                let lastLine = -1;
                let rawChars = 0;
                for (const r of nonEmpty) {
                  rawChars += r.to - r.from;
                  const startLine = doc.lineAt(r.from).number;
                  const endLine = doc.lineAt(r.to).number;
                  if (endLine > startLine) {
                    const effectiveStart = Math.max(startLine, lastLine + 1);
                    if (endLine >= effectiveStart) {
                      totalLines += endLine - effectiveStart + 1;
                    }
                    lastLine = Math.max(lastLine, endLine);
                  } else if (startLine > lastLine) {
                    totalLines += 1;
                    lastLine = startLine;
                  }
                }
                if (totalLines > 1) {
                  callbacksRef.current.onEditorAction?.(
                    FEEDBACK_PRESETS.copyLines(totalLines)
                  );
                } else if (rawChars <= 100_000) {
                  let graphemes = 0;
                  for (const r of nonEmpty) {
                    graphemes += countGraphemes(doc.sliceString(r.from, r.to));
                  }
                  if (graphemes > 0) {
                    callbacksRef.current.onEditorAction?.(
                      FEEDBACK_PRESETS.copyChars(graphemes)
                    );
                  }
                } else {
                  callbacksRef.current.onEditorAction?.(
                    FEEDBACK_PRESETS.copyPlain()
                  );
                }
                return;
              }

              // Empty selection: CodeMirror performs line-wise copy on current line(s)
              let lineCount = 0;
              let hasNonEmptyLine = false;
              let lastLine = -1;
              for (const r of view.state.selection.ranges) {
                const line = doc.lineAt(r.from);
                if (line.number > lastLine) {
                  lastLine = line.number;
                  lineCount++;
                  if (line.length > 0) hasNonEmptyLine = true;
                }
              }
              if (lineCount > 1) {
                callbacksRef.current.onEditorAction?.(
                  FEEDBACK_PRESETS.copyLines(lineCount)
                );
              } else if (hasNonEmptyLine) {
                callbacksRef.current.onEditorAction?.(
                  FEEDBACK_PRESETS.copyPlain()
                );
              }
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const currentId = activeTabIdRef.current;
              callbacksRef.current.onDirtyMark(currentId);
              if (pendingSyncRef.current) {
                window.clearTimeout(pendingSyncRef.current.timer);
              }
              const timer = window.setTimeout(() => {
                pendingSyncRef.current = null;
                if (activeTabIdRef.current === currentId && viewRef.current) {
                  callbacksRef.current.onContentChange(
                    currentId,
                    viewRef.current.state.doc.toString()
                  );
                }
              }, 200);
              pendingSyncRef.current = { tabId: currentId, timer };

              // Emit transient feedback strictly from committed CodeMirror transactions
              for (const tr of update.transactions) {
                if (!tr.docChanged) continue;
                if (tr.isUserEvent("undo")) {
                  callbacksRef.current.onEditorAction?.(FEEDBACK_PRESETS.undo());
                  break;
                }
                if (tr.isUserEvent("redo")) {
                  callbacksRef.current.onEditorAction?.(FEEDBACK_PRESETS.redo());
                  break;
                }
                if (tr.isUserEvent("delete.cut")) {
                  const startDoc = update.startState.doc;
                  let lineCount = 0;
                  let lastLine = -1;
                  let rawLen = 0;
                  let isLinewise = false;
                  const cutSlices: [number, number][] = [];
                  tr.changes.iterChanges((fromA, toA) => {
                    if (toA <= fromA) return;
                    rawLen += toA - fromA;
                    cutSlices.push([fromA, toA]);
                    const startLine = startDoc.lineAt(fromA);
                    const endPos = Math.max(fromA, toA - 1);
                    const endLine = startDoc.lineAt(endPos);
                    if (
                      fromA === startLine.from &&
                      (toA === endLine.to + 1 ||
                        (endLine.number === startDoc.lines && toA === endLine.to))
                    ) {
                      isLinewise = true;
                    }
                    const effectiveStart = Math.max(startLine.number, lastLine + 1);
                    if (endLine.number >= effectiveStart) {
                      lineCount += endLine.number - effectiveStart + 1;
                    }
                    lastLine = Math.max(lastLine, endLine.number);
                  });
                  if (rawLen > 0) {
                    if (isLinewise || lineCount > 1) {
                      callbacksRef.current.onEditorAction?.(
                        FEEDBACK_PRESETS.cutLines(Math.max(1, lineCount))
                      );
                    } else if (rawLen <= 100_000) {
                      let graphemes = 0;
                      for (const [f, t] of cutSlices) {
                        graphemes += countGraphemes(startDoc.sliceString(f, t));
                      }
                      if (graphemes > 0) {
                        callbacksRef.current.onEditorAction?.(
                          FEEDBACK_PRESETS.cutChars(graphemes)
                        );
                      }
                    } else {
                      callbacksRef.current.onEditorAction?.(
                        FEEDBACK_PRESETS.cutLines(1)
                      );
                    }
                  }
                  break;
                }
                if (tr.isUserEvent("input.paste")) {
                  // Single-line paste is silent by design; multi-line paste reports line count
                  let maxPastedLines = 0;
                  tr.changes.iterChanges((_fA, _tA, _fB, _tB, inserted) => {
                    if (inserted.lines > maxPastedLines) {
                      maxPastedLines = inserted.lines;
                    }
                  });
                  if (maxPastedLines > 1) {
                    callbacksRef.current.onEditorAction?.(
                      FEEDBACK_PRESETS.pasteLines(maxPastedLines)
                    );
                  }
                  break;
                }
              }
            }
            if (update.selectionSet || update.docChanged) {
              callbacksRef.current.onCursorChange(extractCursorInfo(update.state));
            }
            if (
              update.docChanged ||
              update.selectionSet ||
              update.viewportChanged ||
              update.geometryChanged
            ) {
              callbacksRef.current.onViewportLayoutChange?.();
            }
          }),
        ],
      });
    };

    useImperativeHandle(ref, () => ({
      focus: () => {
        viewRef.current?.focus();
      },
      getView: () => viewRef.current,
      evictTabState: (tabId: string) => {
        closedTabIdsRef.current.add(tabId);
        cacheRef.current.delete(tabId);
        if (pendingSyncRef.current?.tabId === tabId) {
          window.clearTimeout(pendingSyncRef.current.timer);
          pendingSyncRef.current = null;
        }
      },
      flushPendingContent: () => flushRef.current(),
      getActiveContent: () => viewRef.current?.state.doc.toString() ?? null,
    }));

    useEffect(() => {
      if (!containerRef.current) return;
      const initialState = createTabState(tab, preferences, isDark);
      const view = new EditorView({
        state: initialState,
        parent: containerRef.current,
      });
      viewRef.current = view;
      activeTabIdRef.current = tab.id;
      cacheRef.current.set(tab.id, {
        state: initialState,
        scrollTop: 0,
        scrollLeft: 0,
        externalVersion: tab.externalVersion,
        docChars: initialState.doc.length,
      });
      onCursorChange(extractCursorInfo(initialState));
      view.focus();

      const handleScroll = () => {
        callbacksRef.current.onViewportLayoutChange?.();
      };
      view.scrollDOM.addEventListener("scroll", handleScroll, { passive: true });

      return () => {
        view.scrollDOM.removeEventListener("scroll", handleScroll);
        if (pendingSyncRef.current) {
          window.clearTimeout(pendingSyncRef.current.timer);
          pendingSyncRef.current = null;
        }
        cacheRef.current.clear();
        closedTabIdsRef.current.clear();
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;

      flushRef.current();

      const prevId = activeTabIdRef.current;
      if (prevId !== tab.id) {
        if (!closedTabIdsRef.current.has(prevId)) {
          const existingPrev = cacheRef.current.get(prevId);
          cacheRef.current.delete(prevId);
          const prevChars = view.state.doc.length;
          // Skip caching CodeMirror EditorState trees for very large inactive files;
          // raw content remains safely in React DocumentTab state so no unsaved edits are lost.
          if (prevChars <= MAX_SINGLE_CACHE_CHARS) {
            cacheRef.current.set(prevId, {
              state: view.state,
              scrollTop: view.scrollDOM.scrollTop,
              scrollLeft: view.scrollDOM.scrollLeft,
              externalVersion: existingPrev?.externalVersion ?? 0,
              docChars: prevChars,
            });
          }
        }
        closedTabIdsRef.current.delete(tab.id);
        activeTabIdRef.current = tab.id;

        const cached = cacheRef.current.get(tab.id);
        if (cached && cached.externalVersion === tab.externalVersion) {
          // Strict LRU promotion: move hit entry to most-recently-used position
          cacheRef.current.delete(tab.id);
          cacheRef.current.set(tab.id, cached);
          view.setState(cached.state);
          requestAnimationFrame(() => {
            if (viewRef.current && activeTabIdRef.current === tab.id) {
              viewRef.current.scrollDOM.scrollTop = cached.scrollTop;
              viewRef.current.scrollDOM.scrollLeft = cached.scrollLeft;
            }
          });
        } else {
          const fresh = createTabState(tab, preferences, isDark);
          cacheRef.current.delete(tab.id);
          cacheRef.current.set(tab.id, {
            state: fresh,
            scrollTop: 0,
            scrollLeft: 0,
            externalVersion: tab.externalVersion,
            docChars: fresh.doc.length,
          });
          view.setState(fresh);
        }
        pruneCache(tab.id);
        onCursorChange(extractCursorInfo(view.state));
      } else {
        const cached = cacheRef.current.get(tab.id);
        if (cached && cached.externalVersion !== tab.externalVersion) {
          const fresh = createTabState(tab, preferences, isDark);
          cacheRef.current.delete(tab.id);
          cacheRef.current.set(tab.id, {
            state: fresh,
            scrollTop: 0,
            scrollLeft: 0,
            externalVersion: tab.externalVersion,
            docChars: fresh.doc.length,
          });
          view.setState(fresh);
          pruneCache(tab.id);
          onCursorChange(extractCursorInfo(fresh));
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab.id, tab.externalVersion]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const c = compartmentsRef.current;
      const dyn = getDynamicExtensions(tab, preferences, isDark);
      view.dispatch({
        effects: [
          c.theme.reconfigure(dyn.theme),
          c.language.reconfigure(dyn.language),
          c.wrap.reconfigure(dyn.wrap),
          c.lineNumbers.reconfigure(dyn.lineNumbers),
          c.invisibles.reconfigure(dyn.invisibles),
          c.tabSize.reconfigure(dyn.tabSize),
        ],
      });

      const effectiveSyntax: SyntaxId = tab.isLargeFile ? "plain" : tab.syntax;
      let cancelled = false;
      if (effectiveSyntax !== "plain") {
        loadLanguageExtension(effectiveSyntax).then((langExt) => {
          if (cancelled || !viewRef.current || activeTabIdRef.current !== tab.id) return;
          viewRef.current.dispatch({
            effects: c.language.reconfigure(langExt),
          });
        });
      }
      return () => {
        cancelled = true;
      };
    }, [
      isDark,
      preferences.fontFamily,
      preferences.fontSize,
      preferences.lineHeight,
      preferences.wordWrap,
      preferences.showLineNumbers,
      preferences.showInvisibles,
      preferences.tabSize,
      preferences.zenMode,
      tab.id,
      tab.syntax,
      tab.lineEnding,
      tab.isLargeFile,
    ]);

    return (
      <div
        ref={containerRef}
        className="pear-editor-surface relative h-full w-full overflow-hidden select-text"
      />
    );
  }
);
