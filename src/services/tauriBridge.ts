import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  confirm as confirmNative,
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import {
  AssocActionResult,
  EncodingId,
  FileAssociationsOverview,
  LineEnding,
  SaveFileResult,
  SaveTextFileOptions,
  TextFilePayload,
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateDownloadResult,
} from "../types/editor";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function confirmDialog(
  message: string,
  options?: { title?: string; okLabel?: string; cancelLabel?: string }
): Promise<boolean> {
  if (!isTauriRuntime()) return window.confirm(message);
  return confirmNative(message, {
    title: options?.title ?? "梨简 PearEdit",
    okLabel: options?.okLabel ?? "确定",
    cancelLabel: options?.cancelLabel ?? "取消",
  });
}

export async function readTextFile(path: string): Promise<TextFilePayload> {
  if (!isTauriRuntime()) {
    throw new Error("当前运行在浏览器预览模式，请通过桌面端读取本地文件路径。");
  }
  return invoke<TextFilePayload>("read_text_file", { path });
}

export async function reopenTextFileWithEncoding(
  path: string,
  encoding: EncodingId
): Promise<TextFilePayload> {
  if (!isTauriRuntime()) {
    throw new Error("当前运行在浏览器预览模式，无法从磁盘重新解释文件编码。");
  }
  return invoke<TextFilePayload>("reopen_text_file_with_encoding", { path, encoding });
}

export async function saveTextFile(
  path: string,
  content: string,
  encoding: EncodingId,
  lineEnding: LineEnding,
  options: SaveTextFileOptions = {}
): Promise<SaveFileResult> {
  if (!isTauriRuntime()) {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split(/[\\/]/).pop() || "untitled.txt";
    a.click();
    URL.revokeObjectURL(url);
    return {
      path,
      fileName: a.download,
      bytesWritten: blob.size,
      hadUnmappableChars: false,
      unmappableChars: [],
      actualSavedContent: null,
      modifiedMs: Date.now(),
      contentHash: "",
    };
  }
  return invoke<SaveFileResult>("save_text_file", {
    path,
    content,
    encoding,
    lineEnding,
    expectedExists: options.expectedExists ?? false,
    expectedModifiedMs: options.expectedModifiedMs ?? null,
    expectedSizeBytes: options.expectedSizeBytes ?? null,
    expectedContentHash: options.expectedContentHash ?? null,
    forceOverwrite: options.forceOverwrite ?? false,
    allowUnmappable: options.allowUnmappable ?? false,
  });
}

export async function getStartupFiles(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<string[]>("get_startup_files");
  } catch {
    return [];
  }
}

export async function syncWindowBackdropTheme(dark: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>("set_window_backdrop_theme", { dark });
  } catch {
    return false;
  }
}

export async function syncDirtyState(dirty: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_dirty_state", { dirty });
  } catch {
    // ignore
  }
}

export async function revealInExplorer(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("reveal_in_explorer", { path });
}

export async function openDirectoryInExplorer(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("open_directory_in_explorer", { path });
}

export async function getFileAssociationsStatus(): Promise<FileAssociationsOverview> {
  if (!isTauriRuntime()) {
    return {
      isWindows: false,
      exePath: "",
      hasPerExtIcons: false,
      expectedIconsCount: 65,
      availableIconsCount: 0,
      missingIconsCount: 65,
      isAppRegistered: false,
      items: [],
    };
  }
  return invoke<FileAssociationsOverview>("get_file_associations_status");
}

export async function registerFileAssociations(
  extensions: string[],
  setAsDefault = false
): Promise<AssocActionResult> {
  if (!isTauriRuntime()) {
    throw new Error("仅桌面端支持设置文件默认打开方式。");
  }
  return invoke<AssocActionResult>("register_file_associations", {
    extensions,
    setAsDefault,
  });
}

