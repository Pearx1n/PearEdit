use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/Pearx1n/PearEdit/releases/latest";
const MAX_API_JSON_BYTES: usize = 2 * 1024 * 1024; // 2 MB
const MAX_UPDATE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB safety cap

static UPDATE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Trusted backend snapshot of the last verified GitHub release.
/// `download_update` and `apply_downloaded_update` MUST read the URL, expected SHA-256,
/// install kind, and downloaded file path from this backend state rather than trusting IPC inputs.
#[derive(Debug, Clone)]
pub struct VerifiedReleaseRecord {
    pub version: String,
    pub install_kind: String,
    pub asset_name: String,
    pub asset_url: String,
    pub expected_sha256: String,
    pub downloaded_path: Option<PathBuf>,
}

#[derive(Default)]
pub struct UpdaterState(pub Mutex<Option<VerifiedReleaseRecord>>);

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre_release: Option<String>,
}

fn parse_strict_numeric_ident(s: &str) -> Option<u64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if s.len() > 1 && s.starts_with('0') {
        return None;
    }
    s.parse::<u64>().ok()
}

fn is_valid_prerelease(pre: &str) -> bool {
    if pre.is_empty() {
        return false;
    }
    for ident in pre.split('.') {
        if ident.is_empty() {
            return false;
        }
        if !ident.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return false;
        }
        if ident.bytes().all(|b| b.is_ascii_digit()) && ident.len() > 1 && ident.starts_with('0') {
            return false;
        }
    }
    true
}

