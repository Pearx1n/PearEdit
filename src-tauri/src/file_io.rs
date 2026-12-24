use chardetng::EncodingDetector;
use encoding_rs::{BIG5, EUC_KR, Encoding, GB18030, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE, WINDOWS_1252};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const LARGE_FILE_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB hard safety cap

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFilePayload {
    pub path: String,
    pub file_name: String,
    pub content: String,
    pub encoding: String,
    pub line_ending: String,
    pub size_bytes: u64,
    pub modified_ms: Option<u64>,
    pub is_large_file: bool,
    pub is_readonly: bool,
    pub had_decode_errors: bool,
    pub has_mixed_line_endings: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFileResult {
    pub path: String,
    pub file_name: String,
    pub bytes_written: usize,
    pub had_unmappable_chars: bool,
    pub unmappable_chars: Vec<String>,
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct SaveOptions {
    pub expected_modified_ms: Option<u64>,
    pub expected_size_bytes: Option<u64>,
    pub force_overwrite: bool,
    pub allow_unmappable: bool,
}

pub fn strip_win_verbatim_prefix(path: &Path) -> String {
    let s = path.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\")
        .map(|trimmed| trimmed.to_string())
        .unwrap_or(s)
}

/// Defense-in-depth path guard rejecting sensitive credential stores.
pub fn guard_path(path: &Path, for_write: bool) -> Result<PathBuf, String> {
    let canonical = if for_write {
        let parent = match path.parent() {
            Some(p) if !p.as_os_str().is_empty() => p,
            _ => Path::new("."),
        };
        let mut existing_ancestor = parent.to_path_buf();
        let mut tail_parts: Vec<std::ffi::OsString> = Vec::new();
        while !existing_ancestor.exists() {
            if let Some(name) = existing_ancestor.file_name() {
                tail_parts.push(name.to_os_string());
            }
            match existing_ancestor.parent() {
                Some(p) if !p.as_os_str().is_empty() => existing_ancestor = p.to_path_buf(),
                _ => break,
            }
        }
        let mut resolved = if existing_ancestor.exists() {
            existing_ancestor
                .canonicalize()
                .map_err(|e| format!("无法访问目标目录 \"{}\": {e}", parent.display()))?
        } else {
            existing_ancestor
        };
        for part in tail_parts.into_iter().rev() {
            resolved.push(part);
        }
        resolved.join(path.file_name().unwrap_or_default())
    } else {
        path.canonicalize()
            .map_err(|e| format!("无法读取文件 \"{}\": {e}", path.display()))?
    };

    let lower = canonical.to_string_lossy().to_lowercase().replace('/', "\\");
    const DENY: &[&str] = &[
        "\\.ssh\\",
        "\\.gnupg\\",
        "\\.aws\\",
        "\\id_rsa",
        "\\id_ed25519",
        "\\appdata\\roaming\\microsoft\\credentials",
        "\\windows\\system32\\config\\",
    ];
    if DENY.iter().any(|d| lower.contains(d)) {
        return Err(format!(
            "出于安全原因拒绝访问敏感路径: {}",
            strip_win_verbatim_prefix(&canonical)
        ));
    }
    Ok(canonical)
}

/// Detect dominant line ending (`CRLF`, `LF`, or `CR`) and whether mixed endings exist.
pub fn detect_line_ending_detailed(text: &str) -> (&'static str, bool) {
    let bytes = text.as_bytes();
    let mut crlf = 0usize;
    let mut lf = 0usize;
    let mut cr = 0usize;
    let mut i = 0;

    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    crlf += 1;
                    i += 2;
                    continue;
                } else {
                    cr += 1;
                }
            }
            b'\n' => {
                lf += 1;
            }
            _ => {}
        }
        i += 1;
    }

    let kinds = [crlf > 0, lf > 0, cr > 0].iter().filter(|&&x| x).count();
    let dominant = if crlf == 0 && lf == 0 && cr == 0 {
        if cfg!(target_os = "windows") {
            "CRLF"
        } else {
            "LF"
        }
    } else if crlf >= lf && crlf >= cr {
        "CRLF"
    } else if lf >= cr {
        "LF"
    } else {
        "CR"
    };

    (dominant, kinds > 1)
}

