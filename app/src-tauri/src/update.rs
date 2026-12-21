//! 온라인 업데이트: 새 버전이 나왔는지 인터넷에서 확인하고, 사용자가 누르면 내려받아 바꿔 끼운다.
//!
//! 차례
//!   1) 안내문(latest.json)을 받는다. 주소는 아래 MANIFEST_URL 하나뿐이다.
//!   2) 안내문의 서명을 프로그램에 든 공개 열쇠로 확인한다(update_core::verify). 맞지 않으면 거기서 그친다.
//!   3) 지금 버전보다 높을 때만 알린다(낮은 버전으로 되돌리는 안내문은 받지 않는다).
//!   4) 사용자가 [지금 업데이트]를 누르면 새 실행 파일을 실행 파일 옆에 내려받고, 크기와 지문(sha256)이
//!      안내문과 같은지 확인한 다음 바꿔 끼우고 다시 켠다. 이전 실행 파일은 "….이전판.exe"로 남긴다.
//!
//!      맥은 실행 파일 하나가 아니라 앱 꾸러미(.app)를 묶은 tar.gz를 받아 꾸러미째 바꿔 끼운다(아래 install).
//!      아이폰·아이패드는 프로그램이 스스로 바꿀 수 없다(TestFlight·App Store가 한다).
//!
//! 바꾸는 것은 실행 파일(맥은 앱 꾸러미) 하나다. 성경 자료(data 폴더)와 내 기록(user.db)은 건드리지 않는다.
//! 보내는 것은 없다. 안내문과 실행 파일을 받아 오기만 한다.

use serde_json::Value;

/// 안내문이 놓이는 곳(GitHub 공개 저장소 main 가지의 latest.json). 새 파일은 같은 저장소의 <버전>/ 폴더에 둔다.
const MANIFEST_URL: &str = "https://raw.githubusercontent.com/chesed153/dvarim-update/main/latest.json";

/// 서명을 확인하는 공개 열쇠(ed25519). 짝이 되는 서명 열쇠는 배포하는 PC에만 있다.
const PUBKEY: &str = "f62f86e05ac9239c40f84c0242242096a8876126e672a12a9bc016769ce53380";

#[cfg(any(windows, target_os = "macos"))]
mod desk {
    use crate::update_core::{self as core, FileInfo, Payload};
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    /// 안내문은 작은 글이다. 이보다 크면 안내문이 아니다.
    const MAX_MANIFEST: u64 = 64 * 1024;
    /// 안내문의 files 가운데 이 컴퓨터가 받을 것
    pub const KEY: &str = if cfg!(windows) { "windows" } else { "macos" };
    /// 받을 파일의 첫 두 바이트: 윈도우 실행 파일(MZ), 맥은 gzip으로 묶은 앱 꾸러미
    pub const MAGIC: &[u8; 2] = if cfg!(windows) { b"MZ" } else { b"\x1f\x8b" };
    /// 실행 파일은 20MB 남짓이다. 터무니없이 큰 파일은 받지 않는다.
    const MAX_FILE: u64 = 300 * 1024 * 1024;

    pub fn agent() -> Result<ureq::Agent, String> {
        // 윈도우에 든 보안 연결(인증서 저장소 포함)을 쓴다
        let tls = native_tls::TlsConnector::new().map_err(|e| format!("보안 연결을 준비하지 못했습니다: {e}"))?;
        Ok(ureq::AgentBuilder::new()
            .tls_connector(std::sync::Arc::new(tls))
            .timeout_connect(Duration::from_secs(15))
            .timeout_read(Duration::from_secs(30))
            .timeout_write(Duration::from_secs(30))
            .user_agent("dvarim-update")
            .build())
    }

    fn net_err(e: ureq::Error, what: &str) -> String {
        match e {
            ureq::Error::Status(404, _) => format!("{what}이 아직 올라와 있지 않습니다"),
            ureq::Error::Status(code, _) => format!("{what}을 받지 못했습니다(서버 응답 {code})"),
            ureq::Error::Transport(_) => "인터넷에 연결하지 못했습니다".to_string(),
        }
    }