fn is_valid_build_metadata(meta: &str) -> bool {
    if meta.is_empty() {
        return false;
    }
    meta.split('.').all(|ident| {
        !ident.is_empty() && ident.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

impl SemVer {
    /// Strict SemVer 2.0.0 parser allowing at most a single leading `v` or `V` prefix.
    /// Rejects missing patch (`1.1`), duplicate prefixes (`vv1.1.0`), and leading zeros (`01.1.0`).
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        let without_v = trimmed
            .strip_prefix('v')
            .or_else(|| trimmed.strip_prefix('V'))
            .unwrap_or(trimmed);

        let without_build = match without_v.split_once('+') {
            Some((before, meta)) => {
                if !is_valid_build_metadata(meta) {
                    return None;
                }
                before
            }
            None => without_v,
        };

        let (core, pre) = match without_build.split_once('-') {
            Some((c, p)) => {
                if !is_valid_prerelease(p) {
                    return None;
                }
                (c, Some(p.to_string()))
            }
            None => (without_build, None),
        };

        let mut parts = core.split('.');
        let major = parse_strict_numeric_ident(parts.next()?)?;
        let minor = parse_strict_numeric_ident(parts.next()?)?;
        let patch = parse_strict_numeric_ident(parts.next()?)?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            patch,
            pre_release: pre,
        })
    }

    pub fn canonical_string(&self) -> String {
        match &self.pre_release {
            Some(pre) => format!("{}.{}.{}-{pre}", self.major, self.minor, self.patch),
            None => format!("{}.{}.{}", self.major, self.minor, self.patch),
        }
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.pre_release, &other.pre_release) {
                (None, None) => Ordering::Equal,
                // Stable release is ALWAYS greater than pre-release of the same major.minor.patch
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => compare_prerelease(a, b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn compare_prerelease(a: &str, b: &str) -> Ordering {
    let mut ia = a.split('.');
    let mut ib = b.split('.');
    loop {
        match (ia.next(), ib.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(sa), Some(sb)) => {
                let ord = match (sa.parse::<u64>(), sb.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => sa.cmp(sb),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

/// Strictly compares SemVer versions. Returns:
/// - `Ok(Ordering::Greater)` when `remote > current` (update available)
/// - `Ok(Ordering::Equal)` when identical
/// - `Ok(Ordering::Less)` when `remote < current` (MUST NOT downgrade/update)
pub fn compare_versions(current: &str, remote: &str) -> Result<Ordering, String> {
    let cur = SemVer::parse(current).ok_or_else(|| format!("无法解析当前版本号: {current}"))?;
    let rem = SemVer::parse(remote).ok_or_else(|| format!("无法解析线上版本号: {remote}"))?;
    Ok(rem.cmp(&cur))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub is_remote_older: bool,
    pub can_auto_download: bool,
    pub verification_error: Option<String>,
    pub release_url: String,
    pub release_notes: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub expected_sha256: Option<String>,
    pub install_kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadResult {
    pub version: String,
    pub file_path: String,
    pub bytes_written: u64,
    pub sha256: String,
    pub verified_checksum: bool,
    pub install_kind: String,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    draft: bool,
    prerelease: bool,
    published_at: Option<String>,
    assets: Vec<GitHubReleaseAsset>,
}

fn detect_install_kind() -> &'static str {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("uninstall.exe").is_file() {
                return "installed";
            }
        }
    }
    "portable"
}

/// Canonical asset filename expected for the current channel & target version.
pub fn expected_asset_filename(version: &str, install_kind: &str) -> String {
    if install_kind == "installed" {
        format!("PearEdit-Win11-Setup-v{version}-x64.exe")
    } else {
        format!("PearEdit-Win11-Portable-v{version}-x64.exe")
    }
}

/// Find the unique exact channel asset in a release. Never falls back to arbitrary `.exe` files.
fn find_exact_channel_asset<'a>(
    assets: &'a [GitHubReleaseAsset],
    version: &str,
    install_kind: &str,
) -> Result<&'a GitHubReleaseAsset, String> {
    let expected = expected_asset_filename(version, install_kind);
    let matches: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| a.name.eq_ignore_ascii_case(&expected))
        .collect();
    match matches.as_slice() {
        [single] => {
            if !is_safe_asset_name(&single.name) || !is_allowed_https_url(&single.browser_download_url) {
                return Err("发布包名称或下载地址未通过安全校验".to_string());
            }
            Ok(*single)
        }
        [] => Err(format!(
            "Release 中未找到当前渠道对应的官方安装包 {expected}，请前往 GitHub Release 页面手动核验下载"
        )),
        _ => Err(format!(
            "Release 中存在重复的同名发布包 {expected}，已拒绝自动下载"
        )),
    }
}

fn find_checksum_asset<'a>(
    assets: &'a [GitHubReleaseAsset],
    version: &str,
) -> Result<&'a GitHubReleaseAsset, String> {
    let exact_name = format!("CHECKSUMS-v{version}.txt");
    let exact_matches: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| a.name.eq_ignore_ascii_case(&exact_name))
        .collect();
    if exact_matches.len() == 1 {
        let asset = exact_matches[0];
        if !is_allowed_https_url(&asset.browser_download_url) {
            return Err("校验清单下载地址不受信任，已拒绝自动下载".to_string());
        }
        return Ok(asset);
    }
    if exact_matches.len() > 1 {
        return Err("Release 中存在多个同名校验清单，已拒绝自动下载".to_string());
    }

    let generic_matches: Vec<&GitHubReleaseAsset> = assets
        .iter()
        .filter(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower.starts_with("checksums") && lower.ends_with(".txt")
        })
        .collect();
    match generic_matches.as_slice() {
        [single] => {
            if !is_allowed_https_url(&single.browser_download_url) {
                return Err("校验清单下载地址不受信任，已拒绝自动下载".to_string());
            }
            Ok(*single)
        }
        [] => Err("该版本未提供 SHA-256 校验清单（CHECKSUMS），已禁止自动下载，请前往 GitHub Release 页面手动核验".to_string()),
        _ => Err("Release 中存在多个校验清单且无法唯一匹配，已拒绝自动下载".to_string()),
    }
}

fn updates_dir() -> Result<PathBuf, String> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("PearEdit").join("updates");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新缓存目录: {e}"))?;
    Ok(dir)
}

fn is_allowed_https_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        host.as_str(),
        "api.github.com"
            | "github.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
            | "github-releases.githubusercontent.com"
            | "uploads.github.com"
    )
}

fn parse_https_url(url: &str) -> Result<(String, u16, String), String> {
    if !is_allowed_https_url(url) {
        return Err(format!("拒绝访问不受信任的更新地址: {url}"));
    }
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| "仅允许 HTTPS 更新连接".to_string())?;
    let (host_port, path) = match rest.split_once('/') {
        Some((hp, p)) => (hp, format!("/{p}")),
        None => (rest, "/".to_string()),
    };
    let (host, port) = match host_port.split_once(':') {
        Some((h, p)) => (
            h.to_string(),
            p.parse::<u16>().map_err(|_| "无效端口号".to_string())?,
        ),
        None => (host_port.to_string(), 443u16),
    };
    Ok((host, port, path))
}

