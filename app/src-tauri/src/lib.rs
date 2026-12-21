// 드바림 성경: data 폴더의 dvarim.db(성경 데이터)와 user.db(내 기록)를 열어 화면에 질의 창구 하나(q)를 내어 준다.
// 데스크톱은 실행 파일 옆 data 폴더를 시작할 때 바로 열고, 안드로이드는 APK 안의 압축 자료를 앱 데이터 폴더로 풀어 낸 뒤 연다(prep).
// 데스크톱 main.rs와 안드로이드(mobile_entry_point)가 모두 run()을 부른다.

use rusqlite::{types::Value as Sql, Connection};
use serde_json::{json, Value};
use std::sync::Mutex;

mod store;
mod update;
mod update_core;
#[cfg(any(target_os = "android", test))]
mod unpack;

// 빠른 말씀 넣기(다른 프로그램에서 장절 + Ctrl+Enter)는 윈도우 전용
#[cfg(windows)]
mod quick;

/// 윈도우가 아니면 화면 코드가 그대로 불러도 되게 빈 명령만 둔다
#[cfg(not(windows))]
mod quick {
    #[tauri::command]
    pub fn quick_get() -> bool {
        false
    }

    #[tauri::command]
    pub fn quick_set(on: bool) -> bool {
        let _ = on;
        false
    }

    #[tauri::command]
    pub fn quick_keys_get() -> Vec<String> {
        Vec::new()
    }

    #[tauri::command]
    pub fn quick_keys_set(keys: Vec<String>) -> Vec<String> {
        let _ = keys;
        Vec::new()
    }
}

/// 화면에 내어 주는 자료 연결. 안드로이드는 자료를 풀어 낼 때까지 비어 있다.
pub struct Db {
    con: Mutex<Option<Connection>>,
    /// 열지 못한 까닭(데스크톱)
    why: Mutex<Option<String>>,
}

impl Db {
    #[cfg_attr(target_os = "android", allow(dead_code))]
    fn new(r: Result<Connection, String>) -> Db {
        match r {
            Ok(c) => Db { con: Mutex::new(Some(c)), why: Mutex::new(None) },
            Err(e) => Db { con: Mutex::new(None), why: Mutex::new(Some(e)) },
        }
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
        let con = self.con.lock().map_err(|e| e.to_string())?;
        match con.as_ref() {
            Some(c) => f(c),
            None => Err(match self.why.lock().ok().and_then(|w| w.clone()) {
                Some(w) => format!("자료를 열지 못했습니다: {w}"),
                None => "자료가 아직 준비되지 않았습니다".to_string(),
            }),
        }
    }

