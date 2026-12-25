use chardetng::EncodingDetector;
use encoding_rs::{BIG5, EUC_KR, Encoding, GB18030, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE, WINDOWS_1252};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

pub const LARGE_FILE_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB hard safety cap
const FULL_HASH_LIMIT_BYTES: u64 = 16 * 1024 * 1024; // Full SHA-256 up to 16 MB; sampled above
const SAMPLED_CHUNK_BYTES: usize = 64 * 1024;

static TMP_NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);
static PATH_WRITE_LOCKS: OnceLock<Mutex<HashMap<String, Weak<Mutex<()>>>>> = OnceLock::new();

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
    pub content_hash: String,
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
    pub actual_saved_content: Option<String>,
    pub modified_ms: Option<u64>,
    pub content_hash: String,
}

#[derive(Debug, Clone, Default)]
pub struct SaveOptions {
    pub expected_exists: bool,
    pub expected_modified_ms: Option<u64>,
    pub expected_size_bytes: Option<u64>,
    pub expected_content_hash: Option<String>,
    pub force_overwrite: bool,
    pub allow_unmappable: bool,
}

/// Self-contained FIPS 180-4 SHA-256 implementation (zero external crate dependencies).
struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                Self::compress(&mut self.state, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bits = self.total_bits;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            Self::compress(&mut self.state, &block);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bits.to_be_bytes());
        let block = self.buf;
        Self::compress(&mut self.state, &block);

        let mut hex = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write as _;
            let _ = write!(&mut hex, "{word:08x}");
        }
        hex
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize_hex()
}

/// Compute a reliable content fingerprint for conflict detection:
/// - Full SHA-256 for files <= 16 MB
/// - Length + 3-region (head/middle/tail 64 KB) SHA-256 for files > 16 MB
pub fn compute_bytes_fingerprint(bytes: &[u8]) -> String {
    if (bytes.len() as u64) <= FULL_HASH_LIMIT_BYTES {
        return format!("sha256:{}", sha256_hex(bytes));
    }
    let len = bytes.len();
    let mid_start = (len / 2).saturating_sub(SAMPLED_CHUNK_BYTES / 2);
    let tail_start = len.saturating_sub(SAMPLED_CHUNK_BYTES);
    let mut h = Sha256::new();
    h.update(&(len as u64).to_le_bytes());
    h.update(&bytes[..SAMPLED_CHUNK_BYTES.min(len)]);
    h.update(&bytes[mid_start..(mid_start + SAMPLED_CHUNK_BYTES).min(len)]);
    h.update(&bytes[tail_start..]);
    format!("sampled-sha256:{}", h.finalize_hex())
}

fn compute_file_fingerprint(path: &Path, file_len: u64) -> Result<String, String> {
    if file_len <= FULL_HASH_LIMIT_BYTES {
        let raw = fs::read(path)
            .map_err(|e| format!("METADATA_ERROR:无法读取目标文件进行冲突校验: {e}"))?;
        return Ok(compute_bytes_fingerprint(&raw));
    }
    let mut f = fs::File::open(path)
        .map_err(|e| format!("METADATA_ERROR:无法打开目标文件进行冲突校验: {e}"))?;
    let mut buf = vec![0u8; SAMPLED_CHUNK_BYTES];
    let mut h = Sha256::new();
    h.update(&file_len.to_le_bytes());

    let n1 = f
        .read(&mut buf)
        .map_err(|e| format!("METADATA_ERROR:无法读取目标文件头部: {e}"))?;
    h.update(&buf[..n1]);

    let mid_pos = (file_len / 2).saturating_sub((SAMPLED_CHUNK_BYTES / 2) as u64);
    f.seek(SeekFrom::Start(mid_pos))
        .map_err(|e| format!("METADATA_ERROR:无法定位目标文件中部: {e}"))?;
    let n2 = f
        .read(&mut buf)
        .map_err(|e| format!("METADATA_ERROR:无法读取目标文件中部: {e}"))?;
    h.update(&buf[..n2]);

    let tail_pos = file_len.saturating_sub(SAMPLED_CHUNK_BYTES as u64);
    f.seek(SeekFrom::Start(tail_pos))
        .map_err(|e| format!("METADATA_ERROR:无法定位目标文件尾部: {e}"))?;
    let n3 = f
        .read(&mut buf)
        .map_err(|e| format!("METADATA_ERROR:无法读取目标文件尾部: {e}"))?;
    h.update(&buf[..n3]);

    Ok(format!("sampled-sha256:{}", h.finalize_hex()))
}