fn is_safe_asset_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// Strictly extract the unique 64-hex SHA256 for `target_file_name` from `CHECKSUMS-v*.txt`.
/// Matches ONLY exact whitespace-delimited filename tokens (never substring matching) and
/// rejects missing, malformed, or duplicate entries (fail-closed).
pub fn parse_sha256_from_checksums(checksums_text: &str, target_file_name: &str) -> Option<String> {
    let target_clean = target_file_name.trim();
    if target_clean.is_empty() {
        return None;
    }

    let mut found: Option<String> = None;

    for raw_line in checksums_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }

        // Tokenize by whitespace and strip surrounding punctuation like `(` `)` `"` `*`
        let has_exact_filename = line.split_whitespace().any(|tok| {
            let cleaned = tok.trim_matches(|c| matches!(c, '(' | ')' | '"' | '\'' | '*' | ','));
            cleaned.eq_ignore_ascii_case(target_clean)
        });
        if !has_exact_filename {
            continue;
        }

        // Format A (PearEdit build.ps1): `<md5>  <filename>  (<size> bytes | SHA256: <64hex>)`
        let lower = line.to_ascii_lowercase();
        let sha_candidate: Option<String> = if let Some(idx) = lower.find("sha256:") {
            let after = line[idx + "sha256:".len()..].trim_start();
            let token = after
                .split(|c: char| c.is_whitespace() || c == ')' || c == '|' || c == ',')
                .next()
                .unwrap_or("");
            if token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()) {
                Some(token.to_ascii_lowercase())
            } else {
                None
            }
        } else {
            // Format B (standard sha256sum): `<64hex>  <filename>`
            let mut parts = line.split_whitespace();
            let first = parts.next().unwrap_or("");
            let second = parts
                .next()
                .unwrap_or("")
                .trim_start_matches('*');
            if first.len() == 64
                && first.bytes().all(|b| b.is_ascii_hexdigit())
                && second.eq_ignore_ascii_case(target_clean)
            {
                Some(first.to_ascii_lowercase())
            } else {
                None
            }
        };

        let hash = sha_candidate?;
        if found.is_some() {
            // Ambiguous duplicate entry for the same target filename -> fail closed
            return None;
        }
        found = Some(hash);
    }

    found
}

#[cfg(target_os = "windows")]
mod winhttp_client {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Networking::WinHttp::{
        WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest,
        WinHttpQueryDataAvailable, WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse,
        WinHttpSendRequest, WinHttpSetOption, WinHttpSetTimeouts,
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
        WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
        WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_FLAG_NUMBER64,
        WINHTTP_QUERY_LOCATION, WINHTTP_QUERY_STATUS_CODE,
    };

    struct WinHttpHandle(*mut core::ffi::c_void);
    impl Drop for WinHttpHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    pub fn fetch_bytes(url: &str, accept: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        stream_https(url, accept, max_bytes as u64, |chunk, _, _| {
            out.extend_from_slice(chunk);
            Ok(())
        })?;
        Ok(out)
    }

