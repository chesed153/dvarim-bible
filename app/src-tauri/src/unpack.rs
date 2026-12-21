//! 안드로이드 자료 풀기: APK 안의 `assets/data/manifest.json`과 zstd로 미리 압축한 DB(`*.db.zst`, 무압축 stored 항목)를
//! 앱 데이터 폴더의 `data/`로 풀어 낸다. 묶음은 `tools/android_pack.py`가 만든다.
//!
//! 짜임
//! - APK를 zip으로 직접 연다(AssetManager/JNI를 쓰지 않음). 항목을 스트림으로 읽어 zstd로 풀면서 `이름.part`에 쓰고,
//!   크기·sha256이 manifest와 맞으면 fsync 후 이름을 바꾼다. 통째로 메모리에 올리지 않는다(1MB 버퍼).
//! - 다 풀리면 `data/installed.json`에 묶음 id를 적는다. 다음 실행 때 id와 파일 크기가 맞으면 그냥 지나간다.
//! - 도중에 실패하거나 앱이 죽으면 처음부터 다시 푼다(이어 풀기 없음). `user.db`는 손대지 않는다.
//! - 진행(`done`/`total`, 풀린 크기 기준)은 원자 변수로 화면의 `prep` 물음에 알려 준다.
//!
//! 운영체제에 묶이지 않는 코드라 윈도우에서 `cargo test`로 시험한다. 안드로이드 전용은 lib.rs의 얇은 부분뿐이다.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering::SeqCst};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// APK 안 manifest 자리
pub const MANIFEST_ENTRY: &str = "assets/data/manifest.json";
/// 풀어 낸 묶음의 id를 적어 두는 파일
pub const INSTALLED: &str = "installed.json";
/// zstd 창 한도(2^27 = 128MB). android_pack.py의 WINDOW_LOG와 같아야 한다.
pub const WINDOW_LOG_MAX: u32 = 27;
const FORMAT: u32 = 1;
const BUF: usize = 1 << 20;
/// 다 풀고도 남아야 할 여유(내 기록·저널 등)
const MARGIN: u64 = 64 << 20;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileEntry {
    /// 풀어 낼 이름(data 폴더 안, 예: dvarim.db)
    pub name: String,
    /// APK assets/ 아래 자리(예: data/dvarim.db.zst)
    pub asset: String,
    /// 풀린 크기
    pub size: u64,
    /// 풀린 내용의 sha256(소문자 16진)
    pub sha256: String,
    /// 압축 크기(참고용)
    #[serde(default)]
    pub zsize: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(default = "format_one")]
    pub format: u32,
    pub id: String,
    pub files: Vec<FileEntry>,
}

fn format_one() -> u32 {
    FORMAT
}

