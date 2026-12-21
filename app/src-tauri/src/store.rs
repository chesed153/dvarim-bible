//! 자료 연결 열기: data 폴더의 dvarim.db(성경 데이터)를 main으로 열고 user.db(내 기록)를 u,
//! grand.db(주석 원본 쪽)를 g, xref.db(관주 업데이트)를 x로 붙인다.
//!
//! 보안 짜임
//! - 성경 자료(main·g·x)는 `mode=ro` URI로 읽기 전용으로 연다. 쓰기는 u(user.db)에만 된다.
//!   화면(app.js)이 쓰는 SQL은 모두 `u.` 표에만 쓰고, 그 밖에는 begin/commit뿐이다(1.2.0 기준 확인).
//! - 다 붙인 뒤에는 ATTACH/DETACH를 막는다(권한 검사 + 붙일 수 있는 개수 한도를 지금 개수로).
//!   그래서 화면 쪽 SQL로 새 파일을 만들거나(ATTACH, VACUUM INTO) 붙은 자료를 떼어 낼 수 없다.
//! - load_extension은 켜지 않는다(rusqlite 기본값이 꺼짐).
//!
//! 운영체제와 상관없는 코드라 윈도우에서 `cargo test`로 시험한다.

use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

/// 파일 경로를 SQLite URI(`file:///C:/...?mode=ro`)로 바꾼다. 공백·한글·#·% 등은 퍼센트 부호로 적는다.
pub fn uri(path: &Path, mode: &str) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/");
    // 윈도우의 \\?\ 앞머리를 걷어 낸다(\\?\UNC\서버\... → //서버/...)
    if let Some(rest) = s.strip_prefix("//?/UNC/") {
        s = format!("//{rest}");
    } else if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    // C:/... 처럼 드라이브 글자로 시작하면 앞에 /를 붙여 file:///C:/... 꼴로
    if !s.starts_with('/') {
        s.insert(0, '/');
    }
    let mut out = String::from("file://");
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out.push_str("?mode=");
    out.push_str(mode);
    out
}

/// 보충 역본(data\add\*.db, tools/make_addon.py로 만든 것)을 dvarim.db에 합친다. 1.2.2부터.
/// - 보충 파일 하나 = 역본 하나: versions(name, lang, kind, file, ord) 한 줄 + verses(b, c, v, t).
/// - 같은 이름의 역본이 이미 있으면 건너뛴다(여러 번 불러도 안전). 새 역본은 지금 가장 큰 vid 다음 번호를 받는다
///   (기존 vid는 그대로라 내 기록의 역본 설정이 흔들리지 않는다).
/// - 역본 하나를 트랜잭션 하나로 넣는다. 도중에 꺼져도 반쯤 들어간 채로 남지 않는다.
/// - 실패해도(다른 프로그램이 잡고 있음, 쓰기 권한 없음 등) 앱은 그대로 열고, 다음에 켤 때 다시 해 본다.
/// 합친 역본 이름들을 돌려준다.
pub fn merge_addons(dir: &Path) -> Vec<String> {
    let mut done = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir.join("add")) else { return done };
    let mut files: Vec<_> = rd
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("db")))
        .collect();
    if files.is_empty() {
        return done;
    }
    files.sort();
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(con) = Connection::open_with_flags(uri(&dir.join("dvarim.db"), "rw"), flags) else { return done };
    let _ = con.busy_timeout(std::time::Duration::from_secs(5));
    for f in files {
        if let Ok(Some(name)) = merge_one(&con, &f) {
            done.push(name);
        }
    }
    done
}

fn merge_one(con: &Connection, f: &Path) -> rusqlite::Result<Option<String>> {
    con.execute("ATTACH DATABASE ?1 AS addon", [uri(f, "ro")])?;
    let r = (|| {
        let rows: Vec<(String, String, String, String, i64)> = con
            .prepare("SELECT name, lang, kind, file, ord FROM addon.versions")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
            .collect::<Result<_, _>>()?;
        let [(name, lang, kind, file, ord)] = &rows[..] else { return Ok(None) };
        let have: i64 = con.query_row("SELECT count(*) FROM main.versions WHERE name=?1", [name], |r| r.get(0))?;
        if have > 0 {
            return Ok(None);
        }
        let tx = con.unchecked_transaction()?;
        let vid: i64 = tx.query_row("SELECT ifnull(max(vid), 0) + 1 FROM main.versions", [], |r| r.get(0))?;
        tx.execute("INSERT INTO main.versions(vid, name, lang, kind, file, ord) VALUES(?1, ?2, ?3, ?4, ?5, ?6)", rusqlite::params![vid, name, lang, kind, file, ord])?;
        let n = tx.execute("INSERT OR IGNORE INTO main.verses(vid, b, c, v, t) SELECT ?1, b, c, v, t FROM addon.verses WHERE b BETWEEN 1 AND 66 AND v > 0", [vid])?;
        if n == 0 {
            return Ok(None); // 빈 보충 파일: 되돌린다(tx가 버려지며 롤백)
        }
        tx.commit()?;
        Ok(Some(name.clone()))
    })();
    let _ = con.execute("DETACH DATABASE addon", []);
    r
}

