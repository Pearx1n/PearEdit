use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, Copy)]
pub struct ExtensionSpec {
    pub ext: &'static str,
    pub group: &'static str,
    pub description: &'static str,
}

/// Complete allowlist of all 63 extensions supported by PearEdit syntax modes & B-edition icons.
pub const SUPPORTED_EXTENSIONS: &[ExtensionSpec] = &[
    // 常用文本与笔记 (8)
    ExtensionSpec { ext: "txt", group: "plain", description: "纯文本文档" },
    ExtensionSpec { ext: "text", group: "plain", description: "纯文本文档" },
    ExtensionSpec { ext: "log", group: "plain", description: "日志文件" },
    ExtensionSpec { ext: "out", group: "plain", description: "输出日志" },
    ExtensionSpec { ext: "csv", group: "plain", description: "CSV 表格文本" },
    ExtensionSpec { ext: "md", group: "plain", description: "Markdown 文档" },
    ExtensionSpec { ext: "markdown", group: "plain", description: "Markdown 文档" },
    ExtensionSpec { ext: "mdx", group: "plain", description: "MDX 文档" },
    // 配置文件与数据 (12)
    ExtensionSpec { ext: "json", group: "config", description: "JSON 数据" },
    ExtensionSpec { ext: "jsonc", group: "config", description: "带注释 JSON" },
    ExtensionSpec { ext: "jsonl", group: "config", description: "JSON Lines" },
    ExtensionSpec { ext: "yml", group: "config", description: "YAML 配置" },
    ExtensionSpec { ext: "yaml", group: "config", description: "YAML 配置" },
    ExtensionSpec { ext: "ini", group: "config", description: "INI 配置" },
    ExtensionSpec { ext: "conf", group: "config", description: "配置文件" },
    ExtensionSpec { ext: "cfg", group: "config", description: "配置文件" },
    ExtensionSpec { ext: "properties", group: "config", description: "Properties 配置" },
    ExtensionSpec { ext: "env", group: "config", description: "环境变量文件" },
    ExtensionSpec { ext: "toml", group: "config", description: "TOML 配置" },
    ExtensionSpec { ext: "xml", group: "config", description: "XML 文档" },
    // 脚本与终端 (11)
    ExtensionSpec { ext: "sh", group: "script", description: "Shell 脚本" },
    ExtensionSpec { ext: "bash", group: "script", description: "Bash 脚本" },
    ExtensionSpec { ext: "zsh", group: "script", description: "Zsh 脚本" },
    ExtensionSpec { ext: "fish", group: "script", description: "Fish 脚本" },
    ExtensionSpec { ext: "ps1", group: "script", description: "PowerShell 脚本" },
    ExtensionSpec { ext: "bat", group: "script", description: "Windows 批处理" },
    ExtensionSpec { ext: "cmd", group: "script", description: "Windows 命令脚本" },
    ExtensionSpec { ext: "dockerfile", group: "script", description: "Dockerfile" },
    ExtensionSpec { ext: "diff", group: "script", description: "Diff 差异文件" },
    ExtensionSpec { ext: "patch", group: "script", description: "Patch 补丁文件" },
    ExtensionSpec { ext: "sql", group: "script", description: "SQL 脚本" },
    // 前端与网页 (16)
    ExtensionSpec { ext: "html", group: "web", description: "HTML 网页" },
    ExtensionSpec { ext: "htm", group: "web", description: "HTML 网页" },
    ExtensionSpec { ext: "css", group: "web", description: "CSS 样式表" },
    ExtensionSpec { ext: "scss", group: "web", description: "SCSS 样式表" },
    ExtensionSpec { ext: "less", group: "web", description: "Less 样式表" },
    ExtensionSpec { ext: "js", group: "web", description: "JavaScript" },
    ExtensionSpec { ext: "jsx", group: "web", description: "JSX 脚本" },
    ExtensionSpec { ext: "mjs", group: "web", description: "ES Module" },
    ExtensionSpec { ext: "cjs", group: "web", description: "CommonJS 模块" },
    ExtensionSpec { ext: "ts", group: "web", description: "TypeScript" },
    ExtensionSpec { ext: "tsx", group: "web", description: "TSX 脚本" },
    ExtensionSpec { ext: "mts", group: "web", description: "TypeScript 模块" },
    ExtensionSpec { ext: "svg", group: "web", description: "SVG 矢量文档" },
    ExtensionSpec { ext: "xaml", group: "web", description: "XAML 界面文档" },
    ExtensionSpec { ext: "plist", group: "web", description: "Property List" },
    ExtensionSpec { ext: "csproj", group: "web", description: "C# 项目文件" },
    // 编程语言源码 (16)
    ExtensionSpec { ext: "py", group: "code", description: "Python 源码" },
    ExtensionSpec { ext: "pyw", group: "code", description: "Python 脚本" },
    ExtensionSpec { ext: "rs", group: "code", description: "Rust 源码" },
    ExtensionSpec { ext: "c", group: "code", description: "C 语言源码" },
    ExtensionSpec { ext: "h", group: "code", description: "C/C++ 头文件" },
    ExtensionSpec { ext: "cpp", group: "code", description: "C++ 源码" },
    ExtensionSpec { ext: "cc", group: "code", description: "C++ 源码" },
    ExtensionSpec { ext: "cxx", group: "code", description: "C++ 源码" },
    ExtensionSpec { ext: "hpp", group: "code", description: "C++ 头文件" },
    ExtensionSpec { ext: "cs", group: "code", description: "C# 源码" },
    ExtensionSpec { ext: "java", group: "code", description: "Java 源码" },
    ExtensionSpec { ext: "kt", group: "code", description: "Kotlin 源码" },
    ExtensionSpec { ext: "scala", group: "code", description: "Scala 源码" },
    ExtensionSpec { ext: "go", group: "code", description: "Go 源码" },
    ExtensionSpec { ext: "rb", group: "code", description: "Ruby 源码" },
    ExtensionSpec { ext: "lua", group: "code", description: "Lua 脚本" },
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionAssocStatus {
    pub ext: String,
    pub group: String,
    pub description: String,
    pub registered: bool,
    pub is_default: bool,
    pub has_user_choice_lock: bool,
    pub current_handler: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationsOverview {
    pub is_windows: bool,
    pub exe_path: String,
    pub has_per_ext_icons: bool,
    pub expected_icons_count: usize,
    pub available_icons_count: usize,
    pub missing_icons_count: usize,
    pub is_app_registered: bool,
    pub items: Vec<ExtensionAssocStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssocActionResult {
    pub updated_count: usize,
    pub direct_default_count: usize,
    pub needs_system_settings_count: usize,
    pub overview: FileAssociationsOverview,
}

fn find_spec(ext: &str) -> Option<&'static ExtensionSpec> {
    let clean = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    SUPPORTED_EXTENSIONS.iter().find(|s| s.ext == clean)
}

fn prog_id_for_ext(ext: &str) -> String {
    format!("PearEdit.{ext}")
}

fn is_pearedit_prog_id(prog_id: &str) -> bool {
    let lower = prog_id.trim().to_ascii_lowercase();
    lower.starts_with("pearedit.")
        || lower == "pearedit"
        || lower == "applications\\pearedit.exe"
}

fn current_exe_clean() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径: {e}"))?;
    let clean = crate::file_io::strip_win_verbatim_prefix(&exe);
    Ok(PathBuf::from(clean))
}

fn resolve_icon_value(exe_path: &std::path::Path, ext: &str) -> String {
    if let Some(dir) = exe_path.parent() {
        let per_ext = dir.join("file-icons").join(format!("{ext}.ico"));
        if per_ext.is_file() {
            return format!("\"{}\"", per_ext.to_string_lossy());
        }
        let res_per_ext = dir.join("resources").join("file-icons").join(format!("{ext}.ico"));
        if res_per_ext.is_file() {
            return format!("\"{}\"", res_per_ext.to_string_lossy());
        }
        let fallback = dir.join("file-icon.ico");
        if fallback.is_file() {
            return format!("\"{}\"", fallback.to_string_lossy());
        }
    }
    format!("\"{}\",0", exe_path.to_string_lossy())
}

/// Count how many of the 65 expected per-format icons (63 supported extensions + `makefile` + `file`)
/// actually exist alongside the executable.
fn inspect_bundled_icons(exe_path: &std::path::Path) -> (usize, usize) {
    let expected = SUPPORTED_EXTENSIONS.len() + 2; // 63 extensions + makefile + file = 65
    let Some(dir) = exe_path.parent() else {
        return (expected, 0);
    };

    let candidate_dirs = [dir.join("file-icons"), dir.join("resources").join("file-icons")];
    let Some(icons_dir) = candidate_dirs.into_iter().find(|d| d.is_dir()) else {
        return (expected, 0);
    };

    let mut available = 0usize;
    for spec in SUPPORTED_EXTENSIONS {
        if icons_dir.join(format!("{}.ico", spec.ext)).is_file() {
            available += 1;
        }
    }
    for extra in ["makefile", "file"] {
        if icons_dir.join(format!("{extra}.ico")).is_file() {
            available += 1;
        }
    }
    (expected, available)
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegOpenKeyExW,
        RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, KEY_READ,
        KEY_SET_VALUE, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
    };
    use windows::Win32::UI::Shell::{SHChangeNotify, ShellExecuteW, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn reg_read_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        let subkey_w = to_wide(subkey);
        let value_w = value_name.map(to_wide);
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(root, PCWSTR(subkey_w.as_ptr()), Some(0), KEY_READ, &mut hkey).0 != 0 {
                return None;
            }
            let val_ptr = value_w
                .as_ref()
                .map(|v| PCWSTR(v.as_ptr()))
                .unwrap_or(PCWSTR::null());

            let mut len: u32 = 0;
            let mut ty = REG_VALUE_TYPE::default();
            if RegQueryValueExW(hkey, val_ptr, None, Some(&mut ty), None, Some(&mut len)).0 != 0
                || len == 0
            {
                let _ = RegCloseKey(hkey);
                return None;
            }
            let mut buf = vec![0u16; (len as usize + 1) / 2];
            let ok = RegQueryValueExW(
                hkey,
                val_ptr,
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
            while buf.last() == Some(&0) {
                buf.pop();
            }
            Some(String::from_utf16_lossy(&buf))
        }
    }

    fn reg_write_string(
        root: HKEY,
        subkey: &str,
        value_name: Option<&str>,
        data: &str,
    ) -> Result<(), String> {
        let subkey_w = to_wide(subkey);
        let value_w = value_name.map(to_wide);
        let data_w = to_wide(data);
        let bytes = unsafe {
            std::slice::from_raw_parts(data_w.as_ptr() as *const u8, data_w.len() * 2)
        };
        unsafe {
            let mut hkey = HKEY::default();
            let err = RegCreateKeyExW(
                root,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut hkey,
                None,
            );
            if err.0 != 0 {
                return Err(format!("无法创建注册表项 {subkey} (错误码 {})", err.0));
            }
            let val_ptr = value_w
                .as_ref()
                .map(|v| PCWSTR(v.as_ptr()))
                .unwrap_or(PCWSTR::null());
            let set_err = RegSetValueExW(hkey, val_ptr, Some(0), REG_SZ, Some(bytes));
            let _ = RegCloseKey(hkey);
            if set_err.0 != 0 {
                return Err(format!("无法写入注册表值 {subkey} (错误码 {})", set_err.0));
            }
            Ok(())
        }
    }

    fn reg_delete_value(root: HKEY, subkey: &str, value_name: Option<&str>) {
        let subkey_w = to_wide(subkey);
        let value_w = value_name.map(to_wide);
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(
                root,
                PCWSTR(subkey_w.as_ptr()),
                Some(0),
                KEY_SET_VALUE,
                &mut hkey,
            )
            .0 == 0
            {
                let val_ptr = value_w
                    .as_ref()
                    .map(|v| PCWSTR(v.as_ptr()))
                    .unwrap_or(PCWSTR::null());
                let _ = RegDeleteValueW(hkey, val_ptr);
                let _ = RegCloseKey(hkey);
            }
        }
    }

    fn reg_delete_tree(root: HKEY, subkey: &str) {
        let subkey_w = to_wide(subkey);
        unsafe {
            let _ = RegDeleteTreeW(root, PCWSTR(subkey_w.as_ptr()));
        }
    }

    fn notify_shell_assoc_changed() {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    fn ensure_app_capabilities(exe_path: &std::path::Path) -> Result<(), String> {
        let exe_str = exe_path.to_string_lossy();
        let icon_str = format!("\"{exe_str}\",0");
        let cmd_str = format!("\"{exe_str}\" \"%1\"");

        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\PearEdit\Capabilities",
            Some("ApplicationName"),
            "梨简 PearEdit",
        )?;
        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\PearEdit\Capabilities",
            Some("ApplicationDescription"),
            "极简纯文本编辑器 — 克制、轻盈、专注、原生",
        )?;
        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\PearEdit\Capabilities",
            Some("ApplicationIcon"),
            &icon_str,
        )?;
        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\RegisteredApplications",
            Some("PearEdit"),
            r"Software\PearEdit\Capabilities",
        )?;

        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\Classes\Applications\PearEdit.exe",
            Some("FriendlyAppName"),
            "梨简 PearEdit",
        )?;
        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\Classes\Applications\PearEdit.exe\DefaultIcon",
            None,
            &icon_str,
        )?;
        reg_write_string(
            HKEY_CURRENT_USER,
            r"Software\Classes\Applications\PearEdit.exe\shell\open\command",
            None,
            &cmd_str,
        )?;
        Ok(())
    }

    fn read_user_choice_prog_id(ext: &str) -> Option<String> {
        // Windows 11 24H2+ (build 26100+) writes active defaults under UserChoiceLatest\ProgId
        let latest_key = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{ext}\UserChoiceLatest\ProgId"
        );
        if let Some(prog_id) =
            reg_read_string(HKEY_CURRENT_USER, &latest_key, Some("ProgId"))
                .filter(|s| !s.trim().is_empty())
        {
            return Some(prog_id);
        }

        // Legacy Windows 10 / Windows 11 <=23H2 UserChoice\ProgId
        let legacy_key = format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{ext}\UserChoice"
        );
        reg_read_string(HKEY_CURRENT_USER, &legacy_key, Some("ProgId"))
            .filter(|s| !s.trim().is_empty())
    }

    pub fn get_overview() -> Result<FileAssociationsOverview, String> {
        let exe_path = current_exe_clean()?;
        let (expected_icons_count, available_icons_count) = inspect_bundled_icons(&exe_path);
        let missing_icons_count = expected_icons_count.saturating_sub(available_icons_count);
        let has_icons = available_icons_count == expected_icons_count && expected_icons_count > 0;
        let is_app_registered = reg_read_string(
            HKEY_CURRENT_USER,
            r"Software\RegisteredApplications",
            Some("PearEdit"),
        )
        .is_some();

        let mut items = Vec::with_capacity(SUPPORTED_EXTENSIONS.len());
        for spec in SUPPORTED_EXTENSIONS {
            let prog_id = prog_id_for_ext(spec.ext);
            let prog_cmd_key = format!(r"Software\Classes\{prog_id}\shell\open\command");
            let cap_val = reg_read_string(
                HKEY_CURRENT_USER,
                r"Software\PearEdit\Capabilities\FileAssociations",
                Some(&format!(".{}", spec.ext)),
            );
            let registered =
                reg_read_string(HKEY_CURRENT_USER, &prog_cmd_key, None).is_some()
                    && cap_val.is_some();

            let user_choice = read_user_choice_prog_id(spec.ext);
            let has_user_choice_lock = user_choice
                .as_deref()
                .map(|p| !is_pearedit_prog_id(p))
                .unwrap_or(false);

            let active_handler = user_choice
                .or_else(|| {
                    reg_read_string(
                        HKEY_CURRENT_USER,
                        &format!(r"Software\Classes\.{}", spec.ext),
                        None,
                    )
                    .filter(|s| !s.trim().is_empty())
                })
                .or_else(|| {
                    reg_read_string(HKEY_CLASSES_ROOT, &format!(".{}", spec.ext), None)
                        .filter(|s| !s.trim().is_empty())
                });

            let is_default = active_handler
                .as_deref()
                .map(is_pearedit_prog_id)
                .unwrap_or(false);

            items.push(ExtensionAssocStatus {
                ext: spec.ext.to_string(),
                group: spec.group.to_string(),
                description: spec.description.to_string(),
                registered,
                is_default,
                has_user_choice_lock,
                current_handler: active_handler,
            });
        }

        Ok(FileAssociationsOverview {
            is_windows: true,
            exe_path: exe_path.to_string_lossy().to_string(),
            has_per_ext_icons: has_icons,
            expected_icons_count,
            available_icons_count,
            missing_icons_count,
            is_app_registered,
            items,
        })
    }

    pub fn register_extensions(
        extensions: Vec<String>,
        set_as_default: bool,
    ) -> Result<AssocActionResult, String> {
        let exe_path = current_exe_clean()?;
        ensure_app_capabilities(&exe_path)?;

        let exe_str = exe_path.to_string_lossy();
        let cmd_str = format!("\"{exe_str}\" \"%1\"");

        let mut updated_count = 0usize;
        let mut direct_default_count = 0usize;
        let mut needs_system_settings_count = 0usize;

        for raw_ext in extensions {
            let Some(spec) = find_spec(&raw_ext) else {
                continue;
            };
            let ext = spec.ext;
            let prog_id = prog_id_for_ext(ext);
            let icon_value = resolve_icon_value(&exe_path, ext);
            let display_desc = format!("PearEdit {}", spec.description);

            reg_write_string(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\{prog_id}"),
                None,
                &display_desc,
            )?;
            reg_write_string(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\{prog_id}\DefaultIcon"),
                None,
                &icon_value,
            )?;
            reg_write_string(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\{prog_id}\shell\open\command"),
                None,
                &cmd_str,
            )?;
            reg_write_string(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\.{ext}\OpenWithProgids"),
                Some(&prog_id),
                "",
            )?;
            reg_write_string(
                HKEY_CURRENT_USER,
                r"Software\PearEdit\Capabilities\FileAssociations",
                Some(&format!(".{ext}")),
                &prog_id,
            )?;
            reg_write_string(
                HKEY_CURRENT_USER,
                r"Software\Classes\Applications\PearEdit.exe\SupportedTypes",
                Some(&format!(".{ext}")),
                "",
            )?;

            // Only touch HKCU\Software\Classes\.<ext> default value when user explicitly requests "设为默认".
            // "注册到打开方式" (set_as_default = false) leaves existing defaults strictly untouched.
            if set_as_default {
                match read_user_choice_prog_id(ext) {
                    None => {
                        reg_write_string(
                            HKEY_CURRENT_USER,
                            &format!(r"Software\Classes\.{ext}"),
                            None,
                            &prog_id,
                        )?;
                        direct_default_count += 1;
                    }
                    Some(ref current) if is_pearedit_prog_id(current) => {
                        direct_default_count += 1;
                    }
                    Some(_) => {
                        needs_system_settings_count += 1;
                    }
                }
            }

            updated_count += 1;
        }

        notify_shell_assoc_changed();
        let overview = get_overview()?;

        Ok(AssocActionResult {
            updated_count,
            direct_default_count,
            needs_system_settings_count,
            overview,
        })
    }

    pub fn unregister_extensions(extensions: Vec<String>) -> Result<AssocActionResult, String> {
        let mut updated_count = 0usize;

        for raw_ext in extensions {
            let Some(spec) = find_spec(&raw_ext) else {
                continue;
            };
            let ext = spec.ext;
            let prog_id = prog_id_for_ext(ext);

            reg_delete_tree(HKEY_CURRENT_USER, &format!(r"Software\Classes\{prog_id}"));
            reg_delete_value(
                HKEY_CURRENT_USER,
                &format!(r"Software\Classes\.{ext}\OpenWithProgids"),
                Some(&prog_id),
            );
            reg_delete_value(
                HKEY_CURRENT_USER,
                r"Software\PearEdit\Capabilities\FileAssociations",
                Some(&format!(".{ext}")),
            );
            reg_delete_value(
                HKEY_CURRENT_USER,
                r"Software\Classes\Applications\PearEdit.exe\SupportedTypes",
                Some(&format!(".{ext}")),
            );

            // Clear HKCU default ProgID only if it currently points to PearEdit
            let ext_key = format!(r"Software\Classes\.{ext}");
            if let Some(cur) = reg_read_string(HKEY_CURRENT_USER, &ext_key, None) {
                if is_pearedit_prog_id(&cur) {
                    reg_delete_value(HKEY_CURRENT_USER, &ext_key, None);
                }
            }

            updated_count += 1;
        }

        notify_shell_assoc_changed();
        let overview = get_overview()?;
        let still_registered = overview.items.iter().any(|item| item.registered);
        if !still_registered {
            reg_delete_value(
                HKEY_CURRENT_USER,
                r"Software\RegisteredApplications",
                Some("PearEdit"),
            );
        }

        let overview = get_overview()?;
        Ok(AssocActionResult {
            updated_count,
            direct_default_count: 0,
            needs_system_settings_count: 0,
            overview,
        })
    }

    pub fn open_system_default_apps() -> Result<(), String> {
        let exe_path = current_exe_clean()?;
        ensure_app_capabilities(&exe_path)?;
        notify_shell_assoc_changed();

        let op_w = to_wide("open");
        let uri_w = to_wide("ms-settings:defaultapps?registeredAppUser=PearEdit");
        let res = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op_w.as_ptr()),
                PCWSTR(uri_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            // Fallback to generic default apps page on older Windows builds
            let fallback_w = to_wide("ms-settings:defaultapps");
            let res2 = unsafe {
                ShellExecuteW(
                    None,
                    PCWSTR(op_w.as_ptr()),
                    PCWSTR(fallback_w.as_ptr()),
                    PCWSTR::null(),
                    PCWSTR::null(),
                    SW_SHOWNORMAL,
                )
            };
            if (res2.0 as isize) <= 32 {
                return Err("无法打开 Windows 默认应用设置页面".to_string());
            }
        }
        Ok(())
    }
}

