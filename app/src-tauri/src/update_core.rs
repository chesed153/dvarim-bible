//! 온라인 업데이트의 판단 부분: 안내문(latest.json)을 읽고, 서명을 확인하고, 버전을 견준다.
//! 창·네트워크와 떨어져 있어서 어느 운영체제에서나 시험할 수 있고, 배포 도구(tools\dvrelease)도 이 파일을 그대로 쓴다.
//!
//! 안내문의 꼴: {"payload": "<JSON 글>", "sig": "<서명 128글자>"}
//! 서명은 payload 글자 그대로에 대한 ed25519 서명이다. 그래서 버전·설명·주소·파일 지문 가운데
//! 하나라도 바뀌면 서명이 맞지 않는다. 서명 열쇠는 배포하는 사람의 PC에만 있고, 프로그램에는 공개 열쇠만 들어 있다.

use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use std::collections::BTreeMap;

/// payload의 "app" 값. 같은 열쇠로 서명한 다른 글이 업데이트 안내문으로 쓰이지 못하게 한다.
pub const APP: &str = "dvarim";

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    sig: String,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct FileInfo {
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Payload {
    pub app: String,
    pub version: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub files: BTreeMap<String, FileInfo>,
}

pub fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len() * 2);
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

pub fn unhex(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim();
    if s.len() % 2 != 0 || !s.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("16진수 글이 아닙니다".into());
    }
    Ok((0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect())
}

/// "1.3.2" → [1, 3, 2]. 숫자 셋이 아니면 받지 않는다.
pub fn parse_version(v: &str) -> Result<[u32; 3], String> {
    let p: Vec<&str> = v.trim().split('.').collect();
    if p.len() != 3 {
        return Err(format!("버전 표기가 올바르지 않습니다: {v}"));
    }
    let mut out = [0u32; 3];
    for (i, s) in p.iter().enumerate() {
        if s.is_empty() || s.len() > 6 || !s.bytes().all(|c| c.is_ascii_digit()) {
            return Err(format!("버전 표기가 올바르지 않습니다: {v}"));
        }
        out[i] = s.parse().map_err(|_| format!("버전 표기가 올바르지 않습니다: {v}"))?;
    }
    Ok(out)
}

/// new가 cur보다 높은 버전인가
pub fn newer(cur: &str, new: &str) -> Result<bool, String> {
    Ok(parse_version(new)? > parse_version(cur)?)
}

/// 안내문을 읽어 서명을 확인하고 내용을 돌려준다. 서명이 맞지 않으면 내용을 읽지 않는다.
pub fn verify(manifest: &[u8], pubkey_hex: &str) -> Result<Payload, String> {
    let env: Envelope = serde_json::from_slice(manifest).map_err(|_| "업데이트 안내문을 읽지 못했습니다".to_string())?;
    let key: [u8; 32] = unhex(pubkey_hex)?.try_into().map_err(|_| "공개 열쇠가 올바르지 않습니다".to_string())?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| "공개 열쇠가 올바르지 않습니다".to_string())?;
    let bad = || "업데이트 안내문의 서명이 맞지 않습니다".to_string();
    let sig: [u8; 64] = unhex(&env.sig).map_err(|_| bad())?.try_into().map_err(|_| bad())?;
    key.verify_strict(env.payload.as_bytes(), &Signature::from_bytes(&sig)).map_err(|_| bad())?;
    let p: Payload = serde_json::from_str(&env.payload).map_err(|_| "업데이트 안내문의 내용을 읽지 못했습니다".to_string())?;
    if p.app != APP {
        return Err("드바림 성경의 업데이트 안내문이 아닙니다".into());
    }
    parse_version(&p.version)?;
    for f in p.files.values() {
        if f.sha256.len() != 64 || unhex(&f.sha256).is_err() || f.size == 0 {
            return Err("업데이트 안내문의 파일 정보가 올바르지 않습니다".into());
        }
    }
    Ok(p)
}

/// 내려받을 주소로 받아들일 수 있는가. https만 받고, 시험할 때의 내 컴퓨터 주소(127.0.0.1)는 따로 허락한다.
pub fn url_ok(url: &str) -> bool {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://127.0.0.1:"));
    matches!(rest, Some(r) if !r.is_empty() && !r.contains(|c: char| c.is_whitespace() || c.is_control()))
}