impl Manifest {
    pub fn parse(text: &str) -> Result<Manifest, String> {
        let m: Manifest = serde_json::from_str(text).map_err(|e| format!("manifest.json을 읽지 못했습니다: {e}"))?;
        if m.format != FORMAT {
            return Err(format!("manifest 형식 {}은 이 앱이 모릅니다", m.format));
        }
        if m.id.trim().is_empty() || m.files.is_empty() {
            return Err("manifest에 id나 파일 목록이 없습니다".into());
        }
        for (i, f) in m.files.iter().enumerate() {
            // 이름은 data 폴더 안의 맨 파일 이름만. 내 기록(user.db)과 설치 표시는 덮어쓰지 않는다.
            let plain = !f.name.is_empty() && !f.name.contains(['/', '\\', ':']) && f.name != "." && f.name != "..";
            if !plain || f.name.eq_ignore_ascii_case("user.db") || f.name == INSTALLED || f.name.ends_with(".part") {
                return Err(format!("manifest의 파일 이름이 올바르지 않습니다: {}", f.name));
            }
            if f.asset.starts_with('/') || f.asset.split('/').any(|s| s == "..") {
                return Err(format!("manifest의 자산 자리가 올바르지 않습니다: {}", f.asset));
            }
            if f.sha256.len() != 64 || !f.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(format!("manifest의 sha256이 올바르지 않습니다: {}", f.name));
            }
            if m.files[..i].iter().any(|g| g.name.eq_ignore_ascii_case(&f.name)) {
                return Err(format!("manifest에 같은 이름이 두 번 있습니다: {}", f.name));
            }
        }
        Ok(m)
    }

    pub fn total(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

// ---------------------------------------------------------------- 진행 상태

const IDLE: u8 = 0;
const WORKING: u8 = 1;
const READY: u8 = 2;
const ERROR: u8 = 3;

/// 화면에 알려 줄 진행 상태. 일꾼 스레드와 `prep` 물음이 함께 본다.
pub struct Progress {
    state: AtomicU8,
    pub done: AtomicU64,
    pub total: AtomicU64,
    msg: Mutex<Option<String>>,
    cv: Condvar,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Snapshot {
    pub state: &'static str,
    pub done: u64,
    pub total: u64,
    pub msg: Option<String>,
}

impl Default for Progress {
    fn default() -> Self {
        Progress { state: AtomicU8::new(IDLE), done: AtomicU64::new(0), total: AtomicU64::new(0), msg: Mutex::new(None), cv: Condvar::new() }
    }
}

impl Progress {
    /// 처음이거나(retry와 상관없이) 오류 뒤 retry면 일을 맡고 true. 이미 하는 중이거나 끝났으면 false.
    pub fn begin(&self, retry: bool) -> bool {
        let ok = self.state.compare_exchange(IDLE, WORKING, SeqCst, SeqCst).is_ok()
            || (retry && self.state.compare_exchange(ERROR, WORKING, SeqCst, SeqCst).is_ok());
        if ok {
            self.done.store(0, SeqCst);
            self.total.store(0, SeqCst);
            *self.msg.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        ok
    }

    pub fn finish(&self, r: Result<(), String>) {
        let mut m = self.msg.lock().unwrap_or_else(|e| e.into_inner());
        match r {
            Ok(()) => {
                *m = None;
                self.state.store(READY, SeqCst);
            }
            Err(e) => {
                *m = Some(e);
                self.state.store(ERROR, SeqCst);
            }
        }
        self.cv.notify_all();
    }

    /// 일이 끝날 때까지(또는 max 동안) 기다린다. 금방 끝나는 경우(이미 풀려 있음) 화면이 400ms를 더 기다리지 않게.
    pub fn wait(&self, max: Duration) {
        let end = Instant::now() + max;
        let mut m = self.msg.lock().unwrap_or_else(|e| e.into_inner());
        while self.state.load(SeqCst) == WORKING {
            let now = Instant::now();
            if now >= end {
                break;
            }
            m = self.cv.wait_timeout(m, end - now).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let msg = self.msg.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let state = match self.state.load(SeqCst) {
            READY => "ready",
            ERROR => "error",
            _ => "working",
        };
        Snapshot { state, done: self.done.load(SeqCst), total: self.total.load(SeqCst), msg }
    }
}

/// 일을 맡을 수 있으면 백그라운드 스레드에서 job을 돌린다. 패닉도 오류로 바꿔 알린다.
pub fn start<F>(p: &Arc<Progress>, retry: bool, job: F)
where
    F: FnOnce(&Progress) -> Result<(), String> + Send + 'static,
{
    if !p.begin(retry) {
        return;
    }
    let p2 = p.clone();
    let spawned = std::thread::Builder::new().name("dvarim-unpack".into()).spawn(move || {
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(&p2))).unwrap_or_else(|_| Err("자료를 준비하다가 멈췄습니다".into()));
        p2.finish(r);
    });
    if let Err(e) = spawned {
        p.finish(Err(format!("일꾼 스레드를 만들지 못했습니다: {e}")));
    }
}

// ---------------------------------------------------------------- APK 찾기

/// 이 앱의 APK 경로를 찾는다.
/// 1) 환경 변수 DVARIM_APK(MainActivity가 `Os.setenv`로 넣음)
/// 2) /proc/self/maps에서 이 라이브러리(anchor 주소)가 사상된 파일 → 그 앱 폴더의 base.apk
///    (`.../lib/arm64/libdvarim_lib.so`로 풀려 있든, `.../base.apk`나 `split_config.arm64_v8a.apk` 안에서 바로 읽히든)
/// 3) maps에서 `/{identifier}-.../base.apk` 꼴의 줄
pub fn find_apk(env: Option<std::ffi::OsString>, maps: Option<&str>, anchor: usize, identifier: &str, is_file: &dyn Fn(&str) -> bool) -> Result<PathBuf, String> {
    let mut why = Vec::new();
    match env {
        Some(v) if !v.is_empty() => {
            let s = v.to_string_lossy().to_string();
            if is_file(&s) {
                return Ok(PathBuf::from(s));
            }
            why.push(format!("DVARIM_APK({s}) 파일이 없음"));
        }
        _ => why.push("DVARIM_APK 없음".to_string()),
    }
    let Some(maps) = maps else {
        why.push("/proc/self/maps를 읽지 못함".to_string());
        return Err(format!("APK 위치를 찾지 못했습니다({})", why.join(", ")));
    };
    let lines: Vec<(usize, usize, &str)> = maps.lines().filter_map(parse_maps_line).collect();
    // 2) 이 라이브러리가 사상된 파일에서 위로 올라가며 base.apk를 찾는다
    if let Some(&(_, _, path)) = lines.iter().find(|(a, z, _)| *a <= anchor && anchor < *z) {
        if path.ends_with("/base.apk") && is_file(path) {
            return Ok(PathBuf::from(path));
        }
        let mut cur = path;
        while let Some(i) = cur.rfind('/') {
            cur = &cur[..i];
            if cur.is_empty() {
                break;
            }
            let cand = format!("{cur}/base.apk");
            if is_file(&cand) {
                return Ok(PathBuf::from(cand));
            }
        }
        why.push(format!("{path} 근처에 base.apk가 없음"));
    } else {
        why.push("maps에서 이 라이브러리를 못 찾음".to_string());
    }
    // 3) 앱 식별자로 찾기
    let key = format!("/{identifier}-");
    if let Some(&(_, _, path)) = lines.iter().find(|(_, _, p)| p.contains(&key) && p.ends_with("/base.apk") && is_file(p)) {
        return Ok(PathBuf::from(path));
    }
    Err(format!("APK 위치를 찾지 못했습니다({})", why.join(", ")))
}

/// `7f12-7f34 r-xp 00000000 fd:01 1234   /data/app/.../base.apk` → (시작, 끝, 경로)
fn parse_maps_line(line: &str) -> Option<(usize, usize, &str)> {
    let mut it = line.split_ascii_whitespace();
    let range = it.next()?;
    for _ in 0..4 {
        it.next()?;
    }
    let first = it.next()?;
    // 경로는 다섯째 칸 뒤 나머지 전부(드물게 공백이 있을 수 있음)
    let start = first.as_ptr() as usize - line.as_ptr() as usize;
    let path = line[start..].trim_end();
    let path = path.strip_suffix(" (deleted)").unwrap_or(path);
    if !path.starts_with('/') {
        return None;
    }
    let (a, z) = range.split_once('-')?;
    Some((usize::from_str_radix(a, 16).ok()?, usize::from_str_radix(z, 16).ok()?, path))
}

// ---------------------------------------------------------------- 풀기

#[derive(Debug, Serialize, Deserialize)]
struct Installed {
    id: String,
    files: Vec<FileEntry>,
}

fn read_installed(dir: &Path) -> Option<Installed> {
    serde_json::from_str(&fs::read_to_string(dir.join(INSTALLED)).ok()?).ok()
}

/// 이미 이 묶음이 다 풀려 있는가(id 같고, 파일이 다 있고 크기가 맞음)
pub fn is_installed(dir: &Path, m: &Manifest) -> bool {
    match read_installed(dir) {
        Some(i) if i.id == m.id => m.files.iter().all(|f| fs::metadata(dir.join(&f.name)).map(|md| md.is_file() && md.len() == f.size).unwrap_or(false)),
        _ => false,
    }
}

/// 전에 풀어 둔 자료가 온전히 남아 있으면(설치 표시가 있고, 적힌 파일이 다 있고 크기가 맞음) 그 크기를 준다
fn kept_total(dir: &Path) -> Option<u64> {
    let i = read_installed(dir)?;
    let whole = !i.files.is_empty() && i.files.iter().all(|f| fs::metadata(dir.join(&f.name)).map(|md| md.is_file() && md.len() == f.size).unwrap_or(false));
    whole.then(|| i.files.iter().map(|f| f.size).sum())
}

/// 바이트 → GB(0.1 단위로 올림, 적어도 0.1). 모자란 양을 적게 말하지 않게 올린다.
fn gb(n: u64) -> String {
    format!("{:.1}", ((n as f64 / 1e8).ceil() / 10.0).max(0.1))
}

fn file_len(p: &Path) -> u64 {
    fs::metadata(p).map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0)
}

/// APK를 열어 manifest를 보고, 필요하면 data 폴더로 풀어 낸다. 이미 풀려 있으면 곧바로 Ok.
/// free_space: 그 폴더가 있는 저장소의 남은 바이트(안드로이드는 statvfs).
pub fn ensure(apk: &Path, dir: &Path, p: &Progress, free_space: &dyn Fn(&Path) -> io::Result<u64>) -> Result<(), String> {
    let f = File::open(apk).map_err(|e| format!("APK를 열지 못했습니다({}): {e}", apk.display()))?;
    let mut zip = zip::ZipArchive::new(BufReader::with_capacity(64 << 10, f)).map_err(|e| format!("APK를 zip으로 읽지 못했습니다: {e}"))?;
    if zip.index_for_name(MANIFEST_ENTRY).is_none() {
        // 자료가 들어 있지 않은 작은 업데이트 APK(온라인 업데이트용): 이미 풀어 둔 자료를 그대로 쓴다
        return match kept_total(dir) {
            Some(total) => {
                p.total.store(total, SeqCst);
                p.done.store(total, SeqCst);
                Ok(())
            }
            None => Err("이 설치 파일에는 성경 자료가 들어 있지 않습니다. 전체 설치 파일(큰 apk)로 먼저 설치해 주세요".into()),
        };
    }
    let m = {
        let mut e = zip.by_name(MANIFEST_ENTRY).map_err(|_| format!("APK 안에 {MANIFEST_ENTRY}가 없습니다"))?;
        let mut s = String::new();
        e.read_to_string(&mut s).map_err(|e| format!("manifest.json을 읽지 못했습니다: {e}"))?;
        Manifest::parse(&s)?
    };
    let total = m.total();
    p.total.store(total, SeqCst);
    if is_installed(dir, &m) {
        p.done.store(total, SeqCst);
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|e| format!("자료 폴더를 만들지 못했습니다({}): {e}", dir.display()))?;

    // 저장 공간: 지울 옛 파일(같은 이름·.part)만큼은 돌아온다고 보고 계산한다. 모자라면 아무것도 지우지 않고 멈춘다.
    let reclaim: u64 = m.files.iter().map(|f| file_len(&dir.join(&f.name)) + file_len(&part_path(dir, &f.name))).sum();
    let free = free_space(dir).map_err(|e| format!("남은 저장 공간을 알지 못했습니다: {e}"))?;
    let need = total + MARGIN;
    if free.saturating_add(reclaim) < need {
        return Err(format!("저장 공간이 {} GB 더 필요합니다", gb(need - free.saturating_add(reclaim))));
    }

    // 설치 표시를 먼저 지운다: 도중에 죽으면 다음 실행에서 처음부터 다시 푼다
    remove_if_exists(&dir.join(INSTALLED))?;
    for f in &m.files {
        remove_if_exists(&dir.join(&f.name))?;
        remove_if_exists(&part_path(dir, &f.name))?;
    }
    for f in &m.files {
        let part = part_path(dir, &f.name);
        let r = extract_one(&mut zip, f, &part, p);
        if let Err(e) = r {
            let _ = fs::remove_file(&part);
            return Err(e);
        }
        fs::rename(&part, dir.join(&f.name)).map_err(|e| {
            let _ = fs::remove_file(&part);
            format!("{}의 이름을 바꾸지 못했습니다: {e}", f.name)
        })?;
    }
    write_installed(dir, &m)?;
    sync_dir(dir);
    Ok(())
}

fn part_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.part"))
}