    pub fn stream_https<F>(
        initial_url: &str,
        accept: &str,
        max_bytes: u64,
        mut on_chunk: F,
    ) -> Result<u64, String>
    where
        F: FnMut(&[u8], u64, Option<u64>) -> Result<(), String>,
    {
        let ua = to_wide(&format!("PearEdit/{}", env!("CARGO_PKG_VERSION")));
        let verb_w = to_wide("GET");

        unsafe {
            let session = WinHttpOpen(
                PCWSTR(ua.as_ptr()),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                PCWSTR::null(),
                PCWSTR::null(),
                0,
            );
            if session.is_null() {
                return Err("无法初始化 Windows WinHTTP 会话".to_string());
            }
            let _session_guard = WinHttpHandle(session);
            WinHttpSetTimeouts(session, 10_000, 10_000, 15_000, 30_000)
                .map_err(|e| format!("无法配置 HTTPS 超时参数: {}", e.message()))?;

            // Fail closed if redirect policy cannot be disabled — every redirect hop MUST be validated manually
            let policy: u32 = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
            WinHttpSetOption(
                Some(session),
                WINHTTP_OPTION_REDIRECT_POLICY,
                Some(&policy.to_ne_bytes()),
            )
            .map_err(|e| format!("无法启用 HTTPS 重定向白名单保护: {}", e.message()))?;

            let mut current_url = initial_url.to_string();
            for hop in 0..=5 {
                let (host, port, path) = parse_https_url(&current_url)?;
                let host_w = to_wide(&host);
                let path_w = to_wide(&path);
                let headers_str = if host.eq_ignore_ascii_case("api.github.com") {
                    format!("Accept: {accept}\r\nX-GitHub-Api-Version: 2022-11-28\r\n")
                } else {
                    format!("Accept: {accept}\r\n")
                };
                let headers_w: Vec<u16> = headers_str.encode_utf16().collect();

                let connect = WinHttpConnect(session, PCWSTR(host_w.as_ptr()), port, 0);
                if connect.is_null() {
                    return Err(format!("无法连接到更新服务器 {host}"));
                }
                let _connect_guard = WinHttpHandle(connect);

                let request = WinHttpOpenRequest(
                    connect,
                    PCWSTR(verb_w.as_ptr()),
                    PCWSTR(path_w.as_ptr()),
                    PCWSTR::null(),
                    PCWSTR::null(),
                    core::ptr::null(),
                    WINHTTP_FLAG_SECURE,
                );
                if request.is_null() {
                    return Err("无法创建 HTTPS 请求".to_string());
                }
                let _req_guard = WinHttpHandle(request);

                WinHttpSendRequest(request, Some(&headers_w), None, 0, 0, 0)
                    .map_err(|e| format!("无法连接 GitHub（请检查网络或代理设置）: {}", e.message()))?;
                WinHttpReceiveResponse(request, core::ptr::null_mut())
                    .map_err(|e| format!("接收 GitHub 响应失败: {}", e.message()))?;

                let mut status_code: u32 = 0;
                let mut status_len = std::mem::size_of::<u32>() as u32;
                let mut idx: u32 = 0;
                WinHttpQueryHeaders(
                    request,
                    WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                    PCWSTR::null(),
                    Some(&mut status_code as *mut u32 as *mut core::ffi::c_void),
                    &mut status_len,
                    &mut idx,
                )
                .map_err(|e| format!("无法读取 HTTP 状态码: {}", e.message()))?;

                if matches!(status_code, 301 | 302 | 303 | 307 | 308) {
                    if hop >= 5 {
                        return Err("更新重定向次数过多，已中止".to_string());
                    }
                    let mut loc_buf = vec![0u16; 4096];
                    let mut loc_len = (loc_buf.len() * 2) as u32;
                    let mut loc_idx: u32 = 0;
                    WinHttpQueryHeaders(
                        request,
                        WINHTTP_QUERY_LOCATION,
                        PCWSTR::null(),
                        Some(loc_buf.as_mut_ptr() as *mut core::ffi::c_void),
                        &mut loc_len,
                        &mut loc_idx,
                    )
                    .map_err(|_| "无法读取重定向目标地址".to_string())?;
                    let chars = (loc_len as usize / 2).min(loc_buf.len());
                    let next_loc = String::from_utf16_lossy(&loc_buf[..chars])
                        .trim_end_matches('\0')
                        .trim()
                        .to_string();
                    if next_loc.is_empty() {
                        return Err("重定向目标地址为空".to_string());
                    }
                    current_url = next_loc;
                    continue;
                }

                if status_code != 200 {
                    return Err(format!("GitHub 返回 HTTP 状态码 {status_code}"));
                }

                let mut content_length: u64 = 0;
                let mut cl_len = std::mem::size_of::<u64>() as u32;
                let mut cl_idx: u32 = 0;
                let total_bytes = if WinHttpQueryHeaders(
                    request,
                    WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER64,
                    PCWSTR::null(),
                    Some(&mut content_length as *mut u64 as *mut core::ffi::c_void),
                    &mut cl_len,
                    &mut cl_idx,
                )
                .is_ok()
                    && content_length > 0
                {
                    if content_length > max_bytes {
                        return Err("更新文件体积超过安全上限，已拒绝下载".to_string());
                    }
                    Some(content_length)
                } else {
                    None
                };

                let mut downloaded: u64 = 0;
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    let mut avail: u32 = 0;
                    WinHttpQueryDataAvailable(request, &mut avail)
                        .map_err(|e| format!("读取下载流失败: {}", e.message()))?;
                    if avail == 0 {
                        break;
                    }
                    let to_read = (avail as usize).min(buf.len()) as u32;
                    let mut read: u32 = 0;
                    WinHttpReadData(
                        request,
                        buf.as_mut_ptr() as *mut core::ffi::c_void,
                        to_read,
                        &mut read,
                    )
                    .map_err(|e| format!("下载更新数据中断: {}", e.message()))?;
                    if read == 0 {
                        break;
                    }
                    downloaded = downloaded.saturating_add(read as u64);
                    if downloaded > max_bytes {
                        return Err("更新文件体积超过安全上限，已中止下载".to_string());
                    }
                    on_chunk(&buf[..read as usize], downloaded, total_bytes)?;
                }

                return Ok(downloaded);
            }

            Err("更新请求超出重定向上限".to_string())
        }
    }
}