/// data 폴더의 자료를 열어 화면에 내어 줄 연결 하나를 만든다.
pub fn open_dir(dir: &Path) -> Result<Connection, String> {
    open_dirs(dir, dir)
}

/// 성경 자료 폴더와 내 기록(user.db) 폴더가 다른 경우(아이폰: 자료는 앱 꾸러미 안이라 읽기만 된다).
pub fn open_dirs(dir: &Path, user: &Path) -> Result<Connection, String> {
    let bible = dir.join("dvarim.db");
    if !bible.exists() {
        return Err(format!("{} 파일이 없습니다", bible.display()));
    }
    // 보충 역본이 있으면 먼저 합친다(읽기 전용 연결을 열기 전에, 따로 쓰기 연결로)
    merge_addons(dir);
    // 연결 자체는 읽기·쓰기로 열어야 user.db를 쓰기로 붙일 수 있다. main은 URI의 mode=ro로 읽기 전용.
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let con = Connection::open_with_flags(uri(&bible, "ro"), flags).map_err(|e| e.to_string())?;
    con.execute("ATTACH DATABASE ?1 AS u", [uri(&user.join("user.db"), "rwc")]).map_err(|e| e.to_string())?;
    // 그랜드 종합 주석(원본 쪽 묶음)은 있을 때만 붙인다
    let grand = dir.join("grand.db");
    if grand.exists() {
        con.execute("ATTACH DATABASE ?1 AS g", [uri(&grand, "ro")]).map_err(|e| e.to_string())?;
    }
    // 관주(업데이트 파일로 따로 받은 것)는 있을 때만 붙인다. 화면은 표 이름 xref로 그대로 읽는다.
    let xref = dir.join("xref.db");
    if xref.exists() {
        let _ = con.execute("ATTACH DATABASE ?1 AS x", [uri(&xref, "ro")]);
    }
    tune(&con);
    lock_down(&con)?;
    Ok(con)
}

/// 읽기 성능 설정. 윈도우는 1.2.0과 같게 두고, 안드로이드에서만 바꾼다.
fn tune(con: &Connection) {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        // 안드로이드에는 SQLite 임시 파일 자리(/tmp 등)가 없다. 정렬·임시 표는 메모리에서.
        let _ = con.execute_batch("PRAGMA temp_store = MEMORY;");
        // 읽기 전용 자료는 메모리 사상(mmap)으로 읽으면 복사가 줄어든다(파일 쪽 메모리라 모자라면 OS가 거둬 간다).
        // 캐시는 폰 메모리를 생각해 main 8MB, g 4MB.
        for (db, cache) in [("main", -8192), ("g", -4096)] {
            let _ = con.execute_batch(&format!("PRAGMA {db}.mmap_size = 268435456; PRAGMA {db}.cache_size = {cache};"));
        }
    }
}