    fn is_open(&self) -> bool {
        self.con.lock().map(|c| c.is_some()).unwrap_or(false)
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    fn set(&self, r: Result<Connection, String>) {
        let mut con = self.con.lock().unwrap_or_else(|e| e.into_inner());
        let mut why = self.why.lock().unwrap_or_else(|e| e.into_inner());
        match r {
            Ok(c) => {
                *con = Some(c);
                *why = None;
            }
            Err(e) => *why = Some(e),
        }
    }
}

fn to_sql(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => Sql::Integer(i),
            None => Sql::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

#[tauri::command]
fn q(db: tauri::State<Db>, sql: String, params: Vec<Value>) -> Result<Vec<Vec<Value>>, String> {
    db.with(|con| {
        let mut st = con.prepare(&sql).map_err(|e| e.to_string())?;
        let args: Vec<Sql> = params.iter().map(to_sql).collect();
        let n = st.column_count();
        if n == 0 {
            let changed = st.execute(rusqlite::params_from_iter(args)).map_err(|e| e.to_string())?;
            return Ok(vec![vec![json!(changed), json!(con.last_insert_rowid())]]);
        }
        let mut rows = st.query(rusqlite::params_from_iter(args)).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let mut row = Vec::with_capacity(n);
            for i in 0..n {
                row.push(match r.get::<_, Sql>(i).map_err(|e| e.to_string())? {
                    Sql::Null => Value::Null,
                    Sql::Integer(x) => json!(x),
                    Sql::Real(x) => json!(x),
                    Sql::Text(x) => json!(x),
                    Sql::Blob(_) => Value::Null,
                });
            }
            out.push(row);
        }
        Ok(out)
    })
}

/// 첫 행 첫 열의 덩어리(BLOB)를 그대로 돌려준다. 주석 원본 쪽(PDF 한 쪽)을 화면에 넘길 때 쓴다.
#[tauri::command]
fn blob(db: tauri::State<Db>, sql: String, params: Vec<Value>) -> Result<tauri::ipc::Response, String> {
    db.with(|con| {
        let args: Vec<Sql> = params.iter().map(to_sql).collect();
        let bytes: Vec<u8> = con
            .query_row(&sql, rusqlite::params_from_iter(args), |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(tauri::ipc::Response::new(bytes))
    })
}

// ---------------------------------------------------------------- 자료 준비(prep)

const OS: &str = if cfg!(target_os = "android") {
    "android"
} else if cfg!(windows) {
    "windows"
} else if cfg!(target_os = "macos") {
    "macos"
} else if cfg!(target_os = "ios") {
    "ios"
} else {
    "linux"
};

/// 화면과의 약속: `invoke('prep', { retry })` → 이 꼴. 화면은 working인 동안 400ms마다 다시 묻는다.
#[derive(Debug, serde::Serialize)]
struct PrepOut {
    os: &'static str,
    /// ready | working | error
    state: &'static str,
    done: u64,
    total: u64,
    msg: Option<String>,
}

/// 데스크톱: 시작할 때 이미 열었다. 못 열었으면 그 까닭을 알리고, retry면 한 번 더 열어 본다.
#[cfg(not(target_os = "android"))]
#[tauri::command]
fn prep(db: tauri::State<Db>, retry: bool) -> PrepOut {
    if retry && !db.is_open() {
        let mut con = db.con.lock().unwrap_or_else(|e| e.into_inner());
        let mut why = db.why.lock().unwrap_or_else(|e| e.into_inner());
        match open() {
            Ok(c) => {
                *con = Some(c);
                *why = None;
            }
            Err(e) => *why = Some(e),
        }
    }
    if db.is_open() {
        PrepOut { os: OS, state: "ready", done: 0, total: 0, msg: None }
    } else {
        let msg = db.why.lock().ok().and_then(|w| w.clone()).or_else(|| Some("자료를 열지 못했습니다".into()));
        PrepOut { os: OS, state: "error", done: 0, total: 0, msg }
    }
}

/// 안드로이드: 처음(또는 새 APK)이면 백그라운드에서 풀어 내고 진행을 알린다. 기다림은 일꾼 스레드에서.
#[cfg(target_os = "android")]
#[tauri::command]
async fn prep(app: tauri::AppHandle, retry: bool) -> Result<PrepOut, String> {
    tauri::async_runtime::spawn_blocking(move || android::prep(&app, retry)).await.map_err(|e| e.to_string())
}

/// 안드로이드 자료 준비. 윈도우 시험 빌드에서도 컴파일해 타입을 검사한다(statvfs만 안드로이드 전용).
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod android {
    use super::{store, unpack, Db, PrepOut, OS};
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;
    use tauri::Manager;

    pub fn prep(app: &tauri::AppHandle, retry: bool) -> PrepOut {
        if app.state::<Db>().is_open() {
            return PrepOut { os: OS, state: "ready", done: 0, total: 0, msg: None };
        }
        let p = app.state::<Arc<unpack::Progress>>().inner().clone();
        let app2 = app.clone();
        unpack::start(&p, retry, move |p| {
            let dir = app2.path().app_data_dir().map_err(|e| format!("앱 데이터 폴더를 찾지 못했습니다: {e}"))?.join("data");
            let maps = std::fs::read_to_string("/proc/self/maps").ok();
            let apk = unpack::find_apk(std::env::var_os("DVARIM_APK"), maps.as_deref(), anchor(), &app2.config().identifier, &|s| Path::new(s).is_file())?;
            unpack::ensure(&apk, &dir, p, &free_space)?;
            let con = store::open_dir(&dir)?;
            app2.state::<Db>().set(Ok(con));
            Ok(())
        });
        // 이미 풀려 있으면 금방 끝나므로 잠깐 기다려 본다(화면이 400ms를 더 기다리지 않게)
        p.wait(Duration::from_millis(300));
        let s = p.snapshot();
        PrepOut { os: OS, state: s.state, done: s.done, total: s.total, msg: s.msg }
    }

    /// 이 라이브러리 안의 코드 주소(/proc/self/maps에서 이 .so가 어느 파일인지 찾는 데 쓴다)
    fn anchor() -> usize {
        anchor as fn() -> usize as usize
    }

    /// 남은 저장 공간(바이트)
    #[cfg(target_os = "android")]
    fn free_space(p: &Path) -> std::io::Result<u64> {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok((s.f_bavail as u64).saturating_mul(s.f_frsize as u64))
    }

    #[cfg(not(target_os = "android"))]
    fn free_space(_: &Path) -> std::io::Result<u64> {
        Err(std::io::Error::other("안드로이드 전용"))
    }
}

// ---------------------------------------------------------------- 내 기록 백업

/// 백업 파일 이름 검사: 글자·숫자·-_.만, .json으로 끝나야 한다
fn safe_name(name: &str) -> Result<String, String> {
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || "-_.".contains(*c)).collect();
    if safe.is_empty() || !safe.ends_with(".json") {
        return Err("파일 이름이 올바르지 않습니다".into());
    }
    Ok(safe)
}

/// 내 기록 백업: 문서 폴더의 "드바림 성경 백업"에 글 파일 하나를 쓰고 그 경로를 돌려준다.
#[cfg(not(target_os = "android"))]
#[tauri::command]
fn save_backup(app: tauri::AppHandle, name: String, text: String) -> Result<String, String> {
    use tauri::Manager;
    let safe = safe_name(&name)?;
    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("드바림 성경 백업");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(safe);
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// 내 기록 백업(안드로이드): 문서 폴더에 직접 쓸 수 없어 저장 위치 고르는 창으로 받는다. 취소하면 Err("cancelled").
#[cfg(target_os = "android")]
#[tauri::command]
async fn save_backup(app: tauri::AppHandle, name: String, text: String) -> Result<String, String> {
    let safe = safe_name(&name)?;
    // 고르는 창은 사용자가 고를 때까지 기다리므로 일꾼 스레드에서
    tauri::async_runtime::spawn_blocking(move || mobile_backup(&app, safe, text)).await.map_err(|e| e.to_string())?
}

/// 저장 위치 고르는 창(tauri-plugin-dialog의 save, 안드로이드는 content:// URI) → tauri-plugin-fs로 그 URI에 쓴다.
/// 윈도우 시험 빌드에서도 컴파일해 타입을 검사한다(실행은 안드로이드에서만).
#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn mobile_backup(app: &tauri::AppHandle, safe: String, text: String) -> Result<String, String> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_fs::FsExt;
    let Some(fp) = app.dialog().file().set_file_name(&safe).add_filter("JSON", &["application/json"]).blocking_save_file() else {
        return Err("cancelled".into());
    };
    let place = saved_place(&fp.to_string(), &safe);
    let mut opts = tauri_plugin_fs::OpenOptions::new();
    opts.write(true).truncate(true).create(true);
    let mut f = app.fs().open(fp, opts).map_err(|e| format!("백업 파일을 열지 못했습니다: {e}"))?;
    f.write_all(text.as_bytes()).map_err(|e| format!("백업 파일을 쓰지 못했습니다: {e}"))?;
    f.flush().map_err(|e| format!("백업 파일을 쓰지 못했습니다: {e}"))?;
    // 문서 제공자에 따라 fsync를 못 하는 경우가 있어 결과는 보지 않는다
    let _ = f.sync_all();
    Ok(place)
}

/// 고른 저장 위치를 사람이 읽을 말로: content://…externalstorage.documents/document/primary%3ADownload%2Fx.json → 내장 저장공간/Download/x.json
#[cfg(any(target_os = "android", test))]
fn saved_place(uri: &str, name: &str) -> String {
    let Some(rest) = uri.strip_prefix("content://") else {
        return uri.strip_prefix("file://").map(|p| pct_decode(p)).unwrap_or_else(|| uri.to_string());
    };
    let authority = rest.split('/').next().unwrap_or("");
    let last = pct_decode(rest.rsplit('/').next().unwrap_or(""));
    if authority.contains("externalstorage.documents") {
        if let Some((vol, path)) = last.split_once(':') {
            return if vol == "primary" { format!("내장 저장공간/{path}") } else { format!("SD 카드({vol})/{path}") };
        }
    }
    if authority.contains("downloads.documents") {
        return format!("다운로드 폴더/{name}");
    }
    format!("고른 위치의 {name}")
}

#[cfg(any(target_os = "android", test))]
fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    let hexval = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hexval(b[i + 1]), hexval(b[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 방금 만든 백업 파일을 탐색기에서 보여 준다. 백업 폴더 안의 파일만 받는다.
#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
fn reveal(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::Manager;
    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("드바림 성경 백업");
    let slides = slide_dir(&app)?;
    let p = std::path::PathBuf::from(&path);
    if (p.parent() != Some(dir.as_path()) && p.parent() != Some(slides.as_path())) || !p.is_file() {
        return Err("백업 폴더나 프레젠테이션 폴더의 파일이 아닙니다".into());
    }
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("/usr/bin/open").arg("-R").arg(&p).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// 휴대폰·탭에서는 폴더 열기를 하지 않는다
#[cfg(not(any(windows, target_os = "macos")))]
#[tauri::command]
fn reveal(path: String) -> Result<(), String> {
    let _ = path;
    Err("이 기기에서는 폴더를 열 수 없습니다".into())
}

// ---------------------------------------------------------------- 프레젠테이션

/// 발표 화면: 창을 화면 가득 채우거나 되돌린다
#[cfg(desktop)]
#[tauri::command]
fn fullscreen(window: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

#[cfg(mobile)]
#[tauri::command]
fn fullscreen(on: bool) -> Result<(), String> {
    let _ = on;
    Err("이 기기에서는 쓰지 않습니다".into())
}

/// 내보낸 슬라이드 그림이 모이는 곳: 사진 폴더의 "드바림 프레젠테이션"
/// (아이폰은 사진 폴더가 없어 문서 폴더에 둔다. 파일 앱의 "드바림 성경"에서 보인다)
#[cfg(not(target_os = "android"))]
fn slide_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let base = if cfg!(target_os = "ios") { app.path().document_dir() } else { app.path().picture_dir() };
    Ok(base.map_err(|e| e.to_string())?.join("드바림 프레젠테이션"))
}

/// 그림 파일 이름 검사: 글자·숫자·빈칸·-_.만, .png나 .jpg로 끝나야 한다
fn image_name(name: &str) -> Result<String, String> {
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || " -_.".contains(*c)).collect();
    let safe = safe.trim().trim_start_matches('.').to_string();
    if safe.is_empty() || safe.chars().count() > 120 || safe.contains("..") || !(safe.ends_with(".png") || safe.ends_with(".jpg")) {
        return Err("파일 이름이 올바르지 않습니다".into());
    }
    Ok(safe)
}

/// base64 글을 바이트로(그림을 화면에서 받아 오는 데만 쓴다)
fn unbase64(s: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for ch in s.bytes() {
        let v = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' => continue,
            _ => return Err("그림 자료가 올바르지 않습니다".into()),
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/// 슬라이드 그림 저장: PNG·JPG만 받아 사진 폴더의 "드바림 프레젠테이션"에 쓰고 그 경로를 돌려준다
#[cfg(not(target_os = "android"))]
#[tauri::command]
fn save_image(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
    let safe = image_name(&name)?;
    let bytes = unbase64(&data)?;
    let png = bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]);
    let jpg = bytes.starts_with(&[0xFF, 0xD8]);
    if !(png && safe.ends_with(".png")) && !(jpg && safe.ends_with(".jpg")) {
        return Err("그림 파일이 아닙니다".into());
    }
    let dir = slide_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(safe);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(target_os = "android")]
#[tauri::command]
fn save_image(name: String, data: String) -> Result<String, String> {
    let _ = (image_name(&name)?, unbase64(&data)?);
    Err("이 기기에서는 그림을 저장할 수 없습니다".into())
}

// ---------------------------------------------------------------- 시작

/// 윈도우: 실행 파일 옆 data 폴더
#[cfg(not(any(target_os = "android", target_os = "macos", target_os = "ios")))]
fn open() -> Result<Connection, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("실행 폴더를 찾지 못했습니다")?.join("data");
    store::open_dir(&dir)
}

/// 맥·아이폰: 성경 자료는 앱 꾸러미 안에 들어 있고(맥 Contents/Resources/data, 아이폰 assets/data),
/// 내 기록은 ~/Library/Application Support/org.dvarim.bible/data 에 둔다(아이폰에서는 앱 자기 칸 안의 같은 자리).
/// - 아이폰: 꾸러미 안 자료를 그대로 읽는다(복사하지 않아 저장 공간과 iCloud 백업을 더 쓰지 않는다).
/// - 맥: 처음 한 번 내 기록 옆으로 옮겨 놓고 연다. 그래야 자료 없는 작은 업데이트로 앱만 바꿔도 자료가 남는다.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn open() -> Result<Connection, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe.parent().ok_or("실행 폴더를 찾지 못했습니다")?;
    let home = std::env::var_os("HOME").ok_or("홈 폴더를 찾지 못했습니다")?;
    let user = std::path::Path::new(&home).join("Library/Application Support/org.dvarim.bible/data");
    std::fs::create_dir_all(&user).map_err(|e| format!("내 기록 폴더를 만들지 못했습니다: {e}"))?;
    if cfg!(target_os = "ios") {
        return store::open_dirs(&exe_dir.join("assets/data"), &user);
    }
    seed(&exe_dir.join("../Resources/data"), &user)?;
    store::open_dir(&user).map_err(|e| format!("{e}. 성경 자료가 든 설치 파일(dmg)로 먼저 설치해 주세요"))
}

/// 맥: 꾸러미 안 자료(from)를 내 기록 폴더(to)로 옮겨 놓는다. 꾸러미의 자료가 바뀌었을 때만 다시 한다.
/// 같은 디스크면 APFS 복제라 금방 끝나고 자리도 더 쓰지 않는다. 꾸러미에 자료가 없으면(작은 업데이트) 있는 것을 그대로 쓴다.
// shortcut: 창이 뜨기 전에 한다. 다른 디스크(dmg에서 바로 실행)면 1.5GB를 베끼느라 처음 한 번 수십 초 늦게 뜬다. 거슬리면 안드로이드처럼 진행 화면(prep)으로 옮긴다
#[cfg(any(target_os = "macos", target_os = "ios", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn seed(from: &std::path::Path, to: &std::path::Path) -> Result<(), String> {
    const NAMES: [&str; 2] = ["dvarim.db", "grand.db"];
    let Ok(main) = std::fs::metadata(from.join(NAMES[0])) else { return Ok(()) };
    // 꾸러미 자료의 표: 크기와 만든 때. 새 설치 파일은 이 값이 달라진다
    let secs = |m: &std::fs::Metadata| m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    let grand = std::fs::metadata(from.join(NAMES[1])).map(|m| format!("{}-{}", m.len(), secs(&m))).unwrap_or_default();
    let stamp = format!("{}-{} {grand}", main.len(), secs(&main));
    let mark = to.join("seed.txt");
    if to.join(NAMES[0]).exists() && std::fs::read_to_string(&mark).is_ok_and(|s| s == stamp) {
        return Ok(());
    }
    for n in NAMES {
        if !from.join(n).exists() {
            continue;
        }
        let part = to.join(format!("{n}.part"));
        std::fs::copy(from.join(n), &part).and_then(|_| std::fs::rename(&part, to.join(n))).map_err(|e| {
            let _ = std::fs::remove_file(&part);
            format!("성경 자료를 준비하지 못했습니다(저장 공간이 1.5GB쯤 필요합니다): {e}")
        })?;
    }
    std::fs::write(&mark, stamp).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 데이터를 열지 못해도 창은 띄운다. 화면이 까닭을 알려 준다(prep, q의 오류).
    #[cfg(not(target_os = "android"))]
    let db = Db::new(open());
    // 안드로이드는 화면이 prep을 부르면 풀어 내고 연다
    #[cfg(target_os = "android")]
    let db = Db { con: Mutex::new(None), why: Mutex::new(None) };
    // 빠른 말씀 넣기(다른 프로그램에서 장절 + Ctrl+Enter)를 켠다
    #[cfg(windows)]
    quick::start();
    let builder = tauri::Builder::default().manage(db);
    #[cfg(target_os = "android")]
    let builder = builder
        .manage(std::sync::Arc::new(unpack::Progress::default()))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    builder
        .invoke_handler(tauri::generate_handler![q, blob, prep, save_backup, reveal, fullscreen, save_image, quick::quick_get, quick::quick_set, quick::quick_keys_get, quick::quick_keys_set, update::update_check, update::update_apply, update::update_source, update::update_verify])
        .setup(|app| {
            update::test_hook(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("드바림 성경을 시작하지 못했습니다");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slide_image_helpers() {
        assert_eq!(unbase64("iVBORw==").unwrap(), vec![0x89, 0x50, 0x4E, 0x47]);
        assert_eq!(unbase64("TWFu").unwrap(), b"Man".to_vec());
        assert!(unbase64("a*b").is_err());
        assert_eq!(image_name("01 요한복음 3_16-17.png").unwrap(), "01 요한복음 3_16-17.png");
        assert_eq!(image_name("..\\..\\a/b.jpg").unwrap(), "ab.jpg");
        assert!(image_name("x.exe").is_err());
        assert!(image_name("").is_err());
    }

    #[test]
    fn place_names() {
        let n = "드바림-백업.json";
        assert_eq!(
            saved_place("content://com.android.externalstorage.documents/document/primary%3ADownload%2F%EB%93%9C%EB%B0%94%EB%A6%BC-%EB%B0%B1%EC%97%85.json", n),
            "내장 저장공간/Download/드바림-백업.json"
        );
        assert_eq!(saved_place("content://com.android.externalstorage.documents/document/1A2B-3C4D%3ABackup%2Fx.json", n), "SD 카드(1A2B-3C4D)/Backup/x.json");
        assert_eq!(saved_place("content://com.android.providers.downloads.documents/document/msf%3A1000", n), "다운로드 폴더/드바림-백업.json");
        assert_eq!(saved_place("content://com.google.android.apps.docs.storage/document/acc%3D1%3Bdoc%3D2", n), "고른 위치의 드바림-백업.json");
        assert_eq!(saved_place("/storage/emulated/0/x.json", n), "/storage/emulated/0/x.json");
        assert_eq!(pct_decode("a%2"), "a%2");
        assert_eq!(pct_decode("%zz%41"), "%zzA");
    }

    /// tauri.android.conf.json이 합쳐지면 안드로이드에서만 resources(1.5GB DB)가 빠지고, 윈도우 설정은 그대로인지
    #[test]
    fn platform_config() {
        use tauri::utils::config::{parse::read_from, BundleResources, Config};
        use tauri::utils::platform::Target;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let load = |t| serde_json::from_value::<Config>(read_from(t, root).unwrap().0).unwrap();
        let android = load(Target::Android);
        assert!(matches!(android.bundle.resources, Some(BundleResources::List(ref l)) if l.is_empty()), "{:?}", android.bundle.resources);
        assert_eq!(android.product_name.as_deref(), Some("드바림 성경"));
        assert_eq!(android.identifier, "org.dvarim.bible");
        let win = load(Target::Windows);
        match win.bundle.resources {
            Some(BundleResources::Map(m)) => {
                assert_eq!(m.get("../../data/dvarim.db").map(String::as_str), Some("data/dvarim.db"));
                assert_eq!(m.get("../../data/grand.db").map(String::as_str), Some("data/grand.db"));
                assert_eq!(m.len(), 2);
            }
            other => panic!("{other:?}"),
        }
        assert!(update_core::parse_version(win.version.as_deref().unwrap()).is_ok());
        // 맥: 자료를 꾸러미에 넣고 app·dmg를 만든다. 아이폰: 자료를 꾸러미(assets/data)에 넣는다
        let mac = load(Target::MacOS);
        assert!(matches!(mac.bundle.resources, Some(BundleResources::Map(ref m)) if m.len() == 2), "{:?}", mac.bundle.resources);
        assert_eq!(mac.bundle.icon, vec!["icons/icon.icns".to_string()]);
        let ios = load(Target::Ios);
        assert!(matches!(ios.bundle.resources, Some(BundleResources::Map(ref m)) if m.len() == 2), "{:?}", ios.bundle.resources);
        assert!(ios.app.security.csp.is_some());
    }

    #[test]
    fn seed_copies_once() {
        let d = std::env::temp_dir().join(format!("dvarim-seed-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (from, to) = (d.join("from"), d.join("to"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        // 꾸러미에 자료가 없으면 아무것도 하지 않는다
        seed(&from, &to).unwrap();
        assert!(!to.join("seed.txt").exists());
        std::fs::write(from.join("dvarim.db"), b"bible").unwrap();
        seed(&from, &to).unwrap();
        assert_eq!(std::fs::read(to.join("dvarim.db")).unwrap(), b"bible");
        assert!(!to.join("grand.db").exists() && !to.join("dvarim.db.part").exists());
        // 꾸러미가 그대로면 다시 베끼지 않는다(보충 역본을 합친 것이 지워지지 않게)
        std::fs::write(to.join("dvarim.db"), b"bible+addon").unwrap();
        seed(&from, &to).unwrap();
        assert_eq!(std::fs::read(to.join("dvarim.db")).unwrap(), b"bible+addon");
        // 새 설치 파일(자료가 달라짐)이면 다시 베낀다
        std::fs::write(from.join("dvarim.db"), b"bible v2").unwrap();
        std::fs::write(from.join("grand.db"), b"grand").unwrap();
        seed(&from, &to).unwrap();
        assert_eq!(std::fs::read(to.join("dvarim.db")).unwrap(), b"bible v2");
        assert_eq!(std::fs::read(to.join("grand.db")).unwrap(), b"grand");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn names() {
        assert_eq!(safe_name("드바림 백업 2026-12-10.json").unwrap(), "드바림백업2026-12-10.json");
        assert!(safe_name("../x.txt").is_err());
        assert!(safe_name("").is_err());
    }

    #[test]
    fn db_not_ready() {
        let db = Db::new(Err("dvarim.db 파일이 없습니다".into()));
        assert_eq!(db.with(|_| Ok(())).unwrap_err(), "자료를 열지 못했습니다: dvarim.db 파일이 없습니다");
        let db = Db { con: Mutex::new(None), why: Mutex::new(None) };
        assert_eq!(db.with(|_| Ok(())).unwrap_err(), "자료가 아직 준비되지 않았습니다");
        db.set(Ok(Connection::open_in_memory().unwrap()));
        assert!(db.is_open());
        assert_eq!(db.with(|c| c.query_row("SELECT 1+1", [], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())).unwrap(), 2);
    }
}