pub fn get_overview() -> Result<FileAssociationsOverview, String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::get_overview()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(FileAssociationsOverview {
            is_windows: false,
            exe_path: String::new(),
            has_per_ext_icons: false,
            expected_icons_count: SUPPORTED_EXTENSIONS.len() + 2,
            available_icons_count: 0,
            missing_icons_count: SUPPORTED_EXTENSIONS.len() + 2,
            is_app_registered: false,
            items: SUPPORTED_EXTENSIONS
                .iter()
                .map(|spec| ExtensionAssocStatus {
                    ext: spec.ext.to_string(),
                    group: spec.group.to_string(),
                    description: spec.description.to_string(),
                    registered: false,
                    is_default: false,
                    has_user_choice_lock: false,
                    current_handler: None,
                })
                .collect(),
        })
    }
}

pub fn register_extensions(
    extensions: Vec<String>,
    set_as_default: bool,
) -> Result<AssocActionResult, String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::register_extensions(extensions, set_as_default)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (extensions, set_as_default);
        Err("仅 Windows 支持配置文件关联".to_string())
    }
}

pub fn unregister_extensions(extensions: Vec<String>) -> Result<AssocActionResult, String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::unregister_extensions(extensions)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = extensions;
        Err("仅 Windows 支持取消文件关联".to_string())
    }
}