/// Detect dominant line ending (`CRLF`, `LF`, or `CR`).
pub fn detect_line_ending(text: &str) -> &'static str {
    detect_line_ending_detailed(text).0
}

/// Normalize all line endings to `\n` for the editor's internal representation.
pub fn normalize_to_lf(text: &str) -> String {
    if !text.contains('\r') {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

/// Convert `\n`-normalized text into the requested line ending format.
pub fn apply_line_ending(text: &str, line_ending: &str) -> String {
    let lf_text = normalize_to_lf(text);
    match line_ending.to_ascii_uppercase().as_str() {
        "CRLF" => lf_text.replace('\n', "\r\n"),
        "CR" => lf_text.replace('\n', "\r"),
        _ => lf_text,
    }
}

fn encoding_name_from_rs(enc: &'static Encoding) -> &'static str {
    if enc == GBK {
        "gbk"
    } else if enc == GB18030 {
        "gb18030"
    } else if enc == BIG5 {
        "big5"
    } else if enc == SHIFT_JIS {
        "shift_jis"
    } else if enc == EUC_KR {
        "euc-kr"
    } else if enc == UTF_16LE {
        "utf-16le"
    } else if enc == UTF_16BE {
        "utf-16be"
    } else if enc == WINDOWS_1252 {
        "windows-1252"
    } else {
        "utf-8"
    }
}

fn decode_utf32(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut out = String::with_capacity(bytes.len() / 4);
    let mut had_errors = false;
    for chunk in bytes.chunks_exact(4) {
        let v = if little_endian {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        };
        match char::from_u32(v) {
            Some(c) => out.push(c),
            None => {
                out.push('\u{FFFD}');
                had_errors = true;
            }
        }
    }
    if bytes.len() % 4 != 0 {
        had_errors = true;
    }
    (out, had_errors)
}

fn utf16_text_score(bytes: &[u8], le: bool) -> i64 {
    let sample = &bytes[..bytes.len().min(4096)];
    let mut score: i64 = 0;
    for pair in sample.chunks_exact(2) {
        let v = if le {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        };
        match v {
            0x4E00..=0x9FFF | 0x3400..=0x4DBF => score += 3,
            0x3000..=0x30FF | 0xFF00..=0xFFEF => score += 2,
            0x0020..=0x007E | 0x0009 | 0x000A | 0x000D => score += 1,
            0x0000..=0x001F => score -= 5,
            0xD800..=0xDFFF => score -= 2,
            _ => {}
        }
    }
    score
}

/// Detect BOM-less UTF-16LE/BE (both ASCII NUL-alternating and CJK-heavy documents).
fn detect_bomless_utf16(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 4 || bytes.len() % 2 != 0 {
        return None;
    }
    let sample_len = bytes.len().min(512);
    let mut even_zeros = 0usize;
    let mut odd_zeros = 0usize;
    for (idx, &b) in bytes[..sample_len].iter().enumerate() {
        if b == 0 {
            if idx % 2 == 0 {
                even_zeros += 1;
            } else {
                odd_zeros += 1;
            }
        }
    }
    let pairs = sample_len / 2;
    if odd_zeros > pairs / 3 && even_zeros < pairs / 10 {
        let (_, _, had_errors) = UTF_16LE.decode(&bytes[..bytes.len().min(4096)]);
        if !had_errors {
            return Some("utf-16le");
        }
    }
    if even_zeros > pairs / 3 && odd_zeros < pairs / 10 {
        let (_, _, had_errors) = UTF_16BE.decode(&bytes[..bytes.len().min(4096)]);
        if !had_errors {
            return Some("utf-16be");
        }
    }

    let le_score = utf16_text_score(bytes, true);
    let be_score = utf16_text_score(bytes, false);
    let units = (bytes.len().min(4096) / 2) as i64;
    if le_score > units && le_score > be_score * 2 {
        let (_, _, had_errors) = UTF_16LE.decode(&bytes[..bytes.len().min(4096)]);
        if !had_errors {
            return Some("utf-16le");
        }
    }
    if be_score > units && be_score > le_score * 2 {
        let (_, _, had_errors) = UTF_16BE.decode(&bytes[..bytes.len().min(4096)]);
        if !had_errors {
            return Some("utf-16be");
        }
    }
    None
}

/// Heuristic binary detection on first 8 KB.
pub fn looks_like_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    if sample.is_empty() {
        return false;
    }
    const SIGS: &[&[u8]] = &[
        b"MZ",
        b"\x7FELF",
        b"\x89PNG",
        b"\xFF\xD8\xFF",
        b"GIF8",
        b"PK\x03\x04",
        b"%PDF",
        b"Rar!",
        b"\x1F\x8B",
    ];
    if SIGS.iter().any(|sig| sample.starts_with(sig)) {
        return true;
    }
    let mut control = 0usize;
    for &b in sample {
        if b == 0 {
            return true;
        }
        if (b < 0x09) || (0x0E..0x20).contains(&b) {
            control += 1;
        }
    }
    control * 100 / sample.len() > 30
}

/// Auto-detect encoding (UTF-32 BOM -> UTF-8 BOM -> UTF-16 BOM -> strict UTF-8 -> BOM-less UTF-16 -> chardetng).
pub fn decode_bytes_auto(bytes: &[u8]) -> (String, String, bool) {
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        let (s, err) = decode_utf32(&bytes[4..], true);
        return (s, "utf-32le".to_string(), err);
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        let (s, err) = decode_utf32(&bytes[4..], false);
        return (s, "utf-32be".to_string(), err);
    }

    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let body = &bytes[3..];
        return match std::str::from_utf8(body) {
            Ok(s) => (s.to_string(), "utf-8-bom".to_string(), false),
            Err(_) => (
                String::from_utf8_lossy(body).into_owned(),
                "utf-8-bom".to_string(),
                true,
            ),
        };
    }

    if bytes.starts_with(&[0xFF, 0xFE]) {
        let body = &bytes[2..];
        let odd_tail = body.len() % 2 != 0;
        let (cow, _, had_errors) = UTF_16LE.decode(body);
        return (cow.into_owned(), "utf-16le".to_string(), had_errors || odd_tail);
    }

    if bytes.starts_with(&[0xFE, 0xFF]) {
        let body = &bytes[2..];
        let odd_tail = body.len() % 2 != 0;
        let (cow, _, had_errors) = UTF_16BE.decode(body);
        return (cow.into_owned(), "utf-16be".to_string(), had_errors || odd_tail);
    }

    if bytes.is_empty() {
        return (String::new(), "utf-8".to_string(), false);
    }

    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), "utf-8".to_string(), false);
    }

    if let Some(enc_name) = detect_bomless_utf16(bytes) {
        let rs_enc = if enc_name == "utf-16le" { UTF_16LE } else { UTF_16BE };
        let (cow, _, had_errors) = rs_enc.decode(bytes);
        return (cow.into_owned(), enc_name.to_string(), had_errors);
    }

    let mut detector = EncodingDetector::new();
    if bytes.len() <= 65_536 {
        detector.feed(bytes, true);
    } else {
        let head = &bytes[..32_768];
        let mid_start = bytes.len() / 2 - 8_192;
        let mid = &bytes[mid_start..mid_start + 16_384];
        let tail = &bytes[bytes.len() - 16_384..];
        detector.feed(head, false);
        detector.feed(mid, false);
        detector.feed(tail, true);
    }
    let guessed = detector.guess(Some(b"cn"), false);

    let (cow, _, had_errors) = guessed.decode(bytes);
    if guessed == GBK && had_errors {
        let (cow2, _, had_errors2) = GB18030.decode(bytes);
        return (cow2.into_owned(), "gb18030".to_string(), had_errors2);
    }

    let normalized_name = encoding_name_from_rs(guessed).to_string();
    (cow.into_owned(), normalized_name, had_errors)
}

