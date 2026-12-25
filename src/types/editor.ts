export type LineEnding = "LF" | "CRLF" | "CR";

export type EncodingId =
  | "utf-8"
  | "utf-8-bom"
  | "gb18030"
  | "gbk"
  | "gb2312"
  | "big5"
  | "utf-16le"
  | "utf-16be"
  | "utf-32le"
  | "utf-32be"
  | "shift_jis"
  | "euc-kr"
  | "windows-1252";

export interface EncodingOption {
  id: EncodingId;
  label: string;
  shortLabel: string;
  group: "unicode" | "chinese" | "other";
}

export const ENCODING_OPTIONS: EncodingOption[] = [
  { id: "utf-8", label: "UTF-8", shortLabel: "UTF-8", group: "unicode" },
  { id: "utf-8-bom", label: "UTF-8 (带 BOM)", shortLabel: "UTF-8 BOM", group: "unicode" },
  { id: "utf-16le", label: "UTF-16 LE", shortLabel: "UTF-16 LE", group: "unicode" },
  { id: "utf-16be", label: "UTF-16 BE", shortLabel: "UTF-16 BE", group: "unicode" },
  { id: "utf-32le", label: "UTF-32 LE", shortLabel: "UTF-32 LE", group: "unicode" },
  { id: "utf-32be", label: "UTF-32 BE", shortLabel: "UTF-32 BE", group: "unicode" },
  { id: "gb18030", label: "简体中文 (GB18030)", shortLabel: "GB18030", group: "chinese" },
  { id: "gbk", label: "简体中文 (GBK)", shortLabel: "GBK", group: "chinese" },
  { id: "gb2312", label: "简体中文 (GB2312)", shortLabel: "GB2312", group: "chinese" },
  { id: "big5", label: "繁体中文 (Big5)", shortLabel: "Big5", group: "chinese" },
  { id: "shift_jis", label: "日文 (Shift_JIS)", shortLabel: "Shift_JIS", group: "other" },
  { id: "euc-kr", label: "韩文 (EUC-KR)", shortLabel: "EUC-KR", group: "other" },
  { id: "windows-1252", label: "西欧 (Windows-1252)", shortLabel: "Win-1252", group: "other" },
];

export function getEncodingLabel(id: string): string {
  const found = ENCODING_OPTIONS.find((e) => e.id === id.toLowerCase());
  return found ? found.shortLabel : id.toUpperCase();
}

export type SyntaxId =
  | "plain"
  | "markdown"
  | "json"
  | "yaml"
  | "ini"
  | "toml"
  | "shell"
  | "batch"
  | "xml"
  | "html"
  | "javascript"
  | "typescript"
  | "css"
  | "python"
  | "rust"
  | "cpp"
  | "java"
  | "go"
  | "ruby"
  | "lua"
  | "dockerfile"
  | "diff"
  | "sql";

export type ThemeMode = "system" | "light" | "dark";
export type FontFamilyMode = "mono" | "sans";

export interface EditorPreferences {
  theme: ThemeMode;
  fontFamily: FontFamilyMode;
  fontSize: number;
  lineHeight: number;
  wordWrap: boolean;
  showLineNumbers: boolean;
  showInvisibles: boolean;
  showPathBar: boolean;
  tabSize: number;
  zenMode: boolean;
  trimTrailingWhitespace: boolean;
  ensureFinalNewline: boolean;
  defaultEncoding: EncodingId;
  defaultLineEnding: LineEnding;
  autoCheckUpdates: boolean;
  autoDownloadUpdates: boolean;
}

export interface DocumentTab {
  id: string;
  title: string;
  path: string | null;
  content: string;
  savedContent: string;
  encoding: EncodingId;
  lineEnding: LineEnding;
  savedEncoding: EncodingId;
  savedLineEnding: LineEnding;
  syntax: SyntaxId;
  isDirty: boolean;
  isLargeFile: boolean;
  isReadonly: boolean;
  sizeBytes: number;
  modifiedMs: number | null;
  savedSizeBytes: number;
  savedContentHash: string | null;
  revision: number;
  hadDecodeErrors: boolean;
  hasMixedLineEndings: boolean;
  externalVersion: number;
}

export interface TabSummary {
  id: string;
  title: string;
  path: string | null;
  isDirty: boolean;
}

export interface CursorInfo {
  line: number;
  column: number;
  selectionLength: number;
  selectionWords: number;
  selectedLines: number;
}

export interface DocumentStats {
  lines: number;
  chars: number;
  words: number;
  cjkChars: number;
  latinWords: number;
  isEstimatedChars: boolean;
}

export interface TextFilePayload {
  path: string;
  fileName: string;
  content: string;
  encoding: string;
  lineEnding: string;
  sizeBytes: number;
  modifiedMs: number | null;
  contentHash: string;
  isLargeFile: boolean;
  isReadonly: boolean;
  hadDecodeErrors: boolean;
  hasMixedLineEndings: boolean;
}

export interface SaveFileResult {
  path: string;
  fileName: string;
  bytesWritten: number;
  hadUnmappableChars: boolean;
  unmappableChars: string[];
  actualSavedContent: string | null;
  modifiedMs: number | null;
  contentHash: string;
}

export interface SaveTextFileOptions {
  expectedExists?: boolean;
  expectedModifiedMs?: number | null;
  expectedSizeBytes?: number | null;
  expectedContentHash?: string | null;
  forceOverwrite?: boolean;
  allowUnmappable?: boolean;
}

export interface ExtensionAssocStatus {
  ext: string;
  group: "plain" | "config" | "script" | "web" | "code" | string;
  description: string;
  registered: boolean;
  isDefault: boolean;
  hasUserChoiceLock: boolean;
  currentHandler: string | null;
}

export interface FileAssociationsOverview {
  isWindows: boolean;
  exePath: string;
  hasPerExtIcons: boolean;
  expectedIconsCount: number;
  availableIconsCount: number;
  missingIconsCount: number;
  isAppRegistered: boolean;
  items: ExtensionAssocStatus[];
}

export interface AssocActionResult {
  updatedCount: number;
  directDefaultCount: number;
  needsSystemSettingsCount: number;
  overview: FileAssociationsOverview;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  isRemoteOlder: boolean;
  canAutoDownload: boolean;
  verificationError: string | null;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt: string | null;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  expectedSha256: string | null;
  installKind: "installed" | "portable";
}

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export interface UpdateDownloadResult {
  version: string;
  filePath: string;
  bytesWritten: number;
  sha256: string;
  verifiedChecksum: boolean;
  installKind: "installed" | "portable";
}