pub fn check_latest_release() -> Result<(UpdateCheckResult, Option<VerifiedReleaseRecord>), String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("当前平台暂不支持内置自动更新".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let current_version = env!("CARGO_PKG_VERSION").to_string();
        let body = winhttp_client::fetch_bytes(
            GITHUB_LATEST_RELEASE_API,
            "application/vnd.github+json",
            MAX_API_JSON_BYTES,
        )?;
        let release: GitHubRelease = serde_json::from_slice(&body)
            .map_err(|e| format!("解析 GitHub Release 响应失败: {e}"))?;

        let install_kind = detect_install_kind().to_string();

        if release.draft || release.prerelease {
            return Ok((
                UpdateCheckResult {
                    current_version: current_version.clone(),
                    latest_version: current_version,
                    has_update: false,
                    is_remote_older: false,
                    can_auto_download: false,
                    verification_error: None,
                    release_url: release.html_url,
                    release_notes: String::new(),
                    published_at: release.published_at,
                    asset_name: None,
                    asset_url: None,
                    asset_size: None,
                    expected_sha256: None,
                    install_kind,
                },
                None,
            ));
        }

        let parsed_remote = SemVer::parse(&release.tag_name)
            .ok_or_else(|| format!("线上 Release 标签格式不符合 SemVer 规范: {}", release.tag_name))?;
        let latest_version = parsed_remote.canonical_string();
        let cmp = compare_versions(&current_version, &latest_version)?;
        let has_update = cmp == Ordering::Greater;
        let is_remote_older = cmp == Ordering::Less;

        if !has_update {
            return Ok((
                UpdateCheckResult {
                    current_version,
                    latest_version,
                    has_update: false,
                    is_remote_older,
                    can_auto_download: false,
                    verification_error: None,
                    release_url: release.html_url,
                    release_notes: release.body.unwrap_or_default(),
                    published_at: release.published_at,
                    asset_name: None,
                    asset_url: None,
                    asset_size: None,
                    expected_sha256: None,
                    install_kind,
                },
                None,
            ));
        }

        // Fail-closed: both exact channel asset AND exact SHA-256 entry from CHECKSUMS are mandatory
        let verification = (|| -> Result<(VerifiedReleaseRecord, u64), String> {
            let asset = find_exact_channel_asset(&release.assets, &latest_version, &install_kind)?;
            let checksum_asset = find_checksum_asset(&release.assets, &latest_version)?;
            let raw = winhttp_client::fetch_bytes(
                &checksum_asset.browser_download_url,
                "text/plain",
                64 * 1024,
            )
            .map_err(|e| format!("无法下载 SHA-256 校验清单，已禁止自动下载: {e}"))?;
            let text = String::from_utf8(raw)
                .map_err(|_| "SHA-256 校验清单编码异常，已禁止自动下载".to_string())?;
            let expected_sha256 = parse_sha256_from_checksums(&text, &asset.name).ok_or_else(|| {
                format!(
                    "校验清单中未找到 {} 的唯一 SHA-256 摘要，已禁止自动下载，请前往 GitHub Release 页面手动核验",
                    asset.name
                )
            })?;

            Ok((
                VerifiedReleaseRecord {
                    version: latest_version.clone(),
                    install_kind: install_kind.clone(),
                    asset_name: asset.name.clone(),
                    asset_url: asset.browser_download_url.clone(),
                    expected_sha256,
                    downloaded_path: None,
                },
                asset.size,
            ))
        })();

        match verification {
            Ok((record, size)) => Ok((
                UpdateCheckResult {
                    current_version,
                    latest_version,
                    has_update: true,
                    is_remote_older: false,
                    can_auto_download: true,
                    verification_error: None,
                    release_url: release.html_url,
                    release_notes: release.body.unwrap_or_default(),
                    published_at: release.published_at,
                    asset_name: Some(record.asset_name.clone()),
                    asset_url: Some(record.asset_url.clone()),
                    asset_size: Some(size),
                    expected_sha256: Some(record.expected_sha256.clone()),
                    install_kind,
                },
                Some(record),
            )),
            Err(reason) => Ok((
                UpdateCheckResult {
                    current_version,
                    latest_version,
                    has_update: true,
                    is_remote_older: false,
                    can_auto_download: false,
                    verification_error: Some(reason),
                    release_url: release.html_url,
                    release_notes: release.body.unwrap_or_default(),
                    published_at: release.published_at,
                    asset_name: None,
                    asset_url: None,
                    asset_size: None,
                    expected_sha256: None,
                    install_kind,
                },
                None,
            )),
        }
    }
}

