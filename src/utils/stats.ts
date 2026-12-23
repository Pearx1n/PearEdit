import { DocumentStats } from "../types/editor";

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function countGraphemes(text: string): number {
  if (!text) return 0;
  if (!graphemeSegmenter) return [...text].length;
  let n = 0;
  for (const _ of graphemeSegmenter.segment(text)) {
    n++;
  }
  return n;
}

/**
 * Counts lines, grapheme-aware characters, and CJK-aware words (each CJK ideograph
 * counts as 1 word; contiguous Latin/digit tokens count as 1 word).
 */
export function computeDocumentStats(text: string, isLargeFile = false): DocumentStats {
  if (!text) {
    return { lines: 1, chars: 0, words: 0 };
  }

  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
    }
  }

  if (isLargeFile || text.length > 2_000_000) {
    return { lines, chars: text.length, words: -1 };
  }

  const chars = countGraphemes(text);
  const cjkMatches = text.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g);
  const latinMatches = text.match(/[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*/g);
  const words = (cjkMatches ? cjkMatches.length : 0) + (latinMatches ? latinMatches.length : 0);

  return { lines, chars, words };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