fn remove_if_exists(p: &Path) -> Result<(), String> {
    match fs::remove_file(p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}을 지우지 못했습니다: {e}", p.display())),
    }
}

fn extract_one<R: Read + io::Seek>(zip: &mut zip::ZipArchive<R>, f: &FileEntry, part: &Path, p: &Progress) -> Result<(), String> {
    let entry_name = format!("assets/{}", f.asset);
    let entry = zip.by_name(&entry_name).map_err(|_| format!("APK 안에 {entry_name}이 없습니다"))?;
    if entry.compression() != zip::CompressionMethod::Stored {
        // gradle의 noCompress에 "zst"가 빠지면 이렇게 된다
        return Err(format!("APK 안의 {entry_name}이 무압축(stored)이 아닙니다({:?})", entry.compression()));
    }
    let mut dec = zstd::stream::read::Decoder::with_buffer(BufReader::with_capacity(BUF, entry)).map_err(|e| format!("압축 풀기를 시작하지 못했습니다: {e}"))?;
    dec.window_log_max(WINDOW_LOG_MAX).map_err(|e| format!("압축 풀기 설정 실패: {e}"))?;
    let out = File::create(part).map_err(|e| format!("{}을 만들지 못했습니다: {e}", part.display()))?;
    let mut w = BufWriter::with_capacity(BUF, out);
    let mut h = Sha256::new();
    let mut buf = vec![0u8; BUF];
    let mut n: u64 = 0;
    loop {
        let k = match dec.read(&mut buf) {
            Ok(0) => break,
            Ok(k) => k,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("{}의 압축 자료가 손상되었습니다: {e}", f.name)),
        };
        n += k as u64;
        if n > f.size {
            return Err(format!("{}의 압축 자료가 손상되었습니다(크기가 manifest보다 큼)", f.name));
        }
        h.update(&buf[..k]);
        w.write_all(&buf[..k]).map_err(|e| write_err(&f.name, e))?;
        p.done.fetch_add(k as u64, SeqCst);
    }
    let out = w.into_inner().map_err(|e| write_err(&f.name, e.into_error()))?;
    out.sync_all().map_err(|e| write_err(&f.name, e))?;
    drop(out);
    if n != f.size {
        return Err(format!("{}의 크기가 맞지 않습니다({n} / {} 바이트)", f.name, f.size));
    }
    let got = hex(&h.finalize());
    if !got.eq_ignore_ascii_case(&f.sha256) {
        return Err(format!("{}의 내용이 손상되었습니다(sha256 불일치)", f.name));
    }
    Ok(())
}