fn acquire_path_lock(canonical_path: &Path) -> Arc<Mutex<()>> {
    let key = strip_win_verbatim_prefix(canonical_path)
        .replace('/', "\\")
        .to_lowercase();
    let map_lock = PATH_WRITE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map_lock.lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let new_lock = Arc::new(Mutex::new(()));
    map.insert(key, Arc::downgrade(&new_lock));
    new_lock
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

fn meta_modified_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

fn file_modified_ms(path: &Path) -> Option<u64> {
    fs::metadata(path).ok().and_then(|m| meta_modified_ms(&m))
}

/// Read file bytes while verifying pre/post metadata consistency to avoid torn reads
/// if another process is actively writing the file.
fn read_file_consistent(canonical: &Path, display_path: &str) -> Result<(Vec<u8>, fs::Metadata), String> {
    for attempt in 0..2 {
        let meta_before = fs::metadata(canonical)
            .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
        if meta_before.len() > MAX_FILE_BYTES {
            return Err(format!(
                "FILE_TOO_LARGE:文件大小 {:.1} MB，超过 {} MB 安全上限，已拒绝打开",
                meta_before.len() as f64 / 1024.0 / 1024.0,
                MAX_FILE_BYTES / 1024 / 1024
            ));
        }

        let raw_bytes = fs::read(canonical)
            .map_err(|e| format!("无法读取文件 \"{display_path}\": {e}"))?;
        let meta_after = fs::metadata(canonical)
            .map_err(|e| format!("无法验证文件 \"{display_path}\" 读取后状态: {e}"))?;

        if raw_bytes.len() as u64 == meta_after.len()
            && meta_before.len() == meta_after.len()
            && meta_modified_ms(&meta_before) == meta_modified_ms(&meta_after)
        {
            return Ok((raw_bytes, meta_after));
        }
        if attempt == 0 {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
    Err(format!(
        "文件 \"{display_path}\" 正在被其他程序持续写入，请稍后重试打开"
    ))
}

/// Verify that the target file still matches the editor's last-known baseline.
/// Returns `Ok(true)` if the target exists and matches, `Ok(false)` if it is a new file,
/// or a structured error (`EXTERNAL_DELETED:`, `EXTERNAL_MODIFIED:`, `READONLY:`, `METADATA_ERROR:`).
fn verify_target_state(path: &Path, options: &SaveOptions) -> Result<bool, String> {
    let has_expectations = options.expected_exists
        || options.expected_modified_ms.is_some()
        || options.expected_size_bytes.is_some()
        || options.expected_content_hash.is_some();

    match fs::metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if !options.force_overwrite && has_expectations {
                return Err(format!(
                    "EXTERNAL_DELETED:文件 \"{}\" 已被外部程序删除或移动",
                    path.display()
                ));
            }
            Ok(false)
        }
        Err(e) => Err(format!(
            "METADATA_ERROR:无法读取目标文件 \"{}\" 状态: {e}",
            path.display()
        )),
        Ok(meta) => {
            if meta.permissions().readonly() {
                return Err(format!("READONLY:文件 \"{}\" 为只读", path.display()));
            }
            if !options.force_overwrite {
                if let Some(exp_size) = options.expected_size_bytes {
                    if meta.len() != exp_size {
                        return Err(format!(
                            "EXTERNAL_MODIFIED:文件 \"{}\" 大小已变化，已被外部程序修改",
                            path.display()
                        ));
                    }
                }
                if let Some(exp_ms) = options.expected_modified_ms {
                    let cur_ms = meta_modified_ms(&meta).ok_or_else(|| {
                        format!(
                            "METADATA_ERROR:无法获取目标文件 \"{}\" 修改时间",
                            path.display()
                        )
                    })?;
                    if cur_ms != exp_ms {
                        return Err(format!(
                            "EXTERNAL_MODIFIED:文件 \"{}\" 修改时间已变化，已被外部程序修改",
                            path.display()
                        ));
                    }
                }
                if let Some(ref exp_hash) = options.expected_content_hash {
                    if !exp_hash.is_empty() {
                        let cur_hash = compute_file_fingerprint(path, meta.len())?;
                        if cur_hash != *exp_hash {
                            return Err(format!(
                                "EXTERNAL_MODIFIED:文件 \"{}\" 内容指纹已变化，已被外部程序修改",
                                path.display()
                            ));
                        }
                    }
                }
            }
            Ok(true)
        }
    }
}

fn create_exclusive_temp_file(parent: &Path, file_name: &str) -> Result<(PathBuf, fs::File), String> {
    let pid = std::process::id();
    for _ in 0..16 {
        let seq = TMP_NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let candidate = parent.join(format!(".{file_name}.pear-tmp-{pid}-{seq}-{nanos}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(format!(
                    "无法创建独占临时文件 \"{}\": {e}",
                    candidate.display()
                ));
            }
        }
    }
    Err(format!(
        "无法在目标目录 \"{}\" 中分配唯一临时文件名",
        parent.display()
    ))
}