export async function unregisterFileAssociations(
  extensions: string[]
): Promise<AssocActionResult> {
  if (!isTauriRuntime()) {
    throw new Error("仅桌面端支持取消文件关联。");
  }
  return invoke<AssocActionResult>("unregister_file_associations", { extensions });
}

export async function openWindowsDefaultAppsSettings(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("open_windows_default_apps_settings");
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  if (!isTauriRuntime()) {
    throw new Error("仅桌面端支持检查 GitHub 更新。");
  }
  return invoke<UpdateCheckResult>("check_for_updates");
}

export async function downloadUpdateAsset(): Promise<UpdateDownloadResult> {
  if (!isTauriRuntime()) {
    throw new Error("仅桌面端支持下载更新。");
  }
  return invoke<UpdateDownloadResult>("download_update");
}

export async function applyDownloadedUpdate(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("apply_downloaded_update");
}

export async function openReleasePage(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_release_page", { url });
}

export async function subscribeUpdateDownloadProgress(
  handler: (progress: UpdateDownloadProgress) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<UpdateDownloadProgress>("update-download-progress", (event) => {
    handler(event.payload);
  });
}

export async function copyTextToClipboard(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export async function pickOpenFilePaths(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    multiple: true,
    directory: false,
    title: "打开文本文档",
    filters: [
      {
        name: "文本文档",
        extensions: [
          "txt",
          "md",
          "log",
          "json",
          "yaml",
          "yml",
          "ini",
          "conf",
          "cfg",
          "toml",
          "xml",
          "html",
          "css",
          "js",
          "ts",
          "tsx",
          "py",
          "rs",
          "c",
          "cpp",
          "h",
          "java",
          "go",
          "rb",
          "lua",
          "sh",
          "ps1",
          "bat",
          "sql",
          "diff",
          "patch",
          "csv",
        ],
      },
      { name: "所有文件", extensions: ["*"] },
    ],
  });

  if (!selected) return null;
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickSaveFilePath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return defaultName.endsWith(".txt") ? defaultName : `${defaultName}.txt`;
  }
  return saveDialog({
    title: "保存文本文档",
    defaultPath: defaultName,
    filters: [
      { name: "纯文本", extensions: ["txt"] },
      { name: "Markdown", extensions: ["md"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const win = getCurrentWindow();
  await win.toggleMaximize();
  return win.isMaximized();
}

export async function getIsWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return getCurrentWindow().isMaximized();
}

export async function setWindowFullscreen(fullscreen: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setFullscreen(fullscreen);
  } catch {
    // ignore
  }
}

export async function destroyAppWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().destroy();
}

export async function setNativeWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch {
    // ignore
  }
}

export async function subscribeOpenFilesEvent(
  handler: (paths: string[]) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<string[]>("open-files", (event) => {
    if (Array.isArray(event.payload) && event.payload.length > 0) {
      handler(event.payload);
    }
  });
}

export async function subscribeCloseRequestedEvent(
  handler: () => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen("close-requested", () => handler());
}

export async function subscribeWindowResized(
  handler: (isMaximized: boolean) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  const win = getCurrentWindow();
  return win.onResized(async () => {
    try {
      handler(await win.isMaximized());
    } catch {
      // ignore
    }
  });
}

export async function subscribeDragDrop(handlers: {
  onHover: (hovering: boolean) => void;
  onDrop: (paths: string[]) => void;
}): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  const win = getCurrentWindow();
  return win.onDragDropEvent((event) => {
    if (event.payload.type === "over" || event.payload.type === "enter") {
      handlers.onHover(true);
    } else if (event.payload.type === "drop") {
      handlers.onHover(false);
      if (event.payload.paths.length > 0) {
        handlers.onDrop(event.payload.paths);
      }
    } else {
      handlers.onHover(false);
    }
  });
}

export async function subscribeWindowCloseRequested(
  handler: () => boolean | Promise<boolean>
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  const win = getCurrentWindow();
  return win.onCloseRequested(async (event) => {
    const allowClose = await handler();
    if (!allowClose) {
      event.preventDefault();
    }
  });
}