fn write_err(name: &str, e: io::Error) -> String {
    // 디스크가 가득 찬 경우 알아보기 쉽게
    if e.raw_os_error() == Some(28) || e.kind() == io::ErrorKind::StorageFull {
        format!("{name}을 쓰다가 저장 공간이 모자랐습니다")
    } else {
        format!("{name}을 쓰지 못했습니다: {e}")
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn write_installed(dir: &Path, m: &Manifest) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&Installed { id: m.id.clone(), files: m.files.clone() }).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{INSTALLED}.part"));
    let r = (|| -> io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, dir.join(INSTALLED))
    })();
    r.map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("설치 표시를 쓰지 못했습니다: {e}")
    })
}

/// 이름 바꾸기가 디스크에 남도록 폴더도 fsync(유닉스). 윈도우는 폴더를 열 수 없어 건너뛴다.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    pub fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dvarim-unpack-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn sha(b: &[u8]) -> String {
        hex(&Sha256::digest(b))
    }

    /// 가짜 자료(조금 반복되는 바이트)
    fn fake(n: usize, seed: u8) -> Vec<u8> {
        (0..n).map(|i| ((i / 7) as u8).wrapping_mul(31).wrapping_add(seed) ^ (i % 13) as u8).collect()
    }

    /// 가짜 APK: 무압축(stored) 항목으로 manifest와 .zst를 담는다. deflate는 시험용 오류 경우.
    fn make_apk(path: &Path, manifest: &str, assets: &[(&str, Vec<u8>)], stored: bool) {
        use zip::write::SimpleFileOptions;
        let mut z = zip::ZipWriter::new(File::create(path).unwrap());
        let st = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        z.start_file("AndroidManifest.xml", st).unwrap();
        z.write_all(b"<manifest/>").unwrap();
        z.start_file(MANIFEST_ENTRY, st).unwrap();
        z.write_all(manifest.as_bytes()).unwrap();
        for (name, data) in assets {
            let o = if stored { st } else { SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated) };
            z.start_file(format!("assets/{name}"), o).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap();
    }

    fn pack(files: &[(&str, &[u8])], id: &str) -> (String, Vec<(String, Vec<u8>)>) {
        let mut entries = Vec::new();
        let mut assets = Vec::new();
        for (name, data) in files {
            let z = zstd::stream::encode_all(Cursor::new(*data), 3).unwrap();
            entries.push(FileEntry { name: name.to_string(), asset: format!("data/{name}.zst"), size: data.len() as u64, sha256: sha(data), zsize: z.len() as u64 });
            assets.push((format!("data/{name}.zst"), z));
        }
        (serde_json::to_string(&Manifest { format: 1, id: id.into(), files: entries }).unwrap(), assets)
    }

    fn lots(_: &Path) -> io::Result<u64> {
        Ok(1 << 40)
    }

    fn assets_ref(a: &[(String, Vec<u8>)]) -> Vec<(&str, Vec<u8>)> {
        a.iter().map(|(n, d)| (n.as_str(), d.clone())).collect()
    }

    /// 자료가 없는 작은 업데이트 APK: 풀어 둔 자료가 있으면 그대로 쓰고, 없으면 까닭을 알린다
    #[test]
    fn update_apk_without_data() {
        use zip::write::SimpleFileOptions;
        let d = tmp("nodata");
        let small = d.join("update.apk");
        let mut z = zip::ZipWriter::new(File::create(&small).unwrap());
        z.start_file("AndroidManifest.xml", SimpleFileOptions::default()).unwrap();
        z.write_all(b"<manifest/>").unwrap();
        z.finish().unwrap();
        let data = d.join("data");
        // 처음 설치인데 작은 APK: 풀 것이 없다
        let e = ensure(&small, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("전체 설치 파일"), "{e}");
        // 전체 APK로 풀어 둔 뒤에는 작은 APK로 바뀌어도 자료가 그대로다
        let a = fake(400_000, 3);
        let (man, assets) = pack(&[("dvarim.db", &a)], "1.3.3-a");
        let full = d.join("full.apk");
        make_apk(&full, &man, &assets_ref(&assets), true);
        ensure(&full, &data, &Progress::default(), &lots).unwrap();
        fs::write(data.join("user.db"), b"mine").unwrap();
        let t0 = fs::metadata(data.join("dvarim.db")).unwrap().modified().unwrap();
        let p = Progress::default();
        ensure(&small, &data, &p, &lots).unwrap();
        assert_eq!(p.done.load(SeqCst), 400_000);
        assert_eq!(fs::metadata(data.join("dvarim.db")).unwrap().modified().unwrap(), t0);
        assert_eq!(fs::read(data.join("user.db")).unwrap(), b"mine");
        // 자료가 잘렸으면 작은 APK로는 되살릴 수 없으니 알린다
        fs::write(data.join("dvarim.db"), b"short").unwrap();
        assert!(ensure(&small, &data, &Progress::default(), &lots).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn roundtrip_and_skip_and_upgrade() {
        let d = tmp("rt");
        let a = fake(3_000_000, 1);
        let b = fake(500_000, 7);
        let (man, assets) = pack(&[("dvarim.db", &a), ("grand.db", &b)], "1.2.0-a");
        let apk = d.join("base.apk");
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let data = d.join("data");
        // 내 기록은 처음부터 있다고 치고, 끝까지 그대로인지 본다
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("user.db"), b"mine").unwrap();
        let p = Progress::default();
        ensure(&apk, &data, &p, &lots).unwrap();
        assert_eq!(fs::read(data.join("dvarim.db")).unwrap(), a);
        assert_eq!(fs::read(data.join("grand.db")).unwrap(), b);
        assert_eq!(p.done.load(SeqCst), 3_500_000);
        assert_eq!(p.total.load(SeqCst), 3_500_000);
        assert!(!data.join("dvarim.db.part").exists());
        let inst: Installed = serde_json::from_str(&fs::read_to_string(data.join(INSTALLED)).unwrap()).unwrap();
        assert_eq!(inst.id, "1.2.0-a");

        // 같은 id면 다시 풀지 않는다(파일 시각이 그대로)
        let t0 = fs::metadata(data.join("dvarim.db")).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        ensure(&apk, &data, &Progress::default(), &lots).unwrap();
        assert_eq!(fs::metadata(data.join("dvarim.db")).unwrap().modified().unwrap(), t0);

        // 풀린 파일 크기가 다르면(누가 지웠거나 잘림) 다시 푼다
        fs::write(data.join("grand.db"), b"short").unwrap();
        ensure(&apk, &data, &Progress::default(), &lots).unwrap();
        assert_eq!(fs::read(data.join("grand.db")).unwrap(), b);

        // id가 바뀐 새 APK면 다시 푼다
        let a2 = fake(1_000_000, 9);
        let (man2, assets2) = pack(&[("dvarim.db", &a2), ("grand.db", &b)], "1.3.0-b");
        make_apk(&apk, &man2, &assets_ref(&assets2), true);
        ensure(&apk, &data, &Progress::default(), &lots).unwrap();
        assert_eq!(fs::read(data.join("dvarim.db")).unwrap(), a2);
        assert_eq!(fs::read(data.join("user.db")).unwrap(), b"mine");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn corrupt_and_retry() {
        let d = tmp("bad");
        let a = fake(2_000_000, 3);
        let (man, mut assets) = pack(&[("dvarim.db", &a)], "x1");
        let good = assets[0].1.clone();
        let apk = d.join("base.apk");
        let data = d.join("data");

        // 1) sha256이 다름(manifest의 해시를 바꿈)
        let bad_man = man.replace(&sha(&a), &"0".repeat(64));
        make_apk(&apk, &bad_man, &assets_ref(&assets), true);
        let e = ensure(&apk, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("sha256"), "{e}");
        assert!(!data.join("dvarim.db.part").exists() && !data.join("dvarim.db").exists() && !data.join(INSTALLED).exists());

        // 2) 압축 자료 가운데가 깨짐
        let mid = assets[0].1.len() / 2;
        assets[0].1[mid] ^= 0xff;
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let e = ensure(&apk, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("손상") || e.contains("sha256"), "{e}");
        assert!(!data.join("dvarim.db.part").exists());

        // 3) 압축 자료가 잘림
        assets[0].1 = good[..good.len() / 3].to_vec();
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let e = ensure(&apk, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("손상") || e.contains("크기"), "{e}");
        assert!(!data.join("dvarim.db.part").exists());

        // 4) manifest 크기보다 많이 풀림
        let small_man = man.replace(&format!("\"size\":{}", a.len()), "\"size\":1000");
        assets[0].1 = good.clone();
        make_apk(&apk, &small_man, &assets_ref(&assets), true);
        let e = ensure(&apk, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("크기"), "{e}");

        // 5) deflate로 다시 압축된 항목(gradle noCompress 누락)
        make_apk(&apk, &man, &assets_ref(&assets), false);
        let e = ensure(&apk, &data, &Progress::default(), &lots).unwrap_err();
        assert!(e.contains("stored"), "{e}");

        // 6) 항목이 없음 / manifest가 없음 / APK가 아님
        make_apk(&apk, &man, &[], true);
        assert!(ensure(&apk, &data, &Progress::default(), &lots).unwrap_err().contains("없습니다"));
        fs::write(&apk, b"not a zip").unwrap();
        assert!(ensure(&apk, &data, &Progress::default(), &lots).unwrap_err().contains("zip"));
        assert!(ensure(&d.join("nope.apk"), &data, &Progress::default(), &lots).unwrap_err().contains("APK를 열지"));

        // 다시 시도: 오류 상태에서 retry면 처음부터 다시 풀어 성공
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let p = Arc::new(Progress::default());
        let apk2 = apk.clone();
        let data2 = data.clone();
        start(&p, false, |_| Err("일부러".into()));
        p.wait(Duration::from_secs(5));
        assert_eq!(p.snapshot().state, "error");
        // retry 없이 부르면 오류 그대로
        start(&p, false, |_| Ok(()));
        assert_eq!(p.snapshot().state, "error");
        start(&p, true, move |p| ensure(&apk2, &data2, p, &lots));
        p.wait(Duration::from_secs(10));
        let s = p.snapshot();
        assert_eq!(s.state, "ready", "{s:?}");
        assert_eq!((s.done, s.total), (a.len() as u64, a.len() as u64));
        assert_eq!(fs::read(data.join("dvarim.db")).unwrap(), a);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn not_enough_space_keeps_old_files() {
        let d = tmp("space");
        let a = fake(1_000_000, 5);
        let (man, assets) = pack(&[("dvarim.db", &a)], "s1");
        let apk = d.join("base.apk");
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let data = d.join("data");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("dvarim.db"), vec![1u8; 300_000]).unwrap(); // 옛 판(지우면 돌아올 자리)
        fs::write(data.join(INSTALLED), r#"{"id":"old","files":[]}"#).unwrap();
        let need = a.len() as u64 + MARGIN;
        // 옛 파일 300KB를 쳐도 1바이트 모자람 → 0.1 GB로 올려 적는다
        let e = ensure(&apk, &data, &Progress::default(), &|_| Ok(need - 300_000 - 1)).unwrap_err();
        assert_eq!(e, "저장 공간이 0.1 GB 더 필요합니다");
        assert_eq!(gb(1_500_000_000), "1.5");
        assert_eq!(gb(1_410_000_000), "1.5");
        assert_eq!(gb(2_000_000_001), "2.1");
        // 모자라면 아무것도 지우지 않는다
        assert_eq!(fs::read(data.join("dvarim.db")).unwrap().len(), 300_000);
        assert!(data.join(INSTALLED).exists());
        // 옛 파일을 지우면 꼭 맞는 경우는 된다
        ensure(&apk, &data, &Progress::default(), &|_| Ok(need - 300_000)).unwrap();
        assert_eq!(fs::read(data.join("dvarim.db")).unwrap(), a);
        // 남은 공간을 모르면 오류
        let (man2, _) = pack(&[("dvarim.db", &a)], "s2");
        make_apk(&apk, &man2, &assets_ref(&assets), true);
        assert!(ensure(&apk, &data, &Progress::default(), &|_| Err(io::Error::other("x"))).unwrap_err().contains("저장 공간"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn manifest_checks() {
        let ok = |name: &str, asset: &str| format!(r#"{{"format":1,"id":"a","files":[{{"name":"{name}","asset":"{asset}","size":1,"sha256":"{}"}}]}}"#, "a".repeat(64));
        assert!(Manifest::parse(&ok("dvarim.db", "data/dvarim.db.zst")).is_ok());
        for bad in ["../x.db", "a/b.db", "user.db", "USER.DB", "installed.json", "x.part", "..", ""] {
            assert!(Manifest::parse(&ok(bad, "data/x.zst")).is_err(), "{bad}");
        }
        assert!(Manifest::parse(&ok("a.db", "../x.zst")).is_err());
        assert!(Manifest::parse(&ok("a.db", "/x.zst")).is_err());
        assert!(Manifest::parse(r#"{"format":2,"id":"a","files":[]}"#).is_err());
        assert!(Manifest::parse(r#"{"id":"a","files":[]}"#).is_err());
        assert!(Manifest::parse("not json").is_err());
        let dup = format!(r#"{{"id":"a","files":[{{"name":"a.db","asset":"data/a","size":1,"sha256":"{0}"}},{{"name":"A.db","asset":"data/b","size":1,"sha256":"{0}"}}]}}"#, "b".repeat(64));
        assert!(Manifest::parse(&dup).is_err());
    }

    #[test]
    fn apk_location() {
        let maps = "\
7a0000000-7a0001000 r--p 00000000 fd:05 111   /apex/com.android.runtime/lib64/bionic/libc.so
7b0000000-7b0100000 r--p 00000000 fd:05 222   /data/app/~~abc==/com.google.android.webview-xyz==/base.apk
7c0000000-7c0200000 r-xp 00010000 fd:05 333   /data/app/~~Q1w==/org.dvarim.bible-Zz9==/lib/arm64/libdvarim_lib.so
7d0000000-7d0300000 r-xp 00020000 fd:05 444   /data/app/~~Q2w==/org.dvarim.bible-Yy8==/split_config.arm64_v8a.apk
7f0000000-7f0100000 r--p 00000000 fd:05 555   /data/app/~~Q2w==/org.dvarim.bible-Yy8==/base.apk
7e0000000-7e0001000 rw-p 00000000 00:00 0
";
        let files = ["/data/app/~~Q1w==/org.dvarim.bible-Zz9==/base.apk", "/data/app/~~Q2w==/org.dvarim.bible-Yy8==/base.apk", "/sdcard/x.apk"];
        let is_file = |s: &str| files.contains(&s);
        // 환경 변수가 먼저
        assert_eq!(find_apk(Some("/sdcard/x.apk".into()), Some(maps), 0, "org.dvarim.bible", &is_file).unwrap(), PathBuf::from("/sdcard/x.apk"));
        // .so가 lib/arm64에 풀려 있음 → 그 앱 폴더의 base.apk
        assert_eq!(find_apk(None, Some(maps), 0x7c0000100, "org.dvarim.bible", &is_file).unwrap(), PathBuf::from(files[0]));
        // .so를 분할 APK 안에서 바로 읽음 → 같은 폴더의 base.apk
        assert_eq!(find_apk(Some("".into()), Some(maps), 0x7d0000100, "org.dvarim.bible", &is_file).unwrap(), PathBuf::from(files[1]));
        // 주소로 못 찾으면 식별자로(웹뷰 APK는 고르지 않음)
        assert_eq!(find_apk(Some("/nope.apk".into()), Some(maps), 0x10, "org.dvarim.bible", &is_file).unwrap(), PathBuf::from(files[1]));
        // 다 실패
        let e = find_apk(None, Some(maps), 0x10, "org.other", &is_file).unwrap_err();
        assert!(e.contains("DVARIM_APK 없음"), "{e}");
        assert!(find_apk(None, None, 0, "x", &is_file).unwrap_err().contains("maps"));
        assert_eq!(parse_maps_line("7e0000000-7e0001000 rw-p 00000000 00:00 0"), None);
        assert_eq!(parse_maps_line("10-20 r--p 0 fd:01 9   /a b/c.so (deleted)"), Some((0x10, 0x20, "/a b/c.so")));
    }

    /// tools/android_pack.py로 묶은 것을 풀어 원본과 맞춰 본다(파이썬과 zstandard가 있을 때).
    /// 묶음 스크립트와 이 풀기 코드가 같은 manifest·압축 형식을 쓰는지 확인하는 시험.
    #[test]
    fn python_pack_roundtrip() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/android_pack.py");
        let d = tmp("py");
        let src = d.join("data");
        let out = d.join("out");
        fs::create_dir_all(&src).unwrap();
        // 진짜 SQLite DB 두 개(가짜 내용)
        for (name, rows) in [("dvarim.db", 20_000), ("grand.db", 300)] {
            let c = rusqlite::Connection::open(src.join(name)).unwrap();
            c.execute_batch("CREATE TABLE t(a INTEGER PRIMARY KEY, b TEXT, c BLOB)").unwrap();
            let tx = c.unchecked_transaction().unwrap();
            for i in 0..rows {
                tx.execute("INSERT INTO t(b, c) VALUES(?1, randomblob(?2))", rusqlite::params![format!("태초에 하나님이 천지를 창조하시니라 {i}"), (i % 50) * 40]).unwrap();
            }
            tx.commit().unwrap();
        }
        let run = std::process::Command::new("python")
            .arg("-I")
            .arg(&script)
            .arg(&src)
            .arg(&out)
            .args(["--id", "test-1", "--level", "19"])
            .output();
        let run = match run {
            Ok(r) => r,
            Err(e) => {
                eprintln!("python을 찾지 못해 건너뜀: {e}");
                return;
            }
        };
        let log = String::from_utf8_lossy(&run.stdout).to_string() + &String::from_utf8_lossy(&run.stderr);
        if run.status.code() == Some(2) && log.contains("zstandard") {
            eprintln!("zstandard 모듈이 없어 건너뜀");
            return;
        }
        assert!(run.status.success(), "{log}");
        let man = fs::read_to_string(out.join("manifest.json")).unwrap();
        let m = Manifest::parse(&man).unwrap();
        assert_eq!(m.id, "test-1");
        let assets: Vec<(String, Vec<u8>)> = m.files.iter().map(|f| (f.asset.clone(), fs::read(out.join(Path::new(&f.asset).file_name().unwrap())).unwrap())).collect();
        let apk = d.join("base.apk");
        make_apk(&apk, &man, &assets_ref(&assets), true);
        let data = d.join("installed");
        ensure(&apk, &data, &Progress::default(), &lots).unwrap();
        for f in ["dvarim.db", "grand.db"] {
            assert_eq!(fs::read(data.join(f)).unwrap(), fs::read(src.join(f)).unwrap(), "{f}");
        }
        // 풀린 DB를 앱처럼 열어 읽어 본다
        let con = crate::store::open_dir(&data).unwrap();
        let n: i64 = con.query_row("SELECT count(*) FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 20_000);
        let n: i64 = con.query_row("SELECT count(*) FROM g.t", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 300);
        drop(con);
        let _ = fs::remove_dir_all(&d);
    }

    /// 진짜 묶음(1.5GB)을 풀어 보는 시험. 기본으로는 건너뛰고, 환경 변수로 켠다.
    /// DVARIM_REAL_APK=가짜 APK 경로, DVARIM_REAL_SRC=원본 data 폴더, DVARIM_REAL_OUT=풀 폴더
    #[test]
    fn real_pack_if_requested() {
        let (Some(apk), Some(src), Some(out)) = (std::env::var_os("DVARIM_REAL_APK"), std::env::var_os("DVARIM_REAL_SRC"), std::env::var_os("DVARIM_REAL_OUT")) else {
            return;
        };
        let (apk, src, out) = (PathBuf::from(apk), PathBuf::from(src), PathBuf::from(out));
        let t = Instant::now();
        let p = Progress::default();
        ensure(&apk, &out, &p, &lots).unwrap();
        eprintln!("풀기 {:.1}초, {} 바이트", t.elapsed().as_secs_f64(), p.done.load(SeqCst));
        for f in ["dvarim.db", "grand.db"] {
            assert_eq!(fs::metadata(out.join(f)).unwrap().len(), fs::metadata(src.join(f)).unwrap().len(), "{f}");
        }
        let t = Instant::now();
        ensure(&apk, &out, &Progress::default(), &lots).unwrap();
        eprintln!("두 번째(이미 풀림) {:.3}초", t.elapsed().as_secs_f64());
    }
}