fn cleanup_temp_file(tmp_path: &Path) -> Option<String> {
    match fs::remove_file(tmp_path) {
        Ok(()) => None,
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => Some(format!("清理临时文件 \"{}\" 失败: {e}", tmp_path.display())),
    }
}

#[cfg(target_os = "windows")]
fn replace_existing_windows(target: &Path, replacement: &Path) -> Result<(), (u32, String)> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_WRITE_THROUGH};

    let target_w: Vec<u16> = target.as_os_str().to_string_lossy().encode_utf16().chain([0]).collect();
    let repl_w: Vec<u16> = replacement
        .as_os_str()
        .to_string_lossy()
        .encode_utf16()
        .chain([0])
        .collect();

    let mut last_err: Option<(u32, String)> = None;
    for delay_ms in [0u64, 15, 40, 80] {
        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
        let res = unsafe {
            ReplaceFileW(
                PCWSTR(target_w.as_ptr()),
                PCWSTR(repl_w.as_ptr()),
                PCWSTR::null(),
                REPLACEFILE_WRITE_THROUGH,
                None,
                None,
            )
        };
        match res {
            Ok(()) => return Ok(()),
            Err(e) => {
                let win32_code = (e.code().0 as u32) & 0xFFFF;
                let msg = e.message().to_string();
                let transient = matches!(win32_code, 5 | 32);
                last_err = Some((win32_code, msg));
                if !transient {
                    break;
                }
            }
        }
    }
    Err(last_err.unwrap_or((0, "未知替换错误".to_string())))
}

fn rename_new_file_with_retry(tmp_path: &Path, path: &Path) -> Result<(), String> {
    let mut last_err = None;
    for delay_ms in [0u64, 15, 40, 80] {
        if delay_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
        match fs::rename(tmp_path, path) {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                let transient = matches!(e.raw_os_error(), Some(5) | Some(32))
                    || e.kind() == ErrorKind::PermissionDenied;
                last_err = Some(e);
                if !transient {
                    break;
                }
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!("无法保存文件 \"{}\": {e}", path.display()));
    }
    Ok(())
}

/// Atomic write via exclusive same-directory temp file -> write_all -> sync_all ->
/// pre-commit re-verification -> native replacement.
/// On Windows, existing targets use `ReplaceFileW(..., REPLACEFILE_WRITE_THROUGH)` to preserve
/// NTFS DACL/ACL, owner, creation time, ADS, and file attributes without deleting the original.
fn atomic_write(path: &Path, bytes: &[u8], options: &SaveOptions) -> Result<(), String> {
    let parent: PathBuf = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled");

    let (tmp_path, mut tmp_file) = create_exclusive_temp_file(&parent, file_name)?;

    let write_res = (|| -> Result<(), String> {
        tmp_file
            .write_all(bytes)
            .map_err(|e| format!("无法写入临时文件 \"{}\": {e}", tmp_path.display()))?;
        tmp_file
            .sync_all()
            .map_err(|e| format!("无法同步临时文件 \"{}\": {e}", tmp_path.display()))?;
        Ok(())
    })();
    // Close temp file handle before atomic replacement (required on Windows)
    drop(tmp_file);

    if let Err(e) = write_res {
        if let Some(clean_err) = cleanup_temp_file(&tmp_path) {
            return Err(format!("{e}（{clean_err}）"));
        }
        return Err(e);
    }

    // Pre-commit re-verification shrinks the TOCTOU window immediately before replace
    let target_exists = match verify_target_state(path, options) {
        Ok(exists) => exists,
        Err(e) => {
            if let Some(clean_err) = cleanup_temp_file(&tmp_path) {
                return Err(format!("{e}（{clean_err}）"));
            }
            return Err(e);
        }
    };

    if target_exists {
        #[cfg(target_os = "windows")]
        {
            if let Err((code, msg)) = replace_existing_windows(path, &tmp_path) {
                let clean_note = cleanup_temp_file(&tmp_path);
                if code == 2 && !options.force_overwrite {
                    let base = format!(
                        "EXTERNAL_DELETED:文件 \"{}\" 在保存提交前已被外部程序删除或移动",
                        path.display()
                    );
                    return Err(match clean_note {
                        Some(n) => format!("{base}（{n}）"),
                        None => base,
                    });
                }
                let base = format!(
                    "无法原子替换文件 \"{}\" (Win32 错误 {code}: {msg})，原文件未受损",
                    path.display()
                );
                return Err(match clean_note {
                    Some(n) => format!("{base}（{n}）"),
                    None => base,
                });
            }
            return Ok(());
        }

        #[cfg(not(target_os = "windows"))]
        {
            if let Ok(meta) = fs::metadata(path) {
                let _ = fs::set_permissions(&tmp_path, meta.permissions());
            }
            if let Err(e) = rename_new_file_with_retry(&tmp_path, path) {
                if let Some(clean_err) = cleanup_temp_file(&tmp_path) {
                    return Err(format!("{e}（{clean_err}）"));
                }
                return Err(e);
            }
            return Ok(());
        }
    }

    // Target does not exist yet (Save As new file or explicitly confirmed recreation)
    if let Err(e) = rename_new_file_with_retry(&tmp_path, path) {
        if let Some(clean_err) = cleanup_temp_file(&tmp_path) {
            return Err(format!("{e}（{clean_err}）"));
        }
        return Err(e);
    }
    Ok(())
}