pub fn open_system_default_apps() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::open_system_default_apps()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("仅 Windows 支持打开系统默认应用设置".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn supported_extensions_has_63_unique_entries() {
        assert_eq!(SUPPORTED_EXTENSIONS.len(), 63);
        let set: HashSet<&str> = SUPPORTED_EXTENSIONS.iter().map(|s| s.ext).collect();
        assert_eq!(set.len(), 63);
    }

    #[test]
    fn find_spec_normalizes_dots_and_case() {
        assert_eq!(find_spec(".MD").map(|s| s.ext), Some("md"));
        assert_eq!(find_spec("txt").map(|s| s.ext), Some("txt"));
        assert!(find_spec("exe").is_none());
        assert!(find_spec("..\\bad").is_none());
    }

    #[test]
    fn prog_id_detection_matches_pearedit_variants() {
        assert!(is_pearedit_prog_id("PearEdit.txt"));
        assert!(is_pearedit_prog_id("pearedit.md"));
        assert!(is_pearedit_prog_id("PearEdit.Document"));
        assert!(is_pearedit_prog_id("Applications\\PearEdit.exe"));
        assert!(!is_pearedit_prog_id("txtfile"));
        assert!(!is_pearedit_prog_id("AppX4ztfk9wxr86nxmzzq47px0nh0e58b8fw"));
    }
}