    /// 안내문을 받아 서명을 확인한다
    pub fn fetch(agent: &ureq::Agent, url: &str, pubkey: &str) -> Result<Payload, String> {
        if !core::url_ok(url) {
            return Err("업데이트 주소가 올바르지 않습니다".into());
        }
        let resp = agent.get(url).call().map_err(|e| net_err(e, "업데이트 안내문"))?;
        let mut buf = Vec::new();
        resp.into_reader().take(MAX_MANIFEST + 1).read_to_end(&mut buf).map_err(|_| "업데이트 안내문을 받다가 끊겼습니다".to_string())?;
        if buf.len() as u64 > MAX_MANIFEST {
            return Err("업데이트 안내문이 너무 큽니다".into());
        }
        core::verify(&buf, pubkey)
    }

    /// 파일을 dest에 내려받는다. 크기와 지문이 안내문과 같고 첫 두 바이트가 magic일 때만 남긴다.
    pub fn download(agent: &ureq::Agent, f: &FileInfo, dest: &Path, magic: &[u8; 2], mut progress: impl FnMut(u64)) -> Result<(), String> {
        if !core::url_ok(&f.url) {
            return Err("내려받을 주소가 올바르지 않습니다".into());
        }
        if f.size > MAX_FILE {
            return Err("업데이트 파일이 너무 큽니다".into());
        }
        let r = (|| -> Result<(), String> {
            let resp = agent.get(&f.url).call().map_err(|e| net_err(e, "업데이트 파일"))?;
            let mut rd = resp.into_reader().take(f.size + 1);
            let mut out = std::fs::File::create(dest).map_err(|e| format!("프로그램 폴더에 파일을 쓰지 못했습니다: {e}"))?;
            let mut h = Sha256::new();
            let mut buf = vec![0u8; 64 * 1024];
            let mut got = 0u64;
            let mut head = [0u8; 2];
            loop {
                let n = rd.read(&mut buf).map_err(|_| "내려받다가 연결이 끊겼습니다".to_string())?;
                if n == 0 {
                    break;
                }
                if got < 2 {
                    for i in 0..n.min(2 - got as usize) {
                        head[got as usize + i] = buf[i];
                    }
                }
                h.update(&buf[..n]);
                out.write_all(&buf[..n]).map_err(|e| format!("프로그램 폴더에 파일을 쓰지 못했습니다: {e}"))?;
                got += n as u64;
                if got > f.size {
                    break;
                }
                progress(got);
            }
            if got != f.size {
                return Err("내려받은 파일의 크기가 안내문과 다릅니다".into());
            }
            if !core::hex(&h.finalize()).eq_ignore_ascii_case(&f.sha256) {
                return Err("내려받은 파일이 안내문과 다릅니다(지문 불일치)".into());
            }
            if &head != magic {
                return Err("내려받은 파일이 실행 파일이 아닙니다".into());
            }
            out.sync_all().map_err(|e| e.to_string())
        })();
        if r.is_err() {
            let _ = std::fs::remove_file(dest);
        }
        r
    }

    /// 내려받는 동안 쓰는 이름(실행 파일과 같은 폴더)
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn temp_path(exe: &Path) -> Result<PathBuf, String> {
        Ok(exe.parent().ok_or("프로그램 폴더를 찾지 못했습니다")?.join("dvarim.내려받는중"))
    }

