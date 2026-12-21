//! 드바림 성경 배포 도구
//!
//!   dvrelease keygen <열쇠 파일>            서명 열쇠를 새로 만든다(이미 있으면 만들지 않는다). 공개 열쇠만 화면에 보여 준다.
//!   dvrelease pubkey <열쇠 파일>            공개 열쇠를 보여 준다.
//!   dvrelease make --key <열쇠 파일> --version 1.3.3 --notes <설명 글 파일> --base <내려받기 주소 앞부분> --out <폴더>
//!                  [--windows <dvarim.exe>] [--android <업데이트 apk>] [--macos <앱 꾸러미.app.tar.gz>] [--date 2026-12-12]
//!                                           올릴 파일을 <폴더>에 이름 맞춰 복사하고 latest.json을 만든다.
//!   dvrelease check <latest.json> <공개 열쇠> 안내문의 서명을 확인하고 내용을 보여 준다.
//!
//! 서명 열쇠 파일은 이 PC에만 둔다. 이 도구는 열쇠 내용을 화면에 찍지 않는다.

#[path = "../../../app/src-tauri/src/update_core.rs"]
#[allow(dead_code)]
mod update_core;

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use update_core::hex;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let r = match a.first().map(String::as_str) {
        Some("keygen") if a.len() == 2 => keygen(Path::new(&a[1])),
        Some("pubkey") if a.len() == 2 => load_key(Path::new(&a[1])).map(|k| println!("{}", hex(k.verifying_key().as_bytes()))),
        Some("make") => make(&a[1..]),
        Some("check") if a.len() == 3 => check(Path::new(&a[1]), &a[2]),
        _ => Err("쓰는 법: dvrelease keygen|pubkey|make|check … (자세한 것은 src\\main.rs 머리말)".into()),
    };
    if let Err(e) = r {
        eprintln!("오류: {e}");
        std::process::exit(1);
    }
}

fn keygen(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Err(format!("열쇠 파일이 이미 있습니다: {} (덮어쓰지 않습니다)", path.display()));
    }
    let mut seed = [0u8; 32];
    getrandom::getrandom(&mut seed).map_err(|e| format!("난수를 얻지 못했습니다: {e}"))?;
    let key = SigningKey::from_bytes(&seed);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, hex(&seed)).map_err(|e| format!("열쇠 파일을 쓰지 못했습니다: {e}"))?;
    println!("{}", hex(key.verifying_key().as_bytes()));
    Ok(())
}

fn load_key(path: &Path) -> Result<SigningKey, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("열쇠 파일을 읽지 못했습니다: {e}"))?;
    let seed: [u8; 32] = update_core::unhex(&text)
        .map_err(|_| "열쇠 파일의 내용이 올바르지 않습니다".to_string())?
        .try_into()
        .map_err(|_| "열쇠 파일의 내용이 올바르지 않습니다".to_string())?;
    Ok(SigningKey::from_bytes(&seed))
}

fn opt<'a>(a: &'a [String], name: &str) -> Option<&'a str> {
    a.iter().position(|x| x == name).and_then(|i| a.get(i + 1)).map(String::as_str)
}

fn need<'a>(a: &'a [String], name: &str) -> Result<&'a str, String> {
    opt(a, name).ok_or_else(|| format!("{name} 값이 필요합니다"))
}

/// 파일을 복사하면서 지문(sha256)과 크기를 잰다
fn copy_hash(from: &Path, to: &Path) -> Result<(String, u64), String> {
    let mut f = std::fs::File::open(from).map_err(|e| format!("{}: {e}", from.display()))?;
    let mut out = std::fs::File::create(to).map_err(|e| format!("{}: {e}", to.display()))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        std::io::Write::write_all(&mut out, &buf[..n]).map_err(|e| e.to_string())?;
        size += n as u64;
    }
    Ok((hex(&h.finalize()), size))
}

/// 1970-01-01부터의 날수 → (해, 달, 날)
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m, d)
}

fn make(a: &[String]) -> Result<(), String> {
    let key = load_key(Path::new(need(a, "--key")?))?;
    let version = need(a, "--version")?;
    update_core::parse_version(version)?;
    let notes = std::fs::read_to_string(need(a, "--notes")?).map_err(|e| format!("설명 글 파일을 읽지 못했습니다: {e}"))?;
    let notes = notes.trim_start_matches('\u{feff}').trim().replace("\r\n", "\n");
    let base = need(a, "--base")?.trim_end_matches('/');
    let out = PathBuf::from(need(a, "--out")?);
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let date = match opt(a, "--date") {
        Some(d) => d.to_string(),
        None => {
            // 한국 시각(UTC+9)의 오늘
            let s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs() as i64;
            let (y, m, d) = civil((s + 9 * 3600).div_euclid(86400));
            format!("{y:04}-{m:02}-{d:02}")
        }
    };
    let mut files = serde_json::Map::new();
    for (flag, platform, name) in [
        ("--windows", "windows", format!("dvarim-{version}-windows.exe")),
        ("--android", "android", format!("dvarim-{version}-android.apk")),
        ("--macos", "macos", format!("dvarim-{version}-macos.app.tar.gz")),
    ] {
        let Some(src) = opt(a, flag) else { continue };
        let (sha, size) = copy_hash(Path::new(src), &out.join(&name))?;
        let url = format!("{base}/{name}");
        if !update_core::url_ok(&url) {
            return Err(format!("내려받기 주소가 올바르지 않습니다: {url}"));
        }
        println!("{platform}: {name} ({size} 바이트)");
        files.insert(platform.into(), serde_json::json!({ "url": url, "sha256": sha, "size": size }));
    }
    if files.is_empty() {
        return Err("--windows, --android, --macos 가운데 하나는 있어야 합니다".into());
    }
    let payload = serde_json::json!({ "app": update_core::APP, "version": version, "date": date, "notes": notes, "files": files }).to_string();
    let sig = hex(&key.sign(payload.as_bytes()).to_bytes());
    let manifest = serde_json::to_vec_pretty(&serde_json::json!({ "payload": payload, "sig": sig })).map_err(|e| e.to_string())?;
    // 쓰기 전에, 앱과 똑같은 방법으로 한 번 확인한다
    update_core::verify(&manifest, &hex(key.verifying_key().as_bytes()))?;
    std::fs::write(out.join("latest.json"), &manifest).map_err(|e| e.to_string())?;
    println!("latest.json: 버전 {version}, 날짜 {date}");
    Ok(())
}

fn check(path: &Path, pubkey: &str) -> Result<(), String> {
    let p = update_core::verify(&std::fs::read(path).map_err(|e| e.to_string())?, pubkey)?;
    println!("서명이 맞습니다. 버전 {} ({})", p.version, p.date);
    for (k, f) in &p.files {
        println!("{k}: {} ({} 바이트, {})", f.url, f.size, f.sha256);
    }
    println!("{}", p.notes);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn dates() {
        assert_eq!(super::civil(0), (1970, 1, 1));
        assert_eq!(super::civil(20798), (2026, 12, 11));
        assert_eq!(super::civil(19782), (2024, 2, 29));
    }
}
