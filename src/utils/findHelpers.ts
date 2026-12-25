import type { Text } from "@codemirror/state";
import type { SearchQuery } from "@codemirror/search";
import { countGraphemes } from "./stats.ts";

export const MAX_SCAN_COUNT = 9999;
export const PREVIEW_PAGE_SIZE = 200;

export interface LineHit {
  from: number;
  to: number;
  col: number; // 1-based grapheme column (matches StatusBar)
  startInLine: number;
  endInLine: number;
}

export interface LineMatchGroup {
  line: number;
  lineText: string;
  hits: LineHit[];
}

export interface MatchScanSummary {
  current: number;
  total: number;
  totalLines: number;
  cappedAtMax: boolean;
  isLargeSkip: boolean;
}

export interface ScanMatchesResult {
  summary: MatchScanSummary;
  lineGroups: LineMatchGroup[];
  shownHitsCount: number;
}

/**
 * Compute 1-based display column matching StatusBar:
 * uses Unicode grapheme clusters for normal lines (<= 10,000 chars) and UTF-16 offset fallback on huge lines.
 */
export function computeDisplayColumn(lineText: string, startInLine: number): number {
  if (startInLine <= 0) return 1;
  if (lineText.length <= 10_000) {
    return countGraphemes(lineText.slice(0, startInLine)) + 1;
  }
  return startInLine + 1;
}

/**
 * Scan precise matches using CodeMirror's SearchQuery cursor.
 * Skips NFKD non-precise partial-character matches (e.g. searching "e" inside "é")
 * so count, preview, navigation, and replaceAll/replaceNext are 100% consistent.
 */
export function scanPreciseMatches(
  doc: Text,
  query: SearchQuery,
  selFrom: number,
  selTo: number,
  previewLimit: number
): ScanMatchesResult {
  if (!query.search || !query.valid) {
    return {
      summary: {
        current: 0,
        total: 0,
        totalLines: 0,
        cappedAtMax: false,
        isLargeSkip: false,
      },
      lineGroups: [],
      shownHitsCount: 0,
    };
  }

  if (query.regexp && doc.length > 2_000_000) {
    return {
      summary: {
        current: 0,
        total: -1,
        totalLines: 0,
        cappedAtMax: false,
        isLargeSkip: true,
      },
      lineGroups: [],
      shownHitsCount: 0,
    };
  }

  const cursor = query.getCursor(doc);
  let total = 0;
  let current = 0;
  let cappedAtMax = false;
  let collectedHits = 0;
  let lastLineNo = -1;
  let totalLines = 0;
  const groups: LineMatchGroup[] = [];
  let currentGroup: LineMatchGroup | null = null;

  let step = cursor.next();
  while (!step.done) {
    const val = step.value as { from: number; to: number; precise?: boolean };
    if (val.precise === false) {
      step = cursor.next();
      continue;
    }

    if (total >= MAX_SCAN_COUNT) {
      cappedAtMax = true;
      break;
    }
    total++;
    const { from, to } = val;
    if (from === selFrom && to === selTo) {
      current = total;
    } else if (current === 0 && to <= selFrom) {
      current = total;
    }

    const line = doc.lineAt(from);
    if (line.number !== lastLineNo) {
      totalLines++;
      lastLineNo = line.number;
    }

    if (collectedHits < previewLimit) {
      collectedHits++;
      const startInLine = from - line.from;
      const hit: LineHit = {
        from,
        to,
        col: computeDisplayColumn(line.text, startInLine),
        startInLine,
        endInLine: Math.min(to - line.from, line.text.length),
      };
      if (currentGroup && currentGroup.line === line.number) {
        currentGroup.hits.push(hit);
      } else {
        currentGroup = {
          line: line.number,
          lineText: line.text,
          hits: [hit],
        };
        groups.push(currentGroup);
      }
    }

    step = cursor.next();
  }

  return {
    summary: {
      current,
      total,
      totalLines,
      cappedAtMax,
      isLargeSkip: false,
    },
    lineGroups: groups,
    shownHitsCount: collectedHits,
  };
}

/**
 * Count exact replaceable matches across the full document (matching CodeMirror's `replaceAll`
 * semantics where only `precise !== false` matches are replaced).
 */
export function countExactReplaceableMatches(doc: Text, query: SearchQuery): number {
  if (!query.search || !query.valid) return 0;
  let count = 0;
  const cursor = query.getCursor(doc);
  let step = cursor.next();
  while (!step.done) {
    const val = step.value as { precise?: boolean };
    if (val.precise !== false) {
      count++;
    }
    step = cursor.next();
  }
  return count;
}

/**
 * Determine whether the preview list still has unloaded matches within the scanned set.
 * Decoupled from `cappedAtMax` so reaching 9,999 loaded hits never leaves an inert "Load more" button.
 */
export function hasMorePreviewHits(
  shownHitsCount: number,
  summary: MatchScanSummary
): boolean {
  return !summary.isLargeSkip && shownHitsCount < summary.total;
}