    /// 내려받은 새 실행 파일(tmp)을 제자리에 놓고, 다시 켤 실행 파일의 경로를 준다.
    ///  - dvarim.exe 처럼 이름에 버전이 없으면: 지금 것을 "dvarim.이전판.exe"로 옮기고 그 자리에 새것을 둔다.
    ///    (윈도우는 켜져 있는 실행 파일도 이름은 바꿀 수 있다.)
    ///  - "드바림 성경 1.3.2.exe" 처럼 버전이 들어 있으면: 옛것은 그대로 두고 "드바림 성경 1.3.3.exe"를 나란히 둔다.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn swap(exe: &Path, tmp: &Path, cur: &str, new: &str) -> Result<PathBuf, String> {
        let dir = exe.parent().ok_or("프로그램 폴더를 찾지 못했습니다")?;
        let name = exe.file_name().and_then(|s| s.to_str()).ok_or("실행 파일 이름을 읽지 못했습니다")?;
        let next = core::next_name(name, cur, new);
        if next != name {
            let target = dir.join(&next);
            if target.exists() {
                std::fs::remove_file(&target).map_err(|e| format!("이미 있는 {next} 파일을 바꾸지 못했습니다: {e}"))?;
            }
            std::fs::rename(tmp, &target).map_err(|e| format!("새 실행 파일을 놓지 못했습니다: {e}"))?;
            return Ok(target);
        }
        let stem = exe.file_stem().and_then(|s| s.to_str()).ok_or("실행 파일 이름을 읽지 못했습니다")?;
        let old = dir.join(format!("{stem}.이전판.exe"));
        let _ = std::fs::remove_file(&old);
        std::fs::rename(exe, &old).map_err(|e| format!("지금 실행 파일을 옮기지 못했습니다: {e}"))?;
        if let Err(e) = std::fs::rename(tmp, exe) {
            // 새것을 놓지 못했으면 옛것을 제자리에 돌려놓는다
            let _ = std::fs::rename(&old, exe);
            return Err(format!("새 실행 파일을 놓지 못했습니다: {e}"));
        }
        Ok(exe.to_path_buf())
    }

    /// 맥: 풀어 놓은 폴더(dir)에서 앱 꾸러미를 찾는다. 꾸러미는 하나뿐이어야 하고, 안에 지금과 같은 이름의 실행 파일(exe)이 있어야 한다.
    #[cfg(any(target_os = "macos", test))]
    pub fn find_app(dir: &Path, exe: &str) -> Result<PathBuf, String> {
        let apps: Vec<PathBuf> = std::fs::read_dir(dir)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "app"))
            .collect();
        match &apps[..] {
            [app] if app.join("Contents/MacOS").join(exe).is_file() => Ok(app.clone()),
            _ => Err("업데이트 파일에 든 것이 드바림 성경 앱이 아닙니다".into()),
        }
    }

    /// 맥: 지금 앱 꾸러미(bundle)를 backup으로 옮기고 그 자리에 새 꾸러미(new)를 놓는다. 놓지 못하면 옛것을 돌려놓는다.
    /// (맥은 켜져 있는 앱의 꾸러미도 옮길 수 있다.)
    // shortcut: 같은 디스크 안에서만 된다(이름 바꾸기). 앱을 외장 디스크에 두었거나 응용 프로그램 폴더에 쓸 권한이 없으면 실패를 알리고 그친다. 필요해지면 복사·관리자 권한으로 넓힌다
    #[cfg(any(target_os = "macos", test))]
    pub fn swap_bundle(bundle: &Path, new: &Path, backup: &Path) -> Result<(), String> {
        std::fs::rename(bundle, backup).map_err(|e| format!("지금 앱을 바꾸지 못했습니다. 드바림 성경을 응용 프로그램 폴더로 옮긴 뒤 다시 해 주세요: {e}"))?;
        if let Err(e) = std::fs::rename(new, bundle) {
            let _ = std::fs::rename(backup, bundle);
            return Err(format!("새 앱을 놓지 못했습니다: {e}"));
        }
        Ok(())
    }

    /// 시험할 때만: 환경 변수로 내 컴퓨터(127.0.0.1)의 주소를 대신 쓴다. 서명 확인은 똑같이 거친다.
    pub fn manifest_url() -> String {
        match std::env::var("DVARIM_UPDATE_URL") {
            Ok(u) if u.starts_with("http://127.0.0.1:") => u,
            _ => super::MANIFEST_URL.to_string(),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use ed25519_dalek::{Signer, SigningKey};
        use std::net::TcpListener;

        /// 정해 둔 글을 주는 아주 작은 웹 서버. 받은 요청 수만큼 답하고 끝난다.
        fn serve(pages: Vec<(&'static str, Vec<u8>)>, hits: usize) -> String {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", l.local_addr().unwrap());
            std::thread::spawn(move || {
                for _ in 0..hits {
                    let (mut s, _) = l.accept().unwrap();
                    let mut req = Vec::new();
                    let mut b = [0u8; 1];
                    while !req.ends_with(b"\r\n\r\n") {
                        if s.read(&mut b).unwrap_or(0) == 0 {
                            break;
                        }
                        req.push(b[0]);
                    }
                    let line = String::from_utf8_lossy(&req);
                    let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                    match pages.iter().find(|(p, _)| *p == path) {
                        Some((_, body)) => {
                            let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes());
                            let _ = s.write_all(body);
                        }
                        None => {
                            let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        }
                    }
                }
            });
            base
        }

        fn sha(b: &[u8]) -> String {
            core::hex(&Sha256::digest(b))
        }

        fn tmpdir(tag: &str) -> PathBuf {
            let d = std::env::temp_dir().join(format!("dvarim-update-test-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            d
        }

        #[test]
        fn fetch_and_download() {
            let key = SigningKey::from_bytes(&[5u8; 32]);
            let pk = core::hex(key.verifying_key().as_bytes());
            let exe: Vec<u8> = b"MZ".iter().copied().chain((0..200_000u32).map(|i| (i % 251) as u8)).collect();
            // 주소는 서버가 뜬 뒤에야 알 수 있어서, 서버를 둘 띄운다(파일 서버 → 안내문 서버)
            let files = serve(vec![("/new.exe", exe.clone()), ("/text.exe", b"<html>not an exe, same length trick</html>".to_vec())], 4);
            let payload = serde_json::json!({
                "app": "dvarim", "version": "9.9.9", "notes": "시험",
                "files": { "windows": { "url": format!("{files}/new.exe"), "sha256": sha(&exe), "size": exe.len() } }
            })
            .to_string();
            let manifest = serde_json::to_vec(&serde_json::json!({ "payload": payload, "sig": core::hex(&key.sign(payload.as_bytes()).to_bytes()) })).unwrap();
            let web = serve(vec![("/latest.json", manifest)], 3);
            let agent = agent().unwrap();

            let p = fetch(&agent, &format!("{web}/latest.json"), &pk).unwrap();
            assert_eq!(p.version, "9.9.9");
            // 다른 공개 열쇠로는 받아들이지 않는다
            let other = core::hex(SigningKey::from_bytes(&[6u8; 32]).verifying_key().as_bytes());
            assert_eq!(fetch(&agent, &format!("{web}/latest.json"), &other).unwrap_err(), "업데이트 안내문의 서명이 맞지 않습니다");
            // 없는 안내문
            assert_eq!(fetch(&agent, &format!("{web}/none.json"), &pk).unwrap_err(), "업데이트 안내문이 아직 올라와 있지 않습니다");

            let dir = tmpdir("dl");
            let dest = dir.join("dvarim.내려받는중");
            let f = p.files["windows"].clone();
            let mut last = 0;
            download(&agent, &f, &dest, b"MZ", |g| last = g).unwrap();
            assert_eq!(last, exe.len() as u64);
            assert_eq!(std::fs::read(&dest).unwrap(), exe);

            // 지문이 다르면 파일을 남기지 않는다
            let mut bad = f.clone();
            bad.sha256 = "0".repeat(64);
            assert!(download(&agent, &bad, &dest, b"MZ", |_| {}).unwrap_err().contains("지문"));
            assert!(!dest.exists());
            // 크기가 다르면(안내문보다 큰 파일) 받지 않는다
            let mut short = f.clone();
            short.size = 1000;
            assert!(download(&agent, &short, &dest, b"MZ", |_| {}).unwrap_err().contains("크기"));
            assert!(!dest.exists());
            // 지문과 크기가 맞아도 실행 파일이 아니면 받지 않는다
            let text = b"<html>not an exe, same length trick</html>".to_vec();
            let t = FileInfo { url: format!("{files}/text.exe"), sha256: sha(&text), size: text.len() as u64 };
            assert!(download(&agent, &t, &dest, b"MZ", |_| {}).unwrap_err().contains("실행 파일이 아닙니다"));
            assert!(!dest.exists());
            let _ = std::fs::remove_dir_all(&dir);
        }

        /// 실제 저장소에 닿는지(보안 연결 포함) 본다. 인터넷이 있어야 해서 평소 시험에서는 뺀다: cargo test --lib -- --ignored real_site
        #[test]
        #[ignore]
        fn real_site() {
            match fetch(&agent().unwrap(), crate::update::MANIFEST_URL, crate::update::PUBKEY) {
                Ok(p) => println!("안내문 확인: 버전 {}", p.version),
                Err(e) if e.contains("아직 올라와 있지 않습니다") => println!("연결됨, 안내문은 아직 없음"),
                Err(e) => panic!("{e}"),
            }
        }

        #[test]
        fn swap_in_place() {
            let dir = tmpdir("swap1");
            let exe = dir.join("dvarim.exe");
            std::fs::write(&exe, b"old").unwrap();
            std::fs::write(dir.join("dvarim.이전판.exe"), b"older").unwrap();
            let tmp = temp_path(&exe).unwrap();
            std::fs::write(&tmp, b"new").unwrap();
            assert_eq!(swap(&exe, &tmp, "1.3.2", "1.3.3").unwrap(), exe);
            assert_eq!(std::fs::read(&exe).unwrap(), b"new");
            assert_eq!(std::fs::read(dir.join("dvarim.이전판.exe")).unwrap(), b"old");
            assert!(!tmp.exists());
            // 새 파일이 없으면 옛것이 제자리에 남는다
            assert!(swap(&exe, &tmp, "1.3.3", "1.3.4").is_err());
            assert_eq!(std::fs::read(&exe).unwrap(), b"new");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn mac_bundle_swap() {
            let dir = tmpdir("swap3");
            let mk = |p: &Path, body: &[u8]| {
                std::fs::create_dir_all(p.join("Contents/MacOS")).unwrap();
                std::fs::write(p.join("Contents/MacOS/dvarim"), body).unwrap();
            };
            let bundle = dir.join("Applications/드바림 성경.app");
            mk(&bundle, b"old");
            let new = dir.join("new");
            mk(&new.join("드바림 성경.app"), b"new");
            let app = find_app(&new, "dvarim").unwrap();
            let backup = dir.join("old");
            swap_bundle(&bundle, &app, &backup).unwrap();
            assert_eq!(std::fs::read(bundle.join("Contents/MacOS/dvarim")).unwrap(), b"new");
            assert_eq!(std::fs::read(backup.join("Contents/MacOS/dvarim")).unwrap(), b"old");
            // 새 꾸러미가 없으면 지금 것이 제자리에 남는다
            assert!(swap_bundle(&bundle, &app, &dir.join("old2")).is_err());
            assert_eq!(std::fs::read(bundle.join("Contents/MacOS/dvarim")).unwrap(), b"new");
            // 실행 파일 이름이 다르거나, 앱이 둘이면 받지 않는다
            mk(&new.join("가.app"), b"x");
            assert!(find_app(&new, "other").is_err());
            mk(&new.join("나.app"), b"y");
            assert!(find_app(&new, "dvarim").is_err());
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn swap_versioned_name() {
            let dir = tmpdir("swap2");
            let exe = dir.join("드바림 성경 1.3.2.exe");
            std::fs::write(&exe, b"old").unwrap();
            let tmp = temp_path(&exe).unwrap();
            std::fs::write(&tmp, b"new").unwrap();
            let got = swap(&exe, &tmp, "1.3.2", "1.3.3").unwrap();
            assert_eq!(got, dir.join("드바림 성경 1.3.3.exe"));
            assert_eq!(std::fs::read(&got).unwrap(), b"new");
            assert_eq!(std::fs::read(&exe).unwrap(), b"old");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

/// 새 버전이 있는지 확인한다. { current, version, date, notes, size, newer }
#[cfg(any(windows, target_os = "macos"))]
#[tauri::command(async)]
pub fn update_check(app: tauri::AppHandle) -> Result<Value, String> {
    use crate::update_core as core;
    let current = app.package_info().version.to_string();
    let p = desk::fetch(&desk::agent()?, &desk::manifest_url(), PUBKEY)?;
    let file = p.files.get(desk::KEY);
    Ok(serde_json::json!({
        "current": current,
        "version": p.version,
        "date": p.date,
        "notes": p.notes,
        "size": file.map(|f| f.size).unwrap_or(0),
        "newer": file.is_some() && core::newer(&current, &p.version)?,
    }))
}

/// 새 버전을 내려받아 바꿔 끼우고 다시 켠다. 진행은 "update-progress" 사건({ got, total })으로 알린다.
#[cfg(any(windows, target_os = "macos"))]
#[tauri::command(async)]
pub fn update_apply(app: tauri::AppHandle) -> Result<(), String> {
    apply(&app)
}

#[cfg(any(windows, target_os = "macos"))]
fn apply(app: &tauri::AppHandle) -> Result<(), String> {
    use crate::update_core as core;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Emitter;
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("이미 업데이트를 내려받고 있습니다".into());
    }
    let r = (|| -> Result<(), String> {
        let current = app.package_info().version.to_string();
        // 화면이 준 값을 믿지 않고 안내문을 다시 받아 확인한다
        let agent = desk::agent()?;
        let p = desk::fetch(&agent, &desk::manifest_url(), PUBKEY)?;
        let f = p.files.get(desk::KEY).ok_or("이 버전에는 이 컴퓨터용 파일이 없습니다")?;
        if !core::newer(&current, &p.version)? {
            return Err("이미 가장 새 버전입니다".into());
        }
        let total = f.size;
        let mut shown = 0u64;
        install(&agent, f, &current, &p.version, |got| {
            // 1%쯤 늘 때마다 화면에 알린다
            if got == total || got - shown >= (total / 100).max(1) {
                shown = got;
                let _ = app.emit("update-progress", serde_json::json!({ "got": got, "total": total }));
            }
        })
    })();
    BUSY.store(false, Ordering::SeqCst);
    if r.is_ok() {
        app.exit(0);
    }
    r
}

/// 윈도우: 새 실행 파일을 실행 파일 옆에 받아 바꿔 끼우고 켠다.
#[cfg(windows)]
fn install(agent: &ureq::Agent, f: &crate::update_core::FileInfo, current: &str, new: &str, progress: impl FnMut(u64)) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("실행 파일 위치를 알아내지 못했습니다: {e}"))?;
    let tmp = desk::temp_path(&exe)?;
    desk::download(agent, f, &tmp, desk::MAGIC, progress)?;
    let next = desk::swap(&exe, &tmp, current, new).map_err(|e| {
        // 바꿔 끼우지 못했으면 내려받은 파일을 남기지 않는다
        let _ = std::fs::remove_file(&tmp);
        e
    })?;
    let dir = next.parent().map(|d| d.to_path_buf()).unwrap_or_default();
    // 새 버전을 켠다. 시험용 표시(DVARIM_UPDATE_TEST)는 물려주지 않는다(되풀이 방지).
    std::process::Command::new(&next)
        .current_dir(dir)
        .env_remove("DVARIM_UPDATE_TEST")
        .spawn()
        .map_err(|e| format!("업데이트는 마쳤지만 새 버전을 켜지 못했습니다. 프로그램을 닫고 다시 켜 주세요: {e}"))?;
    Ok(())
}

/// 맥: 앱 꾸러미를 묶은 tar.gz를 임시 폴더에 받아 풀고, 지금 꾸러미와 바꿔 끼운 뒤 켠다.
/// 옛 꾸러미는 임시 폴더에 남는다(맥이 알아서 비운다). 성경 자료와 내 기록은 꾸러미 밖(Application Support)에 있어 그대로다.
#[cfg(target_os = "macos")]
fn install(agent: &ureq::Agent, f: &crate::update_core::FileInfo, _current: &str, _new: &str, progress: impl FnMut(u64)) -> Result<(), String> {
    use std::process::Command;
    let exe = std::env::current_exe().map_err(|e| format!("실행 파일 위치를 알아내지 못했습니다: {e}"))?;
    let name = exe.file_name().and_then(|s| s.to_str()).ok_or("실행 파일 이름을 읽지 못했습니다")?;
    // …/드바림 성경.app/Contents/MacOS/dvarim 의 세 칸 위가 꾸러미
    let bundle = exe.ancestors().nth(3).filter(|b| b.extension().is_some_and(|x| x == "app")).ok_or("앱 꾸러미로 실행한 것이 아니어서 업데이트할 수 없습니다")?;
    let work = std::env::temp_dir().join(format!("dvarim-update-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    let new = work.join("new");
    std::fs::create_dir_all(&new).map_err(|e| format!("임시 폴더를 만들지 못했습니다: {e}"))?;
    let r = (|| -> Result<(), String> {
        let tgz = work.join("new.tar.gz");
        desk::download(agent, f, &tgz, desk::MAGIC, progress)?;
        let ok = Command::new("/usr/bin/tar").arg("-xzf").arg(&tgz).arg("-C").arg(&new).status().map(|s| s.success()).unwrap_or(false);
        if !ok {
            return Err("업데이트 파일을 풀지 못했습니다".into());
        }
        desk::swap_bundle(bundle, &desk::find_app(&new, name)?, &work.join("old"))
    })();
    // 실패했으면 받은 것을 치운다. 다만 지금 앱을 제자리에 돌려놓지 못했으면 옛 앱이 work 안에 있으니 지우지 않는다
    if r.is_err() && bundle.exists() {
        let _ = std::fs::remove_dir_all(&work);
    }
    r?;
    Command::new("/usr/bin/open")
        .arg("-n")
        .arg(bundle)
        .spawn()
        .map_err(|e| format!("업데이트는 마쳤지만 새 버전을 켜지 못했습니다. 프로그램을 닫고 다시 켜 주세요: {e}"))?;
    Ok(())
}

/// 시험할 때만: 환경 변수 DVARIM_UPDATE_URL(127.0.0.1 주소)과 DVARIM_UPDATE_TEST=apply 가 함께 있으면,
/// 켜진 뒤 누르지 않아도 업데이트를 한 번 해 본다. 서명 확인은 똑같이 거친다. 결과는 실행 파일 옆 dvarim.업데이트시험.txt 에 적는다.
#[cfg(windows)]
pub fn test_hook(app: tauri::AppHandle) {
    let local = matches!(std::env::var("DVARIM_UPDATE_URL"), Ok(u) if u.starts_with("http://127.0.0.1:"));
    if !local || std::env::var("DVARIM_UPDATE_TEST").as_deref() != Ok("apply") {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        let log = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("dvarim.업데이트시험.txt")));
        let r = apply(&app);
        if let Some(log) = log {
            let _ = std::fs::write(log, match r {
                Ok(()) => "ok".to_string(),
                Err(e) => format!("error: {e}"),
            });
        }
    });
}

#[cfg(not(windows))]
pub fn test_hook(_app: tauri::AppHandle) {}

/// 안드로이드: 안내문이 놓인 주소. 받아 오는 일은 앱 쪽(MainActivity.kt)이 하고, 그 글을 update_verify 로 넘긴다.
#[tauri::command]
pub fn update_source() -> String {
    MANIFEST_URL.to_string()
}

/// 안드로이드: 받아 온 안내문의 서명을 확인하고 이 기기용 파일 정보를 준다.
/// { current, version, date, notes, size, newer, url, sha256 }
#[tauri::command]
pub fn update_verify(app: tauri::AppHandle, text: String) -> Result<Value, String> {
    use crate::update_core as core;
    let current = app.package_info().version.to_string();
    let p = core::verify(text.as_bytes(), PUBKEY)?;
    let file = p.files.get("android").filter(|f| f.url.starts_with("https://") && core::url_ok(&f.url));
    Ok(serde_json::json!({
        "current": current,
        "version": p.version,
        "date": p.date,
        "notes": p.notes,
        "size": file.map(|f| f.size).unwrap_or(0),
        "url": file.map(|f| f.url.as_str()).unwrap_or(""),
        "sha256": file.map(|f| f.sha256.as_str()).unwrap_or(""),
        "newer": file.is_some() && core::newer(&current, &p.version)?,
    }))
}

// 휴대폰·탭: 내려받아 바꿔 끼우는 일은 프로그램이 하지 않는다(안드로이드는 위의 두 명령과 앱 쪽 코드로, 아이폰은 TestFlight·App Store로 한다)
#[cfg(not(any(windows, target_os = "macos")))]
#[tauri::command]
pub fn update_check() -> Result<Value, String> {
    Err("이 기기에서는 아직 온라인 업데이트를 쓸 수 없습니다".into())
}

#[cfg(not(any(windows, target_os = "macos")))]
#[tauri::command]
pub fn update_apply() -> Result<(), String> {
    Err("이 기기에서는 아직 온라인 업데이트를 쓸 수 없습니다".into())
}