pub fn download_verified_release(
    app: &AppHandle,
    record: &VerifiedReleaseRecord,
) -> Result<(UpdateDownloadResult, PathBuf), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, record);
        return Err("当前平台暂不支持自动下载更新".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let current = env!("CARGO_PKG_VERSION");
        if compare_versions(current, &record.version)? != Ordering::Greater {
            return Err(format!(
                "目标版本 v{} 不高于当前版本 v{current}，已拒绝下载",
                record.version
            ));
        }
        if !is_safe_asset_name(&record.asset_name)
            || !record.asset_name.to_ascii_lowercase().ends_with(".exe")
        {
            return Err("更新文件名无效".to_string());
        }
        if !is_allowed_https_url(&record.asset_url) {
            return Err("拒绝从不受信任的地址下载更新".to_string());
        }
        if record.expected_sha256.len() != 64
            || !record
                .expected_sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
        {
            return Err("缺少有效的 SHA-256 校验基线，已拒绝自动下载".to_string());
        }

        let dir = updates_dir()?;
        let final_path = dir.join(&record.asset_name);

        // Reuse already-downloaded file ONLY if SHA-256 matches the trusted backend baseline
        if final_path.is_file() {
            if let Ok(existing_bytes) = fs::read(&final_path) {
                let actual = crate::file_io::sha256_hex(&existing_bytes);
                if actual.eq_ignore_ascii_case(&record.expected_sha256) {
                    let canonical = final_path
                        .canonicalize()
                        .map_err(|e| format!("无法定位已缓存更新文件: {e}"))?;
                    return Ok((
                        UpdateDownloadResult {
                            version: record.version.clone(),
                            file_path: crate::file_io::strip_win_verbatim_prefix(&canonical),
                            bytes_written: existing_bytes.len() as u64,
                            sha256: actual,
                            verified_checksum: true,
                            install_kind: record.install_kind.clone(),
                        },
                        canonical,
                    ));
                }
            }
        }

        let seq = UPDATE_TMP_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
        let tmp_path = dir.join(format!(".update-{}-{seq}.tmp", std::process::id()));
        let mut tmp_file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("无法创建更新临时文件: {e}"))?;

        let mut last_emitted: u64 = 0;
        let stream_res = winhttp_client::stream_https(
            &record.asset_url,
            "application/octet-stream",
            MAX_UPDATE_BYTES,
            |chunk, downloaded, total| {
                tmp_file
                    .write_all(chunk)
                    .map_err(|e| format!("写入更新文件失败: {e}"))?;
                if downloaded.saturating_sub(last_emitted) >= 128 * 1024
                    || total.map(|t| downloaded >= t).unwrap_or(false)
                {
                    last_emitted = downloaded;
                    let percent = total.and_then(|t| {
                        if t > 0 {
                            Some(((downloaded.saturating_mul(100)) / t).min(100) as u8)
                        } else {
                            None
                        }
                    });
                    let _ = app.emit(
                        "update-download-progress",
                        UpdateDownloadProgress {
                            downloaded_bytes: downloaded,
                            total_bytes: total,
                            percent,
                        },
                    );
                }
                Ok(())
            },
        );

        let sync_res = tmp_file.sync_all();
        drop(tmp_file);

        let bytes_written = match (stream_res, sync_res) {
            (Ok(n), Ok(())) => n,
            (Err(e), _) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(e);
            }
            (_, Err(e)) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("同步更新文件失败: {e}"));
            }
        };

        // Mandatory SHA-256 verification against trusted backend CHECKSUMS baseline
        let raw = fs::read(&tmp_path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("无法校验下载文件: {e}")
        })?;
        let actual_sha256 = crate::file_io::sha256_hex(&raw);

        if !actual_sha256.eq_ignore_ascii_case(&record.expected_sha256) {
            let _ = fs::remove_file(&tmp_path);
            return Err(
                "更新包 SHA-256 完整性校验失败，文件可能已损坏或被篡改，已自动删除".to_string(),
            );
        }

        if final_path.exists() {
            let _ = fs::remove_file(&final_path);
        }
        fs::rename(&tmp_path, &final_path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("无法保存已下载的更新文件: {e}")
        })?;

        let canonical = final_path
            .canonicalize()
            .map_err(|e| format!("无法定位已保存的更新文件: {e}"))?;

        Ok((
            UpdateDownloadResult {
                version: record.version.clone(),
                file_path: crate::file_io::strip_win_verbatim_prefix(&canonical),
                bytes_written,
                sha256: actual_sha256,
                verified_checksum: true,
                install_kind: record.install_kind.clone(),
            },
            canonical,
        ))
    }
}