/// 실행 파일 이름에 지금 버전이 들어 있으면 새 버전으로 바꾼 이름을 준다("드바림 성경 1.3.2.exe" → "드바림 성경 1.3.3.exe").
/// 들어 있지 않으면(dvarim.exe) 같은 이름을 준다.
pub fn next_name(name: &str, cur: &str, new: &str) -> String {
    if !cur.is_empty() && name.contains(cur) {
        name.replacen(cur, new, 1)
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn sign(payload: &str, k: &SigningKey) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({ "payload": payload, "sig": hex(&k.sign(payload.as_bytes()).to_bytes()) })).unwrap()
    }

    fn payload(ver: &str) -> String {
        serde_json::json!({
            "app": "dvarim", "version": ver, "date": "2026-12-12", "notes": "절 고르기 개선",
            "files": { "windows": { "url": "https://example.org/dvarim.exe", "sha256": "ab".repeat(32), "size": 1234 } }
        })
        .to_string()
    }

    #[test]
    fn versions() {
        assert_eq!(parse_version("1.3.2").unwrap(), [1, 3, 2]);
        assert!(newer("1.3.2", "1.3.3").unwrap());
        assert!(newer("1.3.9", "1.3.10").unwrap());
        assert!(newer("1.9.9", "2.0.0").unwrap());
        assert!(!newer("1.3.2", "1.3.2").unwrap());
        assert!(!newer("1.3.2", "1.3.1").unwrap());
        for bad in ["", "1.3", "1.3.2.1", "1.3.x", "v1.3.2", "1..2", "1.3.-2", "1.3.99999999"] {
            assert!(parse_version(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn good_manifest() {
        let k = key();
        let p = verify(&sign(&payload("1.3.3"), &k), &hex(k.verifying_key().as_bytes())).unwrap();
        assert_eq!(p.version, "1.3.3");
        assert_eq!(p.notes, "절 고르기 개선");
        assert_eq!(p.files["windows"].size, 1234);
    }

    #[test]
    fn tampered_or_foreign() {
        let k = key();
        let pk = hex(k.verifying_key().as_bytes());
        // 내용을 한 글자 바꾸면 서명이 맞지 않는다
        let good = sign(&payload("1.3.3"), &k);
        let mut v: serde_json::Value = serde_json::from_slice(&good).unwrap();
        let changed = v["payload"].as_str().unwrap().replace("example.org", "example.com");
        v["payload"] = changed.into();
        assert_eq!(verify(&serde_json::to_vec(&v).unwrap(), &pk).unwrap_err(), "업데이트 안내문의 서명이 맞지 않습니다");
        // 다른 열쇠로 서명한 것
        let other = SigningKey::from_bytes(&[9u8; 32]);
        assert!(verify(&sign(&payload("1.3.3"), &other), &pk).is_err());
        // 서명이 없거나 짧은 것, JSON이 아닌 것
        assert!(verify(br#"{"payload":"{}","sig":""}"#, &pk).is_err());
        assert!(verify(br#"{"payload":"{}","sig":"abcd"}"#, &pk).is_err());
        assert!(verify(b"<html>404</html>", &pk).is_err());
        // 서명은 맞지만 다른 앱의 글, 버전이 이상한 글, 파일 지문이 이상한 글
        let foreign = payload("1.3.3").replace("\"dvarim\"", "\"other\"");
        assert_eq!(verify(&sign(&foreign, &k), &pk).unwrap_err(), "드바림 성경의 업데이트 안내문이 아닙니다");
        assert!(verify(&sign(&payload("1.3"), &k), &pk).is_err());
        let short = payload("1.3.3").replace(&"ab".repeat(32), "abcd");
        assert!(verify(&sign(&short, &k), &pk).is_err());
    }

    #[test]
    fn urls_and_names() {
        assert!(url_ok("https://github.com/a/b/releases/download/v1.3.3/dvarim-1.3.3-windows.exe"));
        assert!(url_ok("http://127.0.0.1:8123/x.exe"));
        assert!(!url_ok("http://example.org/x.exe"));
        assert!(!url_ok("http://127.0.0.1.evil.org/x.exe"));
        assert!(!url_ok("file:///c:/x.exe"));
        assert!(!url_ok("https://"));
        assert!(!url_ok("https://a b"));
        assert_eq!(next_name("드바림 성경 1.3.2.exe", "1.3.2", "1.3.3"), "드바림 성경 1.3.3.exe");
        assert_eq!(next_name("dvarim.exe", "1.3.2", "1.3.3"), "dvarim.exe");
    }
}
