mod file_assoc;
mod file_io;
pub mod job;
mod updater;

use file_assoc::{AssocActionResult, FileAssociationsOverview};
use file_io::{SaveFileResult, SaveOptions, TextFilePayload};
use updater::{UpdateCheckResult, UpdateDownloadResult, UpdaterState};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

struct StartupFiles(Mutex<Vec<String>>);
struct DirtyState(AtomicBool);
struct FrontendReady(AtomicBool);

/// Resolve CLI file paths against the *launching* process's working directory.
/// Uses OsString so non-UTF-8 paths never panic under `panic = "abort"`.
fn collect_file_args<I: IntoIterator<Item = OsString>>(args: I, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.to_string_lossy().starts_with('-'))
        .filter_map(|arg| {
            let raw = PathBuf::from(&arg);
            let abs = if raw.is_absolute() { raw } else { cwd.join(raw) };
            if abs.is_file() {
                let resolved = abs.canonicalize().unwrap_or(abs);
                Some(file_io::strip_win_verbatim_prefix(&resolved))
            } else {
                None
            }
        })
        .collect()
}

#[cfg(target_os = "windows")]
fn registry_string_hklm(subkey: &str, value: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
        REG_VALUE_TYPE,
    };
    let subkey_w: Vec<u16> = subkey.encode_utf16().chain([0]).collect();
    let value_w: Vec<u16> = value.encode_utf16().chain([0]).collect();
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey_w.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
        .0 != 0
        {
            return None;
        }
        let mut buf = [0u16; 64];
        let mut len = (buf.len() * 2) as u32;
        let mut ty = REG_VALUE_TYPE::default();
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR(value_w.as_ptr()),
            None,
            Some(&mut ty),
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut len),
        )
        .0 == 0;
        let _ = RegCloseKey(hkey);
        if !ok {
            return None;
        }
        let chars = (len as usize / 2).saturating_sub(1);
        Some(String::from_utf16_lossy(&buf[..chars.min(buf.len())]))
    }
}

#[cfg(target_os = "windows")]
fn is_windows_11_or_newer() -> bool {
    registry_string_hklm(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
        "CurrentBuildNumber",
    )
    .and_then(|s| s.trim().parse::<u32>().ok())
    .map(|build| build >= 22000)
    .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn system_prefers_dark() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        REG_VALUE_TYPE,
    };
    let subkey: Vec<u16> = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        .encode_utf16()
        .chain([0])
        .collect();
    let value: Vec<u16> = "AppsUseLightTheme".encode_utf16().chain([0]).collect();
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
        .0 != 0
        {
            return false;
        }
        let mut data: u32 = 1;
        let mut len = 4u32;
        let mut ty = REG_VALUE_TYPE::default();
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR(value.as_ptr()),
            None,
            Some(&mut ty),
            Some(&mut data as *mut u32 as *mut u8),
            Some(&mut len),
        )
        .0 == 0;
        let _ = RegCloseKey(hkey);
        ok && data == 0
    }
}

#[cfg(not(target_os = "windows"))]
fn system_prefers_dark() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn apply_native_backdrop(window: &tauri::WebviewWindow, is_dark: bool) -> bool {
    if !is_windows_11_or_newer() {
        return false;
    }
    match window_vibrancy::apply_mica(window, Some(is_dark)) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("[PearEdit] apply_mica failed: {e}");
            false
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_native_backdrop(_window: &tauri::WebviewWindow, _is_dark: bool) -> bool {
    false
}

#[tauri::command]
fn read_text_file(path: String) -> Result<TextFilePayload, String> {
    file_io::read_file_auto(&path)
}

#[tauri::command]
fn reopen_text_file_with_encoding(path: String, encoding: String) -> Result<TextFilePayload, String> {
    file_io::read_file_with_encoding(&path, &encoding)
}

#[tauri::command]
fn save_text_file(
    path: String,
    content: String,
    encoding: String,
    line_ending: String,
    expected_exists: bool,
    expected_modified_ms: Option<u64>,
    expected_size_bytes: Option<u64>,
    expected_content_hash: Option<String>,
    force_overwrite: bool,
    allow_unmappable: bool,
) -> Result<SaveFileResult, String> {
    let options = SaveOptions {
        expected_exists,
        expected_modified_ms,
        expected_size_bytes,
        expected_content_hash,
        force_overwrite,
        allow_unmappable,
    };
    file_io::write_file_encoded(&path, &content, &encoding, &line_ending, &options)
}

#[tauri::command]
fn get_startup_files(
    state: State<'_, StartupFiles>,
    ready: State<'_, FrontendReady>,
) -> Vec<String> {
    ready.0.store(true, Ordering::SeqCst);
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *guard)
}