pub fn apply_verified_update(record: &VerifiedReleaseRecord) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = record;
        return Err("当前平台暂不支持启动更新程序".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let downloaded_path = record
            .downloaded_path
            .as_ref()
            .ok_or_else(|| "尚未下载通过校验的更新包，无法安装".to_string())?;

        let allowed_dir = updates_dir()?
            .canonicalize()
            .map_err(|e| format!("无法定位更新目录: {e}"))?;
        let target = Path::new(downloaded_path)
            .canonicalize()
            .map_err(|e| format!("找不到已下载的更新文件: {e}"))?;

        if !target.starts_with(&allowed_dir) {
            return Err("拒绝执行更新缓存目录之外的程序".to_string());
        }
        if target
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| !e.eq_ignore_ascii_case("exe"))
            .unwrap_or(true)
        {
            return Err("更新文件格式无效".to_string());
        }

        // Mandatory pre-launch SHA-256 re-verification against trusted backend CHECKSUMS baseline
        let raw = fs::read(&target).map_err(|e| format!("无法复验更新文件: {e}"))?;
        let actual = crate::file_io::sha256_hex(&raw);
        if !actual.eq_ignore_ascii_case(&record.expected_sha256) {
            return Err("安装前二次 SHA-256 校验失败，已终止安装".to_string());
        }

        let clean_path = crate::file_io::strip_win_verbatim_prefix(&target);

        if record.install_kind == "portable" {
            use std::os::windows::process::CommandExt;
            let sanitized = clean_path.replace('"', "");
            std::process::Command::new("explorer")
                .raw_arg(format!("/select,\"{sanitized}\""))
                .spawn()
                .map_err(|e| format!("无法打开更新包所在目录: {e}"))?;
            return Ok(());
        }

        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op_w: Vec<u16> = "open".encode_utf16().chain([0]).collect();
        let file_w: Vec<u16> = clean_path.encode_utf16().chain([0]).collect();
        let res = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op_w.as_ptr()),
                PCWSTR(file_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            return Err("无法启动更新安装程序".to_string());
        }
        Ok(())
    }
}