/// Decode bytes using an explicitly requested encoding identifier.
pub fn decode_bytes_with_encoding(bytes: &[u8], encoding_id: &str) -> Result<(String, bool), String> {
    let lower = encoding_id.to_ascii_lowercase();
    match lower.as_str() {
        "utf-8" | "utf-8-bom" => {
            let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
            match std::str::from_utf8(slice) {
                Ok(s) => Ok((s.to_string(), false)),
                Err(_) => Ok((String::from_utf8_lossy(slice).into_owned(), true)),
            }
        }
        "gb18030" | "gb2312" => {
            let (cow, _, had_errors) = GB18030.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        "gbk" => {
            let (cow, _, had_errors) = GBK.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        "big5" => {
            let (cow, _, had_errors) = BIG5.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        "utf-16le" => {
            let slice = bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes);
            let odd_tail = slice.len() % 2 != 0;
            let (cow, _, had_errors) = UTF_16LE.decode(slice);
            Ok((cow.into_owned(), had_errors || odd_tail))
        }
        "utf-16be" => {
            let slice = bytes.strip_prefix(&[0xFE, 0xFF]).unwrap_or(bytes);
            let odd_tail = slice.len() % 2 != 0;
            let (cow, _, had_errors) = UTF_16BE.decode(slice);
            Ok((cow.into_owned(), had_errors || odd_tail))
        }
        "utf-32le" => {
            let slice = bytes.strip_prefix(&[0xFF, 0xFE, 0x00, 0x00]).unwrap_or(bytes);
            Ok(decode_utf32(slice, true))
        }
        "utf-32be" => {
            let slice = bytes.strip_prefix(&[0x00, 0x00, 0xFE, 0xFF]).unwrap_or(bytes);
            Ok(decode_utf32(slice, false))
        }
        "shift_jis" => {
            let (cow, _, had_errors) = SHIFT_JIS.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        "euc-kr" => {
            let (cow, _, had_errors) = EUC_KR.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        "windows-1252" => {
            let (cow, _, had_errors) = WINDOWS_1252.decode(bytes);
            Ok((cow.into_owned(), had_errors))
        }
        _ => Err(format!("不支持的字符编码: {encoding_id}")),
    }
}

/// Encode text into raw bytes using the requested encoding identifier.
/// Returns `(bytes, had_unmappable, distinct_unmappable_chars)`.
pub fn encode_text(text: &str, encoding_id: &str) -> Result<(Vec<u8>, bool, Vec<String>), String> {
    let lower = encoding_id.to_ascii_lowercase();
    let rs_enc: Option<&'static Encoding> = match lower.as_str() {
        "gb18030" | "gb2312" => Some(GB18030),
        "gbk" => Some(GBK),
        "big5" => Some(BIG5),
        "shift_jis" => Some(SHIFT_JIS),
        "euc-kr" => Some(EUC_KR),
        "windows-1252" => Some(WINDOWS_1252),
        _ => None,
    };

    if let Some(enc) = rs_enc {
        let (cow, _, had_unmappable) = enc.encode(text);
        let mut unmappable = Vec::new();
        if had_unmappable {
            let mut seen = HashSet::new();
            for ch in text.chars() {
                if ch.is_ascii() || !seen.insert(ch) {
                    continue;
                }
                let mut buf = [0u8; 4];
                let (_, _, bad) = enc.encode(ch.encode_utf8(&mut buf));
                if bad {
                    unmappable.push(ch.to_string());
                    if unmappable.len() >= 20 {
                        break;
                    }
                }
            }
        }
        return Ok((cow.into_owned(), had_unmappable, unmappable));
    }

    match lower.as_str() {
        "utf-8" => Ok((text.as_bytes().to_vec(), false, Vec::new())),
        "utf-8-bom" => {
            let mut out = Vec::with_capacity(3 + text.len());
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(text.as_bytes());
            Ok((out, false, Vec::new()))
        }
        "utf-16le" | "utf-16be" => {
            let le = lower == "utf-16le";
            let mut out = Vec::with_capacity(2 + text.len() * 2);
            out.extend_from_slice(if le { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
            for unit in text.encode_utf16() {
                out.extend_from_slice(&if le {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
            Ok((out, false, Vec::new()))
        }
        "utf-32le" | "utf-32be" => {
            let le = lower == "utf-32le";
            let mut out = Vec::with_capacity(4 + text.len() * 4);
            out.extend_from_slice(if le {
                &[0xFF, 0xFE, 0x00, 0x00]
            } else {
                &[0x00, 0x00, 0xFE, 0xFF]
            });
            for ch in text.chars() {
                let v = ch as u32;
                out.extend_from_slice(&if le {
                    v.to_le_bytes()
                } else {
                    v.to_be_bytes()
                });
            }
            Ok((out, false, Vec::new()))
        }
        _ => Err(format!("不支持的字符编码: {encoding_id}")),
    }
}

fn file_modified_ms(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

/// Atomic write via same-directory temp file -> write_all -> sync_all -> rename.
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent: PathBuf = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled");

    let orig_meta = fs::metadata(path).ok();
    if let Some(meta) = &orig_meta {
        if meta.permissions().readonly() {
            return Err(format!("READONLY:文件 \"{}\" 为只读", path.display()));
        }
    }

    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{file_name}.pear-tmp-{}-{nonce}", std::process::id()));

    let write_res = (|| -> Result<(), String> {
        let mut f = fs::File::create(&tmp_path)
            .map_err(|e| format!("无法创建临时文件 \"{}\": {e}", tmp_path.display()))?;
        f.write_all(bytes)
            .map_err(|e| format!("无法写入临时文件 \"{}\": {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("无法同步临时文件 \"{}\": {e}", tmp_path.display()))?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    if let Some(meta) = &orig_meta {
        let _ = fs::set_permissions(&tmp_path, meta.permissions());
    }

    // Retry rename briefly on Windows to tolerate transient Defender/indexer sharing locks
    let mut last_err = None;
    for delay_ms in [0u64, 15, 40, 80] {
        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
        match fs::rename(&tmp_path, path) {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                let transient = matches!(e.raw_os_error(), Some(5) | Some(32))
                    || e.kind() == std::io::ErrorKind::PermissionDenied;
                last_err = Some(e);
                if !transient {
                    break;
                }
            }
        }
    }
    if let Some(e) = last_err {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("无法保存文件 \"{}\": {e}", path.display()));
    }
    Ok(())
}

pub fn read_file_auto(path_str: &str) -> Result<TextFilePayload, String> {
    let canonical = guard_path(Path::new(path_str), false)?;
    let display_path = strip_win_verbatim_prefix(&canonical);

    let meta = fs::metadata(&canonical)
        .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "FILE_TOO_LARGE:文件大小 {:.1} MB，超过 {} MB 安全上限，已拒绝打开",
            meta.len() as f64 / 1024.0 / 1024.0,
            MAX_FILE_BYTES / 1024 / 1024
        ));
    }

    let is_readonly = meta.permissions().readonly();
    let raw_bytes = fs::read(&canonical)
        .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
    let size_bytes = raw_bytes.len() as u64;
    let is_large_file = size_bytes >= LARGE_FILE_THRESHOLD_BYTES;

    let has_text_bom = raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        || raw_bytes.starts_with(&[0xFF, 0xFE])
        || raw_bytes.starts_with(&[0xFE, 0xFF])
        || raw_bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]);

    if !has_text_bom
        && detect_bomless_utf16(&raw_bytes).is_none()
        && looks_like_binary(&raw_bytes)
    {
        let fname = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&display_path);
        return Err(format!(
            "BINARY_FILE:\"{fname}\" 疑似二进制文件，已拒绝以纯文本方式打开"
        ));
    }

    let (decoded, encoding, had_decode_errors) = decode_bytes_auto(&raw_bytes);
    let (line_ending, has_mixed_line_endings) = detect_line_ending_detailed(&decoded);
    let content = normalize_to_lf(&decoded);

    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名")
        .to_string();

    Ok(TextFilePayload {
        path: display_path,
        file_name,
        content,
        encoding,
        line_ending: line_ending.to_string(),
        size_bytes,
        modified_ms: file_modified_ms(&canonical),
        is_large_file,
        is_readonly,
        had_decode_errors,
        has_mixed_line_endings,
    })
}

pub fn read_file_with_encoding(path_str: &str, encoding_id: &str) -> Result<TextFilePayload, String> {
    let canonical = guard_path(Path::new(path_str), false)?;
    let display_path = strip_win_verbatim_prefix(&canonical);

    let meta = fs::metadata(&canonical)
        .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "FILE_TOO_LARGE:文件大小 {:.1} MB，超过 {} MB 安全上限，已拒绝打开",
            meta.len() as f64 / 1024.0 / 1024.0,
            MAX_FILE_BYTES / 1024 / 1024
        ));
    }

    let is_readonly = meta.permissions().readonly();
    let raw_bytes = fs::read(&canonical)
        .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
    let size_bytes = raw_bytes.len() as u64;
    let is_large_file = size_bytes >= LARGE_FILE_THRESHOLD_BYTES;

    let (decoded, had_decode_errors) = decode_bytes_with_encoding(&raw_bytes, encoding_id)?;
    let (line_ending, has_mixed_line_endings) = detect_line_ending_detailed(&decoded);
    let content = normalize_to_lf(&decoded);

    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名")
        .to_string();

    Ok(TextFilePayload {
        path: display_path,
        file_name,
        content,
        encoding: encoding_id.to_ascii_lowercase(),
        line_ending: line_ending.to_string(),
        size_bytes,
        modified_ms: file_modified_ms(&canonical),
        is_large_file,
        is_readonly,
        had_decode_errors,
        has_mixed_line_endings,
    })
}