#[tauri::command]
fn set_window_backdrop_theme(window: tauri::WebviewWindow, dark: bool) -> bool {
    apply_native_backdrop(&window, dark)
}

#[tauri::command]
fn set_dirty_state(state: State<'_, DirtyState>, dirty: bool) {
    state.0.store(dirty, Ordering::SeqCst);
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let sanitized = path.replace('"', "");
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{sanitized}\""))
            .spawn()
            .map_err(|e| format!("无法打开资源管理器: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("仅 Windows 支持在资源管理器中显示".to_string())
    }
}

#[tauri::command]
fn open_directory_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let dir = Path::new(&path);
        if !dir.is_dir() {
            return Err(format!("目录不存在: {path}"));
        }
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("无法打开目录: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("仅 Windows 支持打开目录".to_string())
    }
}

#[tauri::command]
fn get_file_associations_status() -> Result<FileAssociationsOverview, String> {
    file_assoc::get_overview()
}

#[tauri::command]
fn register_file_associations(
    extensions: Vec<String>,
    set_as_default: Option<bool>,
) -> Result<AssocActionResult, String> {
    file_assoc::register_extensions(extensions, set_as_default.unwrap_or(false))
}

#[tauri::command]
fn unregister_file_associations(extensions: Vec<String>) -> Result<AssocActionResult, String> {
    file_assoc::unregister_extensions(extensions)
}

#[tauri::command]
fn open_windows_default_apps_settings() -> Result<(), String> {
    file_assoc::open_system_default_apps()
}

#[tauri::command]
async fn check_for_updates(
    updater_state: State<'_, UpdaterState>,
) -> Result<UpdateCheckResult, String> {
    let (result, verified_record) =
        tauri::async_runtime::spawn_blocking(updater::check_latest_release)
            .await
            .map_err(|e| format!("检查更新任务异常: {e}"))??;
    let mut guard = updater_state.0.lock().unwrap_or_else(|e| e.into_inner());
    *guard = verified_record;
    Ok(result)
}

#[tauri::command]
async fn download_update(
    app: tauri::AppHandle,
    updater_state: State<'_, UpdaterState>,
) -> Result<UpdateDownloadResult, String> {
    let record = {
        let guard = updater_state.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone().ok_or_else(|| {
            "当前没有通过 SHA-256 校验基线验证的可用更新，请先检查更新或前往 GitHub Release 页面手动下载"
                .to_string()
        })?
    };

    let (result, downloaded_path) =
        tauri::async_runtime::spawn_blocking(move || updater::download_verified_release(&app, &record))
            .await
            .map_err(|e| format!("下载更新任务异常: {e}"))??;

    {
        let mut guard = updater_state.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut current) = *guard {
            if current.version == result.version
                && current.expected_sha256.eq_ignore_ascii_case(&result.sha256)
            {
                current.downloaded_path = Some(downloaded_path);
            }
        }
    }

    Ok(result)
}

#[tauri::command]
fn apply_downloaded_update(updater_state: State<'_, UpdaterState>) -> Result<(), String> {
    let record = {
        let guard = updater_state.0.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .clone()
            .ok_or_else(|| "尚未下载通过校验的更新包，无法安装".to_string())?
    };
    updater::apply_verified_update(&record)
}

#[tauri::command]
fn open_release_page(url: String) -> Result<(), String> {
    updater::open_release_page(&url)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let initial_files = collect_file_args(std::env::args_os(), &cwd);

    tauri::Builder::default()
        .manage(StartupFiles(Mutex::new(initial_files)))
        .manage(DirtyState(AtomicBool::new(false)))
        .manage(FrontendReady(AtomicBool::new(false)))
        .manage(UpdaterState::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let cwd_path = PathBuf::from(&cwd);
            let files = collect_file_args(argv.into_iter().map(OsString::from), &cwd_path);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                if !files.is_empty() {
                    let is_ready = app.state::<FrontendReady>().0.load(Ordering::SeqCst);
                    if is_ready {
                        let _ = window.emit("open-files", files);
                    } else {
                        let startup_state = app.state::<StartupFiles>();
                        let mut guard = startup_state
                            .0
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        guard.extend(files);
                    }
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = apply_native_backdrop(&window, system_prefers_dark());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            reopen_text_file_with_encoding,
            save_text_file,
            get_startup_files,
            set_window_backdrop_theme,
            set_dirty_state,
            reveal_in_explorer,
            open_directory_in_explorer,
            get_file_associations_status,
            register_file_associations,
            unregister_file_associations,
            open_windows_default_apps_settings,
            check_for_updates,
            download_update,
            apply_downloaded_update,
            open_release_page,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let dirty = window.state::<DirtyState>().0.load(Ordering::SeqCst);
                if dirty {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running PearEdit");
}
