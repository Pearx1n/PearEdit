import type { DocumentStats, EncodingId, LineEnding } from "../types/editor";

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const utf8Encoder = new TextEncoder();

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
 * Counts lines, grapheme-aware characters, and CJK+Latin word units.
 * For large documents (>2,000,000 UTF-16 code units or large-file mode),
 * falls back to UTF-16 code-unit length and sets `isEstimatedChars = true`.
 */
export function computeDocumentStats(text: string, isLargeFile = false): DocumentStats {
  if (!text) {
    return {
      lines: 1,
      chars: 0,
      words: 0,
      cjkChars: 0,
      latinWords: 0,
      isEstimatedChars: false,
    };
  }

  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines++;
    }
  }

  if (isLargeFile || text.length > 2_000_000) {
    return {
      lines,
      chars: text.length,
      words: -1,
      cjkChars: 0,
      latinWords: 0,
      isEstimatedChars: true,
    };
  }

  const chars = countGraphemes(text);
  const cjkMatches = text.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g);
  const latinMatches = text.match(/[A-Za-z0-9_]+(?:['’-][A-Za-z0-9_]+)*/g);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const latinWords = latinMatches ? latinMatches.length : 0;

  return {
    lines,
    chars,
    words: cjkChars + latinWords,
    cjkChars,
    latinWords,
    isEstimatedChars: false,
  };
}

/**
 * Estimate (exact for UTF-8/UTF-8-BOM/UTF-16/UTF-32, accurate estimate for legacy CJK encodings)
 * the on-disk byte size of LF-normalized editor content when written with the target
 * character encoding, BOM, and line-ending format.
 */
export function estimateEncodedBytes(
  lfContent: string,
  encoding: EncodingId,
  lineEnding: LineEnding
): number {
  let lineBreaks = 0;
  for (let i = 0; i < lfContent.length; i++) {
    if (lfContent.charCodeAt(i) === 10) lineBreaks++;
  }
  const extraCrCount = lineEnding === "CRLF" ? lineBreaks : 0;

  switch (encoding) {
    case "utf-8":
      return utf8Encoder.encode(lfContent).length + extraCrCount;
    case "utf-8-bom":
      return 3 + utf8Encoder.encode(lfContent).length + extraCrCount;
    case "utf-16le":
    case "utf-16be":
      // 2-byte BOM + 2 bytes per UTF-16 code unit
      return 2 + (lfContent.length + extraCrCount) * 2;
    case "utf-32le":
    case "utf-32be": {
      // 4-byte BOM + 4 bytes per Unicode scalar value
      let codePoints = 0;
      for (let i = 0; i < lfContent.length; i++) {
        const code = lfContent.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < lfContent.length) {
          const next = lfContent.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) i++;
        }
        codePoints++;
      }
      return 4 + (codePoints + extraCrCount) * 4;
    }
    case "windows-1252":
      return lfContent.length + extraCrCount;
    case "gb18030":
    case "gb2312":
    case "gbk":
    case "big5":
    case "shift_jis":
    case "euc-kr": {
      let bytes = extraCrCount;
      for (let i = 0; i < lfContent.length; i++) {
        const code = lfContent.charCodeAt(i);
        if (code < 0x80) {
          bytes += 1;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < lfContent.length) {
          const next = lfContent.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            i++;
            bytes += encoding === "gb18030" || encoding === "gb2312" ? 4 : 2;
          } else {
            bytes += 2;
          }
        } else {
          bytes += 2;
        }
      }
      return bytes;
    }
    default:
      return utf8Encoder.encode(lfContent).length + extraCrCount;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