pub fn open_release_page(url: &str) -> Result<(), String> {
    if !url.starts_with("https://github.com/Pearx1n/PearEdit") {
        return Err("仅允许打开梨简 PearEdit 官方 GitHub 页面".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op_w: Vec<u16> = "open".encode_utf16().chain([0]).collect();
        let url_w: Vec<u16> = url.encode_utf16().chain([0]).collect();
        let res = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op_w.as_ptr()),
                PCWSTR(url_w.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            return Err("无法打开浏览器页面".to_string());
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("当前平台暂不支持打开外部链接".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_strict_parsing_and_comparison() {
        assert_eq!(compare_versions("1.0.2", "1.1.0").unwrap(), Ordering::Greater);
        assert_eq!(compare_versions("1.9.0", "1.10.0").unwrap(), Ordering::Greater);
        assert_eq!(compare_versions("1.1.0", "1.0.2").unwrap(), Ordering::Less);
        assert_eq!(compare_versions("2.0.0", "1.9.9").unwrap(), Ordering::Less);
        assert_eq!(compare_versions("v1.1.0", "1.1.0").unwrap(), Ordering::Equal);
        assert_eq!(compare_versions("1.1.0", "1.1.0-rc.1").unwrap(), Ordering::Less);
        assert_eq!(compare_versions("1.1.0-rc.1", "1.1.0").unwrap(), Ordering::Greater);

        // Strict rejections (P1-1)
        assert!(SemVer::parse("1.1").is_none());
        assert!(SemVer::parse("vv1.1.0").is_none());
        assert!(SemVer::parse("01.1.0").is_none());
        assert!(SemVer::parse("1.01.0").is_none());
        assert!(SemVer::parse("1.1.00").is_none());
        assert!(SemVer::parse("1.1.0.0").is_none());
        assert!(SemVer::parse("1.1.0-").is_none());
        assert!(SemVer::parse("1.1.0+").is_none());
        assert!(compare_versions("1.1.0", "not-a-version").is_err());
    }

    #[test]
    fn checksum_parser_requires_exact_filename_and_rejects_duplicates() {
        let sample = "\
# PearEdit v1.0.2 Windows Checksums (MD5 / SHA256)
CC2E6470592AD2B805C2966124AD3845  PearEdit-Win11-Setup-v1.0.2-x64.exe  (2960558 bytes | SHA256: 2684A9C129030ED9D5DCBE5A601CBAA9868808170A37B58CB2B818AE4339574D)
A5E71B2F3FD78DF2069404E902BEA95C  PearEdit-Win11-Portable-v1.0.2-x64.exe  (4087808 bytes | SHA256: BD82C9003C5A124D851A9D9E19EE403AD0C2B2C5FB8FF9A2428BB9FBB403874F)";
        assert_eq!(
            parse_sha256_from_checksums(sample, "PearEdit-Win11-Setup-v1.0.2-x64.exe").as_deref(),
            Some("2684a9c129030ed9d5dcbe5a601cbaa9868808170a37b58cb2b818ae4339574d")
        );
        assert_eq!(
            parse_sha256_from_checksums(sample, "PearEdit-Win11-Portable-v1.0.2-x64.exe").as_deref(),
            Some("bd82c9003c5a124d851a9d9e19ee403ad0c2b2c5fb8ff9a2428bb9fbb403874f")
        );
        // Substring must NOT match
        assert!(parse_sha256_from_checksums(sample, "Setup-v1.0.2-x64.exe").is_none());
        assert!(parse_sha256_from_checksums(sample, "unknown.exe").is_none());

        // Duplicate entries must fail closed
        let dup = "\
AAAA  PearEdit-Win11-Setup-v1.1.0-x64.exe  (100 bytes | SHA256: 2684A9C129030ED9D5DCBE5A601CBAA9868808170A37B58CB2B818AE4339574D)
BBBB  PearEdit-Win11-Setup-v1.1.0-x64.exe  (100 bytes | SHA256: BD82C9003C5A124D851A9D9E19EE403AD0C2B2C5FB8FF9A2428BB9FBB403874F)";
        assert!(parse_sha256_from_checksums(dup, "PearEdit-Win11-Setup-v1.1.0-x64.exe").is_none());
    }

    #[test]
    fn exact_channel_asset_matching_rejects_fallback_and_duplicates() {
        let assets = vec![
            GitHubReleaseAsset {
                name: "PearEdit-Win11-Portable-v1.1.0-x64.exe".to_string(),
                browser_download_url: "https://github.com/Pearx1n/PearEdit/releases/download/v1.1.0/PearEdit-Win11-Portable-v1.1.0-x64.exe".to_string(),
                size: 1000,
            },
            GitHubReleaseAsset {
                name: "some-other-tool.exe".to_string(),
                browser_download_url: "https://github.com/Pearx1n/PearEdit/releases/download/v1.1.0/some-other-tool.exe".to_string(),
                size: 500,
            },
        ];
        // Portable channel finds exact Portable asset
        assert!(find_exact_channel_asset(&assets, "1.1.0", "portable").is_ok());
        // Installed channel MUST NOT fall back to Portable or arbitrary .exe
        assert!(find_exact_channel_asset(&assets, "1.1.0", "installed").is_err());
    }

    #[test]
    fn url_and_asset_name_guards_block_unsafe_inputs() {
        assert!(is_allowed_https_url("https://api.github.com/repos/Pearx1n/PearEdit/releases/latest"));
        assert!(is_allowed_https_url("https://objects.githubusercontent.com/github-production-release-asset/foo.exe"));
        assert!(!is_allowed_https_url("http://github.com/Pearx1n/PearEdit"));
        assert!(!is_allowed_https_url("https://evil.example.com/setup.exe"));
        assert!(is_safe_asset_name("PearEdit-Win11-Setup-v1.1.0-x64.exe"));
        assert!(!is_safe_asset_name("..\\evil.exe"));
        assert!(!is_safe_asset_name("sub/setup.exe"));
    }
}