pub fn write_file_encoded(
    path_str: &str,
    content: &str,
    encoding_id: &str,
    line_ending: &str,
    options: &SaveOptions,
) -> Result<SaveFileResult, String> {
    let path = Path::new(path_str);
    guard_path(path, true)?;

    if !options.force_overwrite {
        if let (Some(exp_ms), Some(exp_size)) =
            (options.expected_modified_ms, options.expected_size_bytes)
        {
            if let Ok(meta) = fs::metadata(path) {
                let cur_ms = file_modified_ms(path).unwrap_or(0);
                if cur_ms != exp_ms || meta.len() != exp_size {
                    return Err(format!(
                        "EXTERNAL_MODIFIED:文件 \"{path_str}\" 已被外部程序修改"
                    ));
                }
            }
        }
    }

    let formatted = apply_line_ending(content, line_ending);
    let (bytes, had_unmappable_chars, unmappable_chars) = encode_text(&formatted, encoding_id)?;

    if had_unmappable_chars && !options.allow_unmappable {
        return Err(format!("UNMAPPABLE_CHARS:{}", unmappable_chars.join(" ")));
    }

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建目标目录 \"{}\": {e}", parent.display()))?;
        }
    }

    atomic_write(path, &bytes)?;

    let canonical_saved = path
        .canonicalize()
        .map(|p| strip_win_verbatim_prefix(&p))
        .unwrap_or_else(|_| path_str.to_string());

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名")
        .to_string();

    Ok(SaveFileResult {
        path: canonical_saved,
        file_name,
        bytes_written: bytes.len(),
        had_unmappable_chars,
        unmappable_chars,
        modified_ms: file_modified_ms(path),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_utf8_chinese_auto_detect() {
        let sample = "你好，梨简 PearEdit！\n极简纯文本编辑器。";
        let (decoded, enc, err) = decode_bytes_auto(sample.as_bytes());
        assert_eq!(enc, "utf-8");
        assert!(!err);
        assert_eq!(decoded, sample);
        assert_eq!(detect_line_ending(&decoded), "LF");
    }

    #[test]
    fn test_utf8_bom_roundtrip() {
        let sample = "带 BOM 的 UTF-8 中文内容\r\n第二行";
        let (encoded, unmappable, _) = encode_text(sample, "utf-8-bom").unwrap();
        assert!(!unmappable);
        assert!(encoded.starts_with(&[0xEF, 0xBB, 0xBF]));

        let (decoded, enc, err) = decode_bytes_auto(&encoded);
        assert_eq!(enc, "utf-8-bom");
        assert!(!err);
        assert_eq!(decoded, sample);
        assert_eq!(detect_line_ending(&decoded), "CRLF");
    }

    #[test]
    fn test_gbk_chinese_auto_detect_and_roundtrip() {
        let sample = "这是一份 Windows 记事本保存的 GBK 中文文档，价格 €100。\r\n包含常见中文标点、数字 12345 与英文 PearEdit。\r\n彻底告别中文乱码问题！";
        let (gbk_bytes, unmappable, _) = encode_text(sample, "gbk").unwrap();
        assert!(!unmappable);

        let (decoded, enc, err) = decode_bytes_auto(&gbk_bytes);
        assert_eq!(enc, "gbk");
        assert!(!err);
        assert_eq!(decoded, sample);
        assert_eq!(detect_line_ending(&decoded), "CRLF");
    }

    #[test]
    fn test_utf16_le_and_be_roundtrip() {
        let sample = "UTF-16 中文与 Emoji ✨ 测试\nLine 2";
        for enc_name in ["utf-16le", "utf-16be"] {
            let (encoded, unmappable, _) = encode_text(sample, enc_name).unwrap();
            assert!(!unmappable);
            let (decoded, detected, err) = decode_bytes_auto(&encoded);
            assert_eq!(detected, enc_name);
            assert!(!err);
            assert_eq!(decoded, sample);
        }
    }

    #[test]
    fn test_utf16_odd_byte_reports_error() {
        let mut bytes = vec![0xFF, 0xFE, b'A', 0x00, 0x42];
        let (_, enc, err) = decode_bytes_auto(&bytes);
        assert_eq!(enc, "utf-16le");
        assert!(err);
        bytes.pop();
        let (decoded, _, err2) = decode_bytes_auto(&bytes);
        assert!(!err2);
        assert_eq!(decoded, "A");
    }

    #[test]
    fn test_utf32_bom_not_misread_as_utf16() {
        let (encoded, unmappable, _) = encode_text("你好 UTF-32 ✨", "utf-32le").unwrap();
        assert!(!unmappable);
        let (decoded, enc, err) = decode_bytes_auto(&encoded);
        assert_eq!(enc, "utf-32le");
        assert!(!err);
        assert_eq!(decoded, "你好 UTF-32 ✨");
    }

    #[test]
    fn test_bomless_utf16_chinese_and_ascii_not_binary() {
        let sample = "这是一份没有 BOM 的 UTF-16 中文文档，内容足够长以便准确识别。";
        let mut bytes = Vec::new();
        for unit in sample.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(detect_bomless_utf16(&bytes), Some("utf-16le"));
        let (decoded, enc, err) = decode_bytes_auto(&bytes);
        assert_eq!(enc, "utf-16le");
        assert!(!err);
        assert_eq!(decoded, sample);

        let ascii_sample = "Hello BOM-less UTF-16LE text file!\r\nSecond line.";
        let mut ascii_bytes = Vec::new();
        for unit in ascii_sample.encode_utf16() {
            ascii_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(detect_bomless_utf16(&ascii_bytes), Some("utf-16le"));
    }

    #[test]
    fn test_binary_detection() {
        assert!(looks_like_binary(b"MZ\x90\x00\x03\x00\x00\x00"));
        assert!(looks_like_binary(b"\x89PNG\r\n\x1a\n\x00\x00"));
        assert!(!looks_like_binary("纯文本内容\n第二行".as_bytes()));
        assert!(!looks_like_binary(b"plain ascii text\n"));
    }

    #[test]
    fn test_unmappable_chars_collected_and_blocked() {
        let (_, had, chars) = encode_text("中文 😀 🚀 测试", "gbk").unwrap();
        assert!(had);
        assert_eq!(chars, vec!["😀".to_string(), "🚀".to_string()]);
    }

    #[test]
    fn test_line_ending_conversion_and_mixed_detection() {
        let lf = "a\nb\nc";
        assert_eq!(apply_line_ending(lf, "CRLF"), "a\r\nb\r\nc");
        assert_eq!(apply_line_ending(lf, "CR"), "a\rb\rc");
        assert_eq!(normalize_to_lf("a\r\nb\rc\n"), "a\nb\nc\n");

        let (dom, mixed) = detect_line_ending_detailed("a\r\nb\nc\r\n");
        assert_eq!(dom, "CRLF");
        assert!(mixed);

        let (dom2, mixed2) = detect_line_ending_detailed("a\r\nb\r\n");
        assert_eq!(dom2, "CRLF");
        assert!(!mixed2);
    }

    #[test]
    fn test_atomic_write_and_external_conflict_detection() {
        let dir = std::env::temp_dir().join(format!("pear-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.txt");
        let path_str = path.to_string_lossy().into_owned();

        let r1 = write_file_encoded(&path_str, "第一版", "utf-8", "LF", &SaveOptions::default())
            .unwrap();

        fs::write(&path, "外部编辑器写入了新的内容").unwrap();

        let opts = SaveOptions {
            expected_modified_ms: r1.modified_ms,
            expected_size_bytes: Some(r1.bytes_written as u64),
            ..Default::default()
        };
        let conflict = write_file_encoded(&path_str, "第二版", "utf-8", "LF", &opts);
        assert!(conflict.unwrap_err().starts_with("EXTERNAL_MODIFIED:"));

        let force_opts = SaveOptions {
            force_overwrite: true,
            ..Default::default()
        };
        write_file_encoded(&path_str, "第二版", "utf-8", "LF", &force_opts).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "第二版");

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .map(|entry| entry.file_name().to_string_lossy().contains("pear-tmp"))
                    .unwrap_or(false)
            })
            .collect();
        assert!(leftovers.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_unmappable_blocks_disk_write_until_allowed() {
        let dir = std::env::temp_dir().join(format!("pear-lossy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("gbk.txt");
        let path_str = path.to_string_lossy().into_owned();

        write_file_encoded(&path_str, "原始内容", "gbk", "CRLF", &SaveOptions::default()).unwrap();
        let before = fs::read(&path).unwrap();

        let err = write_file_encoded(&path_str, "含表情 😀", "gbk", "CRLF", &SaveOptions::default())
            .unwrap_err();
        assert!(err.starts_with("UNMAPPABLE_CHARS:"));
        assert_eq!(fs::read(&path).unwrap(), before);

        let _ = fs::remove_dir_all(&dir);
    }
}