/// 이제부터 ATTACH/DETACH를 못 하게 한다. 붙인 자료가 다 붙은 뒤에 부른다.
pub fn lock_down(con: &Connection) -> Result<(), String> {
    let attached: i32 = con
        .query_row("SELECT count(*) FROM pragma_database_list WHERE name NOT IN ('main','temp')", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    con.set_limit(Limit::SQLITE_LIMIT_ATTACHED, attached);
    // `ATTACH ?1`처럼 파일 이름이 묶음 변수면 SQLite가 이름 없이 묻고, rusqlite는 그것을 Unknown으로 넘긴다. 둘 다 막는다.
    con.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        AuthAction::Unknown { code, .. } if code == rusqlite::ffi::SQLITE_ATTACH || code == rusqlite::ffi::SQLITE_DETACH => Authorization::Deny,
        _ => Authorization::Allow,
    }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        // 공백·한글·#·%가 든 폴더에서도 URI가 맞는지 함께 본다
        let d = std::env::temp_dir().join(format!("드바림 시험 #% {}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn make_dir(name: &str) -> std::path::PathBuf {
        let d = tmp(name);
        let c = Connection::open(d.join("dvarim.db")).unwrap();
        c.execute_batch("CREATE TABLE verses(vid, b, c, v, t); INSERT INTO verses VALUES(1,1,1,1,'태초에');").unwrap();
        drop(c);
        let g = Connection::open(d.join("grand.db")).unwrap();
        g.execute_batch("CREATE TABLE pages(p INTEGER PRIMARY KEY, pdf BLOB); INSERT INTO pages VALUES(1, x'255044462d');").unwrap();
        drop(g);
        d
    }

    #[test]
    fn uri_forms() {
        assert_eq!(uri(Path::new(r"C:\a b\드.db"), "ro"), "file:///C:/a%20b/%EB%93%9C.db?mode=ro");
        assert_eq!(uri(Path::new("/data/user/0/org.dvarim.bible/data/dvarim.db"), "ro"), "file:///data/user/0/org.dvarim.bible/data/dvarim.db?mode=ro");
        assert_eq!(uri(Path::new(r"\\?\C:\x\y.db"), "rwc"), "file:///C:/x/y.db?mode=rwc");
        assert_eq!(uri(Path::new(r"\\?\UNC\srv\share\y.db"), "ro"), "file:////srv/share/y.db?mode=ro");
        assert_eq!(uri(Path::new(r"C:\a#b%c\y.db"), "ro"), "file:///C:/a%23b%25c/y.db?mode=ro");
    }

    #[test]
    fn read_only_and_no_attach() {
        let d = make_dir("ro");
        let con = open_dir(&d).unwrap();
        // 성경 자료는 읽힌다
        let t: String = con.query_row("SELECT t FROM verses", [], |r| r.get(0)).unwrap();
        assert_eq!(t, "태초에");
        let n: i64 = con.query_row("SELECT count(*) FROM g.pages", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        // main·g에는 못 쓴다
        assert!(con.execute("INSERT INTO verses VALUES(1,1,1,2,'x')", []).is_err());
        assert!(con.execute("UPDATE main.verses SET t='x'", []).is_err());
        assert!(con.execute("DELETE FROM g.pages", []).is_err());
        assert!(con.execute_batch("CREATE TABLE main.evil(a)").is_err());
        assert!(con.execute_batch("ANALYZE main").is_err());
        // 화면이 하는 일(1.2.0 app.js와 같은 꼴)은 u에 그대로 된다
        con.execute_batch(
            "CREATE TABLE IF NOT EXISTS u.settings(k TEXT PRIMARY KEY, v TEXT);
             CREATE TABLE IF NOT EXISTS u.readlog(b INTEGER, c INTEGER, at TEXT, PRIMARY KEY(b,c));
             CREATE TABLE IF NOT EXISTS u.notes(id INTEGER PRIMARY KEY, b INTEGER, c INTEGER, v INTEGER, title TEXT, body TEXT, at TEXT, up TEXT);",
        )
        .unwrap();
        con.execute_batch("ALTER TABLE u.readlog ADD COLUMN n INTEGER NOT NULL DEFAULT 1").unwrap();
        con.execute("insert into u.settings(k,v) values(?,?) on conflict(k) do update set v=excluded.v", ["base", "1"]).unwrap();
        con.execute_batch("begin").unwrap();
        con.execute(
            "with recursive s(c) as (select 1 union all select c+1 from s where c<?) insert into u.readlog(b,c,at,n) select ?,c,?,1 from s where true on conflict(b,c) do update set n=n+1, at=excluded.at",
            rusqlite::params![50, 1, "2026-12-10"],
        )
        .unwrap();
        con.execute(
            "insert into u.notes(b,c,v,title,body,at,up) select * from (select json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),json_extract(value,'$[6]') from json_each(?)) x",
            [r#"[[1,1,1,"제목","본문","a","b"]]"#],
        )
        .unwrap();
        con.execute_batch("commit").unwrap();
        con.execute("delete from u.readlog where n<=0", []).unwrap();
        let n: i64 = con.query_row("SELECT count(*) FROM u.readlog", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 50);
        // 임시 표는 그대로 된다(main이 아니라 temp에 생긴다)
        con.execute_batch("CREATE TEMP TABLE t1(a); INSERT INTO t1 VALUES(1); DROP TABLE t1;").unwrap();
        // 새 파일 붙이기·떼어 내기·VACUUM INTO는 막힌다
        let evil = d.join("evil.db");
        assert!(con.execute("ATTACH DATABASE ?1 AS e", [evil.to_string_lossy().to_string()]).is_err());
        assert!(con.execute_batch("ATTACH ':memory:' AS m").is_err());
        assert!(con.execute_batch(&format!("ATTACH '{}' AS e", evil.display())).is_err());
        assert!(con.execute_batch("DETACH DATABASE u").is_err());
        assert!(con.execute_batch("DETACH g").is_err());
        assert!(con.execute("VACUUM INTO ?1", [d.join("copy.db").to_string_lossy().to_string()]).is_err());
        assert!(con.execute("VACUUM u INTO ?1", [d.join("copy2.db").to_string_lossy().to_string()]).is_err());
        assert!(!evil.exists() && !d.join("copy.db").exists() && !d.join("copy2.db").exists());
        // 확장 불러오기는 꺼져 있다
        assert!(con.query_row("SELECT load_extension('x')", [], |r| r.get::<_, i64>(0)).is_err());
        // 붙은 자료는 그대로
        let names: Vec<String> = con.prepare("SELECT name FROM pragma_database_list WHERE name<>'temp'").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(names, ["main", "u", "g"]);
        // 두 겹이 따로따로도 막는지: 개수 한도를 풀어도 권한 검사가 막는다(묶음 변수·글자 둘 다)
        con.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 10);
        let e = con.execute("ATTACH DATABASE ?1 AS e", [evil.to_string_lossy().to_string()]).unwrap_err();
        assert!(e.to_string().contains("not authorized"), "{e}");
        let e = con.execute_batch("ATTACH ':memory:' AS m").unwrap_err();
        assert!(e.to_string().contains("not authorized"), "{e}");
        let e = con.execute_batch("DETACH g").unwrap_err();
        assert!(e.to_string().contains("not authorized"), "{e}");
        // VACUUM INTO는 안쪽에서 ATTACH를 하므로 권한 검사만으로도 막힌다
        assert!(con.execute("VACUUM INTO ?1", [d.join("probe.db").to_string_lossy().to_string()]).is_err());
        assert!(!d.join("probe.db").exists());
        // 권한 검사를 빼도 개수 한도가 막는다
        con.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
        con.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 2);
        let e = con.execute("ATTACH DATABASE ?1 AS e", [evil.to_string_lossy().to_string()]).unwrap_err();
        assert!(e.to_string().contains("too many attached"), "{e}");
        let e = con.execute("VACUUM INTO ?1", [d.join("copy.db").to_string_lossy().to_string()]).unwrap_err();
        assert!(e.to_string().contains("too many attached"), "{e}");
        assert!(!evil.exists() && !d.join("copy.db").exists());
        drop(con);
        // 원본 파일은 바뀌지 않았다
        let c = Connection::open(d.join("dvarim.db")).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM verses", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        drop(c);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn user_db_is_created_and_kept() {
        let d = make_dir("user");
        assert!(!d.join("user.db").exists());
        {
            let con = open_dir(&d).unwrap();
            con.execute_batch("CREATE TABLE u.notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO u.notes(body) VALUES('내 기록');").unwrap();
        }
        assert!(d.join("user.db").exists());
        let con = open_dir(&d).unwrap();
        let s: String = con.query_row("SELECT body FROM u.notes", [], |r| r.get(0)).unwrap();
        assert_eq!(s, "내 기록");
        drop(con);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// 진짜 data 폴더(경로에 한글·공백)로 열어 읽기만 해 본다. DVARIM_REAL_DATA가 있을 때만.
    #[test]
    fn real_data_if_requested() {
        let Some(d) = std::env::var_os("DVARIM_REAL_DATA") else { return };
        let con = open_dir(Path::new(&d)).unwrap();
        let n: i64 = con.query_row("SELECT count(*) FROM verses WHERE vid=(SELECT vid FROM versions WHERE name='개역한글')", [], |r| r.get(0)).unwrap();
        let pdf: Vec<u8> = con.query_row("SELECT pdf FROM g.pages WHERE p=?1", [1], |r| r.get(0)).unwrap();
        let x: i64 = con.query_row("SELECT count(*) FROM xref", [], |r| r.get(0)).unwrap();
        let s: i64 = con.query_row("SELECT count(*) FROM u.sqlite_master", [], |r| r.get(0)).unwrap();
        eprintln!("개역한글 {n}절, 주석 1쪽 {} 바이트, 관주 {x}, 내 기록 표 {s}", pdf.len());
        assert!(n > 30000 && pdf.starts_with(b"%PDF"));
        assert!(con.execute("DELETE FROM verses WHERE 0", []).unwrap_err().to_string().contains("readonly"));
    }

    #[test]
    fn missing_bible() {
        let d = tmp("missing");
        assert!(open_dir(&d).unwrap_err().contains("파일이 없습니다"));
        assert!(!d.join("user.db").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn addons_merge_once() {
        let d = tmp("addon");
        let c = Connection::open(d.join("dvarim.db")).unwrap();
        c.execute_batch(
            "CREATE TABLE versions(vid INTEGER PRIMARY KEY, name TEXT, lang TEXT, kind TEXT, file TEXT, ord INTEGER);
             CREATE TABLE verses(vid INTEGER, b INTEGER, c INTEGER, v INTEGER, t TEXT, PRIMARY KEY(vid,b,c,v)) WITHOUT ROWID;
             INSERT INTO versions VALUES(1,'개역한글','ko','text','a.bdb',0),(38,'몽골MAB2013','etc','text','s.bdb',600);
             INSERT INTO verses VALUES(1,1,1,1,'태초에'),(38,1,1,1,'Эхэнд');",
        )
        .unwrap();
        drop(c);
        // 보충 파일 없음: 아무 일 없음
        assert!(merge_addons(&d).is_empty());
        std::fs::create_dir_all(d.join("add")).unwrap();
        let mk = |file: &str, name: &str, rows: &str| {
            let a = Connection::open(d.join("add").join(file)).unwrap();
            a.execute_batch(&format!(
                "CREATE TABLE versions(name TEXT, lang TEXT, kind TEXT, file TEXT, ord INTEGER);
                 CREATE TABLE verses(b INTEGER, c INTEGER, v INTEGER, t TEXT, PRIMARY KEY(b,c,v)) WITHOUT ROWID;
                 INSERT INTO versions VALUES('{name}','etc','text','s{name}.bdb',600); {rows}"
            ))
            .unwrap();
        };
        mk("mn2019.db", "몽골MAB2019", "INSERT INTO verses VALUES(1,1,1,'Эхэнд Бурхан / —Гэрэл'),(1,1,2,'Газар'),(67,1,1,'밖'),(1,1,0,'제목');");
        mk("dup.db", "몽골MAB2013", "INSERT INTO verses VALUES(1,1,1,'겹침');");
        mk("empty.db", "빈것", "");
        std::fs::write(d.join("add").join("broken.db"), b"not a database").unwrap();
        std::fs::write(d.join("add").join("readme.txt"), b"x").unwrap();
        assert_eq!(merge_addons(&d), vec!["몽골MAB2019".to_string()]);
        // 두 번째부터는 아무것도 하지 않는다
        assert!(merge_addons(&d).is_empty());
        let c = Connection::open(d.join("dvarim.db")).unwrap();
        let v: (i64, String, i64) = c.query_row("SELECT vid, name, ord FROM versions WHERE name='몽골MAB2019'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(v, (39, "몽골MAB2019".into(), 600));
        let n: i64 = c.query_row("SELECT count(*) FROM verses WHERE vid=39", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2); // 67권·0절은 빼고
        let t: String = c.query_row("SELECT t FROM verses WHERE vid=39 AND b=1 AND c=1 AND v=1", [], |r| r.get(0)).unwrap();
        assert_eq!(t, "Эхэнд Бурхан / —Гэрэл"); // 글자 그대로
        let n: i64 = c.query_row("SELECT count(*) FROM versions", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 3); // 겹친 이름·빈 파일·망가진 파일은 넣지 않음
        let t: String = c.query_row("SELECT t FROM verses WHERE vid=38", [], |r| r.get(0)).unwrap();
        assert_eq!(t, "Эхэнд");
        drop(c);
        // open_dir도 합친 뒤에 읽기 전용으로 연다
        std::fs::remove_file(d.join("add").join("broken.db")).unwrap();
        let con = open_dir(&d).unwrap();
        let n: i64 = con.query_row("SELECT count(*) FROM verses WHERE vid=39", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
        assert!(con.execute("DELETE FROM verses", []).is_err());
    }
}

/// 손으로 부르는 합치기(시험·에이레 PC 반영용): DVARIM_MERGE_DIR=<data 폴더> cargo test --lib merge_dir_from_env -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn merge_dir_from_env() {
    let d = std::env::var("DVARIM_MERGE_DIR").expect("DVARIM_MERGE_DIR");
    println!("합친 역본: {:?}", merge_addons(Path::new(&d)));
}