pub fn read_file_auto(path_str: &str) -> Result<TextFilePayload, String> {
    let canonical = guard_path(Path::new(path_str), false)?;
    let display_path = strip_win_verbatim_prefix(&canonical);

    let (raw_bytes, meta) = read_file_consistent(&canonical, &display_path)?;
    let is_readonly = meta.permissions().readonly();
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

    let content_hash = compute_bytes_fingerprint(&raw_bytes);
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
        modified_ms: meta_modified_ms(&meta),
        content_hash,
        is_large_file,
        is_readonly,
        had_decode_errors,
        has_mixed_line_endings,
    })
}

pub fn read_file_with_encoding(path_str: &str, encoding_id: &str) -> Result<TextFilePayload, String> {
    let canonical = guard_path(Path::new(path_str), false)?;
    let display_path = strip_win_verbatim_prefix(&canonical);

    let (raw_bytes, meta) = read_file_consistent(&canonical, &display_path)?;
    let is_readonly = meta.permissions().readonly();
    let size_bytes = raw_bytes.len() as u64;
    let is_large_file = size_bytes >= LARGE_FILE_THRESHOLD_BYTES;

    let content_hash = compute_bytes_fingerprint(&raw_bytes);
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
        modified_ms: meta_modified_ms(&meta),
        content_hash,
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
    let guarded = guard_path(path, true)?;

    // Serialize concurrent saves targeting the same normalized path at the Rust layer
    let path_lock = acquire_path_lock(&guarded);
    let _write_guard = path_lock.lock().unwrap_or_else(|e| e.into_inner());

    // Initial conflict/deletion/metadata verification before encoding or creating temp files
    let _ = verify_target_state(path, options)?;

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

    atomic_write(path, &bytes, options)?;
    let content_hash = compute_bytes_fingerprint(&bytes);

    let canonical_saved = path
        .canonicalize()
        .map(|p| strip_win_verbatim_prefix(&p))
        .unwrap_or_else(|_| path_str.to_string());

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("未命名")
        .to_string();

    let actual_saved_content = if had_unmappable_chars && options.allow_unmappable {
        decode_bytes_with_encoding(&bytes, encoding_id)
            .ok()
            .map(|(decoded, _)| normalize_to_lf(&decoded))
    } else {
        None
    };

    Ok(SaveFileResult {
        path: canonical_saved,
        file_name,
        bytes_written: bytes.len(),
        had_unmappable_chars,
        unmappable_chars,
        actual_saved_content,
        modified_ms: file_modified_ms(path),
        content_hash,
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

    #[test]
    fn test_sha256_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn test_same_size_same_tick_external_edit_detected_by_hash() {
        let dir = std::env::temp_dir().join(format!("pear-hash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("same-size.txt");
        let path_str = path.to_string_lossy().into_owned();

        let r1 = write_file_encoded(&path_str, "AAAA", "utf-8", "LF", &SaveOptions::default()).unwrap();
        // External modification with identical byte length (4 bytes), potentially same ms tick
        fs::write(&path, "BBBB").unwrap();

        let opts = SaveOptions {
            expected_exists: true,
            expected_modified_ms: None, // Even without mtime check, hash catches it!
            expected_size_bytes: Some(r1.bytes_written as u64),
            expected_content_hash: Some(r1.content_hash.clone()),
            ..Default::default()
        };
        let err = write_file_encoded(&path_str, "CCCC", "utf-8", "LF", &opts).unwrap_err();
        assert!(err.starts_with("EXTERNAL_MODIFIED:"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "BBBB");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_external_deletion_rejected_until_confirmed() {
        let dir = std::env::temp_dir().join(format!("pear-del-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("deleted.txt");
        let path_str = path.to_string_lossy().into_owned();

        let r1 = write_file_encoded(&path_str, "hello", "utf-8", "LF", &SaveOptions::default()).unwrap();
        fs::remove_file(&path).unwrap();

        let opts = SaveOptions {
            expected_exists: true,
            expected_modified_ms: r1.modified_ms,
            expected_size_bytes: Some(r1.bytes_written as u64),
            expected_content_hash: Some(r1.content_hash),
            ..Default::default()
        };
        let err = write_file_encoded(&path_str, "updated", "utf-8", "LF", &opts).unwrap_err();
        assert!(err.starts_with("EXTERNAL_DELETED:"));
        assert!(!path.exists());

        // Explicit force_overwrite recreates only when user confirms
        let force = SaveOptions {
            force_overwrite: true,
            ..Default::default()
        };
        write_file_encoded(&path_str, "updated", "utf-8", "LF", &force).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "updated");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_readonly_target_fails_without_losing_original() {
        let dir = std::env::temp_dir().join(format!("pear-ro-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("readonly.txt");
        let path_str = path.to_string_lossy().into_owned();

        write_file_encoded(&path_str, "keep-me", "utf-8", "LF", &SaveOptions::default()).unwrap();
        let mut perms = fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&path, perms).unwrap();

        let err = write_file_encoded(
            &path_str,
            "overwrite",
            "utf-8",
            "LF",
            &SaveOptions {
                force_overwrite: true,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(err.starts_with("READONLY:"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep-me");

        // Restore writable bit so cleanup succeeds
        let mut perms2 = fs::metadata(&path).unwrap().permissions();
        perms2.set_readonly(false);
        fs::set_permissions(&path, perms2).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_concurrent_same_path_writes_serialized() {
        let dir = std::env::temp_dir().join(format!("pear-conc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("concurrent.txt");
        let path_str = path.to_string_lossy().into_owned();

        write_file_encoded(&path_str, "init", "utf-8", "LF", &SaveOptions::default()).unwrap();

        let mut handles = Vec::new();
        for i in 0..8 {
            let p = path_str.clone();
            handles.push(std::thread::spawn(move || {
                let body = format!("writer-{i}-payload");
                write_file_encoded(
                    &p,
                    &body,
                    "utf-8",
                    "LF",
                    &SaveOptions {
                        force_overwrite: true,
                        ..Default::default()
                    },
                )
            }));
        }
        for h in handles {
            h.join().unwrap().unwrap();
        }
        let final_text = fs::read_to_string(&path).unwrap();
        assert!(final_text.starts_with("writer-") && final_text.ends_with("-payload"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_windows_replace_file_preserves_custom_acl() {
        let dir = std::env::temp_dir().join(format!("pear-acl-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("custom-acl.txt");
        let path_str = path.to_string_lossy().into_owned();

        let r1 = write_file_encoded(&path_str, "before-acl", "utf-8", "CRLF", &SaveOptions::default()).unwrap();

        // Disable inheritance & add an explicit Read ACE for Builtin\Users (*S-1-5-32-545)
        let status = std::process::Command::new("icacls")
            .arg(&path)
            .arg("/inheritance:d")
            .arg("/grant:r")
            .arg("*S-1-5-32-545:(R)")
            .status()
            .expect("icacls should run on Windows");
        assert!(status.success());

        let acl_before = std::process::Command::new("icacls")
            .arg(&path)
            .output()
            .unwrap()
            .stdout;

        // Replace via write_file_encoded (uses ReplaceFileW)
        let opts = SaveOptions {
            expected_exists: true,
            expected_modified_ms: r1.modified_ms,
            expected_size_bytes: Some(r1.bytes_written as u64),
            expected_content_hash: Some(r1.content_hash),
            ..Default::default()
        };
        write_file_encoded(&path_str, "after-acl-preserved", "utf-8", "CRLF", &opts).unwrap();

        let acl_after = std::process::Command::new("icacls")
            .arg(&path)
            .output()
            .unwrap()
            .stdout;

        assert_eq!(acl_before, acl_after, "NTFS DACL must be preserved across ReplaceFileW");
        assert_eq!(fs::read_to_string(&path).unwrap(), "after-acl-preserved");

        let _ = fs::remove_dir_all(&dir);
    }
}
