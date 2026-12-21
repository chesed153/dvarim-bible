//! 빠른 말씀 넣기: 드바림이 켜져 있는 동안 어느 프로그램에서든 `창 1:1`을 치고 단축키(처음 값 Ctrl+Enter)를 누르면
//! 그 장절이 `태초에 하나님이 천지를 창조하시니라 (창세기 1:1)`로 바뀐다.
//!
//! 짜임
//! - 장절 읽기(`parse`)와 본문 다듬기(`tidy`)는 운영체제와 상관없는 순수 함수라 따로 시험한다.
//! - Windows 쪽(`win`)은 스레드 둘로 돈다.
//!   1) 훅 스레드: 저수준 키보드 훅(WH_KEYBOARD_LL). 설정에서 고른 단축키(여러 개 가능, 설정 키 quickKeys)만 보고 몇 마이크로초 안에 돌아온다.
//!      장절일 수 없는 상황(마지막 키가 숫자 등이 아님, 콘솔 창, 관리자 권한 창, 드바림 자신)에는 손대지 않고 흘려보낸다.
//!   2) 일꾼 스레드: 숨은 메시지 창 하나를 갖고, 클립보드로 줄 앞 글을 읽고(Shift+Home, Ctrl+C) 장절만 골라 붙여 넣는다.
//!      장절이 아니면 사용자가 누른 단축키를 그대로 다시 보내 준다(우리가 보낸 입력은 dwExtraInfo 표지로 알아보고 훅이 건너뛴다).
//!      붙이기 직전에 골라진 글을 한 번 더 복사해 정말 그 장절인지 확인하고, 다르면 아무것도 바꾸지 않고 삑 소리만 낸다.
//!      입력을 보내기 전마다 맡은 창이 그대로 앞에 있는지, 사용자가 그사이 다른 키를 눌렀는지 보고 그만둔다.
//! - 키 입력을 기록하지 않는다. 훅은 "방금 누른 키가 숫자·이동 키였는가" 한 가지만 기억한다.

use rusqlite::{Connection, OpenFlags, OptionalExtension};

/// 한 번에 넣을 수 있는 절 수의 상한.
pub const MAX_VERSES: usize = 30;

// ---------------------------------------------------------------- 책 이름표

#[derive(Clone, Debug)]
pub struct Book {
    pub b: i64,
    pub name: String,
    pub abbr: String,
    pub en: String,
    pub chapters: i64,
}

// ---------------------------------------------------------------- 장절 읽기

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Part {
    One(i64, i64),
    Span((i64, i64), (i64, i64)),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// 줄 안에서 책 이름이 시작하는 바이트 위치(여기부터 줄 끝까지를 바꾼다)
    pub start: usize,
    pub b: i64,
    pub parts: Vec<Part>,
}

impl Found {
    /// `1:1`, `1:1-3`, `1:1,3`, `1:1-2:3` 꼴의 장절 표시
    pub fn label(&self) -> String {
        let mut s = String::new();
        let mut cur: Option<i64> = None;
        for (i, p) in self.parts.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            let (first, last) = match *p {
                Part::One(c, v) => ((c, v), None),
                Part::Span(a, z) => (a, Some(z)),
            };
            if cur == Some(first.0) {
                s += &first.1.to_string();
            } else {
                s += &format!("{}:{}", first.0, first.1);
            }
            cur = Some(first.0);
            if let Some((c2, v2)) = last {
                if c2 == first.0 {
                    s += &format!("-{}", v2);
                } else {
                    s += &format!("-{}:{}", c2, v2);
                }
                cur = Some(c2);
            }
        }
        s
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphabetic() || ('\u{3131}'..='\u{318E}').contains(&c) || ('\u{AC00}'..='\u{D7A3}').contains(&c)
}

struct P<'a> {
    s: &'a [u8],
    i: usize,
}

impl<'a> P<'a> {
    fn ws(&mut self) {
        while self.i < self.s.len() && (self.s[self.i] == b' ' || self.s[self.i] == b'\t') {
            self.i += 1;
        }
    }
    fn num(&mut self) -> Option<i64> {
        let st = self.i;
        while self.i < self.s.len() && self.s[self.i].is_ascii_digit() && self.i - st < 3 {
            self.i += 1;
        }
        if self.i == st || (self.i < self.s.len() && self.s[self.i].is_ascii_digit()) {
            return None;
        }
        std::str::from_utf8(&self.s[st..self.i]).ok()?.parse().ok()
    }
    /// 다음에 오는 글자가 목록 중 하나면 먹고 true
    fn eat(&mut self, alts: &[&str]) -> bool {
        for a in alts {
            if self.s[self.i..].starts_with(a.as_bytes()) {
                self.i += a.len();
                return true;
            }
        }
        false
    }
    fn end(&self) -> bool {
        self.i == self.s.len()
    }
}

const COLON: &[&str] = &[":", "："];
const DASH: &[&str] = &["-", "~", "–", "—", "−", "～"];
const COMMA: &[&str] = &[",", "，"];

/// 책 이름 다음 부분: ` 1:1`, `1:1-3`, `1:1,3`, `1:1-2:3`, `1장 1절`, `1장 1-3절`, `23편 1절`
fn parse_spec(rest: &str, chapters: i64) -> Option<Vec<Part>> {
    let mut p = P { s: rest.as_bytes(), i: 0 };
    p.ws();
    let c = p.num()?;
    if c < 1 || c > chapters {
        return None;
    }
    p.ws();
    let mut parts = Vec::new();
    if p.eat(COLON) {
        p.ws();
        let mut cur = c;
        loop {
            let v = p.num()?;
            let save = p.i;
            p.ws();
            if p.eat(DASH) {
                p.ws();
                let a = p.num()?;
                let s2 = p.i;
                if p.eat(COLON) {
                    let v2 = p.num()?;
                    if v2 < 1 || a < cur || a > chapters || (a == cur && v2 < v) {
                        return None;
                    }
                    parts.push(Part::Span((cur, v), (a, v2)));
                    cur = a;
                } else {
                    p.i = s2;
                    if a < v {
                        return None;
                    }
                    parts.push(if a == v { Part::One(cur, v) } else { Part::Span((cur, v), (cur, a)) });
                }
            } else {
                p.i = save;
                parts.push(Part::One(cur, v));
            }
            if v < 1 {
                return None;
            }
            let save = p.i;
            p.ws();
            if p.eat(COMMA) {
                p.ws();
                continue;
            }
            p.i = save;
            break;
        }
    } else if p.eat(&["장", "편"]) {
        p.ws();
        loop {
            let v = p.num()?;
            p.ws();
            if p.eat(DASH) {
                p.ws();
                let z = p.num()?;
                if z < v {
                    return None;
                }
                parts.push(if z == v { Part::One(c, v) } else { Part::Span((c, v), (c, z)) });
            } else {
                parts.push(Part::One(c, v));
            }
            if v < 1 {
                return None;
            }
            p.ws();
            if p.eat(COMMA) {
                p.ws();
                continue;
            }
            break;
        }
        p.ws();
        if !p.eat(&["절"]) {
            return None;
        }
    } else {
        return None;
    }
    p.ws();
    if !p.end() {
        return None;
    }
    Some(parts)
}

/// 줄 끝에 있는 장절을 찾는다(끝의 공백은 괜찮다). 책 이름 앞은 줄 처음이거나 글자가 아닌 것이어야 한다.
pub fn find(line: &str, books: &[Book]) -> Option<Found> {
    let body = line.trim_end();
    if body.is_empty() || !body.ends_with(|c: char| c.is_ascii_digit() || c == '절') {
        return None;
    }
    // (이름, 책) 목록: 긴 이름부터
    let mut names: Vec<(&str, &Book, bool)> = Vec::new();
    for bk in books {
        names.push((bk.name.as_str(), bk, false));
        if !bk.abbr.is_empty() {
            names.push((bk.abbr.as_str(), bk, false));
        }
        if !bk.en.is_empty() {
            names.push((bk.en.as_str(), bk, true));
        }
        if bk.en == "Psalms" {
            names.push(("Psalm", bk, true));
        }
    }
    names.sort_by_key(|n| std::cmp::Reverse(n.0.len()));
    // 장절은 길어야 수십 글자라 줄 끝 가까이에서만 찾는다
    let mut prev: Option<char> = None;
    for (i, ch) in body.char_indices() {
        let ok_before = match prev {
            None => true,
            Some(pc) => !is_word_char(pc),
        };
        prev = Some(ch);
        if !ok_before || body.len() - i > 80 {
            continue;
        }
        let tail = &body[i..];
        for (name, bk, en) in &names {
            let hit = if *en {
                tail.len() >= name.len()
                    && tail.is_char_boundary(name.len())
                    && tail[..name.len()].eq_ignore_ascii_case(name)
                    && !(name.starts_with(|c: char| c.is_ascii_digit()) && prev_is_digit(body, i))
            } else {
                tail.starts_with(name)
            };
            if !hit {
                continue;
            }
            if let Some(parts) = parse_spec(&tail[name.len()..], bk.chapters) {
                return Some(Found { start: i, b: bk.b, parts });
            }
        }
    }
    None
}

fn prev_is_digit(s: &str, i: usize) -> bool {
    s[..i].chars().next_back().map_or(false, |c| c.is_ascii_digit())
}

// ---------------------------------------------------------------- 본문 다듬기

/// 화면의 tidy()처럼 꺾쇠 표시와 제어 문자를 걷어 내고 빈칸을 하나로 줄인다.
/// 붙여 넣기용이라 ` / ①…` 꼴의 각주와 ①② 같은 각주 표시도 뺀다.
pub fn tidy(t: &str) -> String {
    let mut t = t.trim_end().to_string();
    if t.ends_with('>') && t[..t.len() - 1].ends_with(char::is_whitespace) {
        t.pop();
    }
    let mut out = String::with_capacity(t.len());
    let mut rest = t.as_str();
    while let Some(lt) = rest.find('<') {
        out += &rest[..lt];
        let after = &rest[lt + 1..];
        match after.find(|c: char| c == '>' || c == '<') {
            Some(gt) if after.as_bytes()[gt] == b'>' => {
                let inner = &after[..gt];
                let name: String = inner.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphabetic() || *c == '-').collect();
                let tagish = inner == "/" || inner.starts_with(|c: char| c.is_ascii_alphabetic() || c == '/' || c == '%');
                if tagish {
                    if matches!(name.as_str(), "pb" | "br" | "CM" | "div" | "end-paragraph" | "t" | "p") {
                        out.push(' ');
                    }
                } else {
                    out.push('<');
                    out += inner;
                    out.push('>');
                }
                rest = &after[gt + 1..];
            }
            _ => {
                out.push('<');
                rest = after;
            }
        }
    }
    out += rest;
    let out = out.replace(">From", "From");
    // 각주 떼기: "본문 / ①각주". 몽골어 2019(MAB2019)는 " / "를 줄 나눔 표시로 쓰고 뒤에 키릴 글자나 —가 온다. 그때는 떼지 않는다.
    let out = match out.find(" / ") {
        Some(k) if !out[..k].trim().is_empty() && !out[k + 3..].starts_with(|c: char| ('\u{400}'..='\u{4FF}').contains(&c) || c == '—') => {
            out[..k].to_string()
        }
        _ => out,
    };
    let mut s = String::with_capacity(out.len());
    for c in out.chars() {
        match c {
            '\u{AD}' => {}
            '\t' | '\n' | '\r' => s.push(' '),
            '\u{85}' => s.push('…'),
            '\u{91}' => s.push('‘'),
            '\u{92}' => s.push('’'),
            '\u{93}' => s.push('“'),
            '\u{94}' => s.push('”'),
            '\u{96}' => s.push('–'),
            '\u{97}' => s.push('—'),
            '\u{2460}'..='\u{2473}' => {}
            c if c.is_control() => {}
            c => s.push(c),
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 시편 1절 앞의 `[다윗의 시]` 같은 표제는 인용에 넣지 않는다
pub fn strip_heading(t: &str) -> &str {
    if let Some(r) = t.strip_prefix('[') {
        if let Some(k) = r.find(']') {
            let rest = r[k + 1..].trim_start();
            if k < 120 && !rest.is_empty() {
                return rest;
            }
        }
    }
    t
}

// ---------------------------------------------------------------- 넣을 글의 꼴
//
// 베들레헴 [환경설정]의 '성경절 찾기'(장절 괄호·절 괄호·본문 괄호, 출력 형식, 장절을 앞에, 판명 추가)를 본보기로 한다.
// 설정 키 quickFmt(JSON). 처음 값은 1.2.0과 같은 `본문 (창세기 1:1)`. app.js의 fmtCompose와 같은 규칙을 지킨다.

/// 고를 수 있는 괄호(빈 글은 괄호 없음)
pub const BRACKETS: [&str; 8] = ["", "()", "[]", "{}", "<>", "『』", "「」", "“”"];

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Fmt {
    /// 책 이름: "full" 창세기, "abbr" 창
    pub name: String,
    /// 장절을 본문 앞에
    pub before: bool,
    /// 장절 괄호
    pub ref_br: String,
    /// 여러 절일 때: "none" 번호 없이 이어서, "inline" 번호 넣어 이어서, "lines" 번호 넣어 절마다 줄 바꿈, "each" 절마다 장절 붙여 줄 바꿈
    pub vnum: String,
    /// 절 번호 괄호
    pub v_br: String,
    /// 본문 괄호
    pub body_br: String,
    /// 역본 이름 붙이기
    pub ver: bool,
    /// 책 이름 언어: "ver" 역본 언어대로(몽골어 역본은 몽골어 이름), "ko" 언제나 한국어
    pub book_lang: String,
}

impl Default for Fmt {
    fn default() -> Self {
        Fmt { name: "full".into(), before: false, ref_br: "()".into(), vnum: "none".into(), v_br: String::new(), body_br: String::new(), ver: false, book_lang: "ver".into() }
    }
}

impl Fmt {
    /// u.settings의 quickFmt 값 → 꼴. 없거나 모르는 값은 처음 값으로.
    pub fn from_setting(v: Option<&str>) -> Fmt {
        let mut f: Fmt = v.and_then(|v| serde_json::from_str(v).ok()).unwrap_or_default();
        let d = Fmt::default();
        if f.name != "abbr" {
            f.name = d.name;
        }
        if f.book_lang != "ko" {
            f.book_lang = d.book_lang;
        }
        if !matches!(f.vnum.as_str(), "none" | "inline" | "lines" | "each") {
            f.vnum = d.vnum;
        }
        if !BRACKETS.contains(&f.ref_br.as_str()) {
            f.ref_br = d.ref_br;
        }
        for b in [&mut f.v_br, &mut f.body_br] {
            if !BRACKETS.contains(&b.as_str()) {
                *b = String::new();
            }
        }
        f
    }
}

fn wrap(s: &str, br: &str) -> String {
    let mut it = br.chars();
    match (it.next(), it.next()) {
        (Some(a), Some(z)) => format!("{a}{s}{z}"),
        _ => s.to_string(),
    }
}

/// 넣을 글을 짠다. verses: (장, 절, 본문). book: 고른 꼴의 책 이름, label: `1:1-3` 꼴, ver: 역본 이름.
pub fn compose(f: &Fmt, book: &str, label: &str, ver: &str, verses: &[(i64, i64, String)]) -> String {
    let refs = |label: &str| {
        let mut r = format!("{book} {label}");
        if f.ver && !ver.is_empty() {
            r = format!("{r}, {ver}");
        }
        wrap(&r, &f.ref_br)
    };
    let join = |body: &str, r: &str, sep: &str| if f.before { format!("{r}{sep}{body}") } else { format!("{body}{sep}{r}") };
    let c0 = verses.first().map_or(0, |x| x.0);
    let num = |c: i64, v: i64| wrap(&if c == c0 { v.to_string() } else { format!("{c}:{v}") }, &f.v_br);
    let many = verses.len() > 1;
    match f.vnum.as_str() {
        "each" if many => verses
            .iter()
            .map(|(c, v, t)| join(&wrap(t, &f.body_br), &refs(&format!("{c}:{v}")), " "))
            .collect::<Vec<_>>()
            .join("\n"),
        "lines" if many => {
            let body = verses.iter().map(|(c, v, t)| format!("{} {t}", num(*c, *v))).collect::<Vec<_>>().join("\n");
            join(&wrap(&body, &f.body_br), &refs(label), "\n")
        }
        "inline" if many => {
            let body = verses.iter().map(|(c, v, t)| format!("{} {t}", num(*c, *v))).collect::<Vec<_>>().join(" ");
            join(&wrap(&body, &f.body_br), &refs(label), " ")
        }
        _ => {
            let body = verses.iter().map(|x| x.2.as_str()).collect::<Vec<_>>().join(" ");
            join(&wrap(&body, &f.body_br), &refs(label), " ")
        }
    }
}

// ---------------------------------------------------------------- 다른 언어 책 이름

/// 화면(app.js)과 같은 파일: 책번호·언어·이름·약어(탭). 약어가 비면 긴 이름을 쓴다.
const BOOKNAMES: &str = include_str!("../../ui/booknames.tsv");

/// (언어, 책번호) → (이름, 약어)
pub fn booknames(lang: &str, b: i64) -> Option<(&'static str, &'static str)> {
    BOOKNAMES.lines().filter(|l| !l.starts_with('#')).find_map(|l| {
        let mut it = l.split('\t');
        let (bb, ll, name) = (it.next()?.trim().parse::<i64>().ok()?, it.next()?.trim(), it.next()?.trim());
        (bb == b && ll == lang && !name.is_empty()).then(|| (name, it.next().unwrap_or("").trim()))
    })
}

/// 역본의 언어(책 이름용). app.js의 bnLang과 같게: 몽골어 역본 mn, 영어 역본 en, 나머지 ko
pub fn book_lang(ver_name: &str, ver_lang: &str) -> &'static str {
    if ver_name.starts_with("몽골") {
        "mn"
    } else if ver_lang == "en" {
        "en"
    } else {
        "ko"
    }
}

/// 장절 표시에 쓸 책 이름. 그 언어 이름이 없으면 한국어.
pub fn book_label(book: &Book, lang: &str, abbr: bool) -> String {
    if lang == "en" && !book.en.is_empty() {
        return book.en.clone(); // 영어 약어는 자료에 없어 긴 이름
    }
    if lang != "ko" {
        if let Some((n, a)) = booknames(lang, book.b) {
            return if abbr && !a.is_empty() { a.into() } else { n.into() };
        }
    }
    if abbr && !book.abbr.is_empty() { book.abbr.clone() } else { book.name.clone() }
}

// ---------------------------------------------------------------- 성경 자료

pub struct Data {
    con: Connection,
    pub books: Vec<Book>,
}

pub fn data_dir() -> Option<std::path::PathBuf> {
    #[cfg(test)]
    if let Some(d) = std::env::var_os("DVARIM_DATA") {
        return Some(d.into());
    }
    Some(std::env::current_exe().ok()?.parent()?.join("data"))
}

impl Data {
    pub fn open() -> Result<Data, String> {
        let dir = data_dir().ok_or("실행 폴더를 찾지 못했습니다")?;
        let con = Connection::open_with_flags(dir.join("dvarim.db"), OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
            .map_err(|e| e.to_string())?;
        let _ = con.busy_timeout(std::time::Duration::from_millis(500));
        let user = dir.join("user.db");
        if user.exists() {
            // 읽기 전용 연결이라 붙인 user.db도 읽기 전용으로 열린다
            let _ = con.execute("ATTACH DATABASE ?1 AS u", [user.to_string_lossy().to_string()]);
        }
        let books = {
            let mut st = con
                .prepare("SELECT b, name, ifnull(abbr,''), ifnull(en,''), ifnull(chapters,999) FROM books ORDER BY b")
                .map_err(|e| e.to_string())?;
            let rows = st
                .query_map([], |r| Ok(Book { b: r.get(0)?, name: r.get(1)?, abbr: r.get(2)?, en: r.get(3)?, chapters: r.get(4)? }))
                .map_err(|e| e.to_string())?;
            rows.filter_map(Result::ok).collect::<Vec<_>>()
        };
        if books.is_empty() {
            return Err("책 목록이 비었습니다".into());
        }
        Ok(Data { con, books })
    }

    /// u.settings의 값(JSON 글)을 읽는다
    pub fn setting(&self, k: &str) -> Option<String> {
        self.con
            .query_row("SELECT v FROM u.settings WHERE k=?1", [k], |r| r.get::<_, Option<String>>(0))
            .optional()
            .ok()
            .flatten()
            .flatten()
    }

    fn default_vid(&self) -> Option<i64> {
        self.con.query_row("SELECT vid FROM versions WHERE name='개역한글'", [], |r| r.get(0)).optional().ok().flatten()
    }

    fn base_vid(&self) -> Option<i64> {
        let v = self.setting("base")?;
        let n: i64 = v.trim().trim_matches('"').parse().ok()?;
        let ok: Option<i64> = self.con.query_row("SELECT vid FROM versions WHERE vid=?1", [n], |r| r.get(0)).optional().ok().flatten();
        ok
    }

    fn texts(&self, vid: i64, f: &Found) -> Result<Vec<(i64, i64, String)>, String> {
        let mut out = Vec::new();
        for p in &f.parts {
            let ((c1, v1), (c2, v2)) = match *p {
                Part::One(c, v) => ((c, v), (c, v)),
                Part::Span(a, z) => (a, z),
            };
            if c1 == c2 && (v2 - v1) as usize >= MAX_VERSES {
                return Err("절이 너무 많습니다".into());
            }
            let mut st = self
                .con
                .prepare_cached(
                    "SELECT c, v, t FROM verses WHERE vid=?1 AND b=?2 AND (c>?3 OR (c=?3 AND v>=?4)) AND (c<?5 OR (c=?5 AND v<=?6)) ORDER BY c, v LIMIT ?7",
                )
                .map_err(|e| e.to_string())?;
            let rows = st
                .query_map(rusqlite::params![vid, f.b, c1, v1, c2, v2, (MAX_VERSES + 1) as i64], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?))
                })
                .map_err(|e| e.to_string())?;
            let mut n = 0;
            for r in rows {
                n += 1;
                let (c, v, t) = r.map_err(|e| e.to_string())?;
                out.push((c, v, tidy(&t.unwrap_or_default())));
            }
            if n == 0 {
                return Err("그런 절이 없습니다".into());
            }
            if out.len() > MAX_VERSES {
                return Err("절이 너무 많습니다".into());
            }
        }
        Ok(out)
    }

    /// 찾은 장절을 붙여 넣을 글로 만든다. 꼴은 설정(quickFmt)대로, 처음 값은 `{본문} ({책 이름} {장}:{절})`
    pub fn render(&self, f: &Found) -> Result<String, String> {
        let fmt = Fmt::from_setting(self.setting("quickFmt").as_deref());
        let book = self.books.iter().find(|b| b.b == f.b).ok_or("책을 찾지 못했습니다")?;
        let base = self.base_vid().or_else(|| self.default_vid()).ok_or("역본을 찾지 못했습니다")?;
        let (vid, texts) = match self.texts(base, f) {
            Ok(t) => (base, t),
            Err(e) => match self.default_vid() {
                // 고른 역본에 그 책이 없으면(신약만 있는 역본 등) 개역한글로
                Some(d) if d != base => (d, self.texts(d, f).map_err(|_| e)?),
                _ => return Err(e),
            },
        };
        let verses: Vec<(i64, i64, String)> =
            texts.iter().map(|(c, v, t)| (*c, *v, strip_heading(t).to_string())).filter(|x| !x.2.is_empty()).collect();
        if verses.is_empty() {
            return Err("본문이 비었습니다".into());
        }
        let (vname, vlang): (String, String) =
            self.con.query_row("SELECT name, ifnull(lang,'') FROM versions WHERE vid=?1", [vid], |r| Ok((r.get(0)?, r.get(1)?))).unwrap_or_default();
        let lang = if fmt.book_lang == "ko" { "ko" } else { book_lang(&vname, &vlang) };
        let name = book_label(book, lang, fmt.name == "abbr");
        let ver = if fmt.ver { vname } else { String::new() };
        Ok(compose(&fmt, &name, &f.label(), &ver, &verses))
    }
}

/// 시작할 때 켤지: u.settings의 quick 값이 false면 끈다
fn initially_on() -> bool {
    match Data::open() {
        Ok(d) => !matches!(d.setting("quick").as_deref().map(|s| s.trim().trim_matches('"').to_ascii_lowercase()), Some(ref s) if s == "false" || s == "0"),
        Err(_) => true,
    }
}

// ---------------------------------------------------------------- 단축키
//
// 단축키 하나는 u32 하나: (수식키 묶음 << 16) | 가상 키 번호. 설정에는 "ctrl+shift+13"처럼 적는다.
// 수식키는 정확히 일치해야 한다(Ctrl+Enter만 켰을 때 Ctrl+Shift+Enter는 건드리지 않는다).

pub const M_CTRL: u32 = 1;
pub const M_SHIFT: u32 = 2;
pub const M_ALT: u32 = 4;
pub const M_WIN: u32 = 8;
/// 한꺼번에 켤 수 있는 단축키 수
pub const MAX_KEYS: usize = 8;
/// 처음 값: Ctrl+Enter
pub const DEFAULT_KEY: u32 = (M_CTRL << 16) | 0x0D;

pub fn combo(mods: u32, vk: u32) -> u32 {
    ((mods & 0xF) << 16) | (vk & 0xFF)
}

pub fn combo_mods(c: u32) -> u32 {
    (c >> 16) & 0xF
}

pub fn combo_vk(c: u32) -> u32 {
    c & 0xFF
}

/// 수식키이거나 단축키 몸통으로 쓸 수 없는 키(Caps Lock, 한/영, 한자, Num Lock 등)
fn bad_main(vk: u32) -> bool {
    matches!(vk, 0 | 0x10..=0x12 | 0x14 | 0x15 | 0x19 | 0x1B | 0x5B..=0x5D | 0x90 | 0x91 | 0xA0..=0xA5 | 0xE5 | 0xE7 | 0xE8)
        || vk > 0xFE
}

/// 쓸 수 있는 단축키인가: 수식키 하나 이상 + 일반 키 하나. 글자 입력이나 흔한 단축키를 가로채는 조합은 막는다.
pub fn combo_ok(c: u32) -> bool {
    let (m, vk) = (combo_mods(c), combo_vk(c));
    if m == 0 || c >> 20 != 0 || bad_main(vk) {
        return false;
    }
    // Shift만: 대문자·기호 입력을 막지 않게 Enter, Insert, F1~F24만
    if m == M_SHIFT && !matches!(vk, 0x0D | 0x2D | 0x70..=0x87) {
        return false;
    }
    // 복사·붙여넣기·모두 고르기·되돌리기·잘라내기·다시 하기(이 기능 자신도 Ctrl+C, Ctrl+V를 쓴다)
    if m == M_CTRL && matches!(vk, 0x41 | 0x43 | 0x56 | 0x58 | 0x59 | 0x5A) {
        return false;
    }
    // 창 바꾸기·닫기 등 윈도우가 쓰는 조합
    if m & M_ALT != 0 && matches!(vk, 0x09 | 0x73 | 0x20) {
        return false;
    }
    if m & M_WIN != 0 && matches!(vk, 0x4C) {
        return false;
    }
    if m == M_CTRL | M_ALT && vk == 0x2E {
        return false;
    }
    true
}

/// "ctrl+shift+13" → 단축키. 몸통은 가상 키 번호(10진) 또는 enter. 잘못되었으면 None.
pub fn parse_combo(s: &str) -> Option<u32> {
    let mut m = 0u32;
    let mut vk = None;
    let parts: Vec<&str> = s.split('+').map(|p| p.trim()).collect();
    for (i, p) in parts.iter().enumerate() {
        let p = p.to_ascii_lowercase();
        let last = i + 1 == parts.len();
        match p.as_str() {
            "ctrl" | "control" if !last => m |= M_CTRL,
            "shift" if !last => m |= M_SHIFT,
            "alt" if !last => m |= M_ALT,
            "win" if !last => m |= M_WIN,
            "enter" if last => vk = Some(0x0D),
            _ if last => vk = p.parse::<u32>().ok().filter(|&v| v <= 0xFF),
            _ => return None,
        }
    }
    let c = combo(m, vk?);
    combo_ok(c).then_some(c)
}

/// 단축키 → 설정에 적는 글 "ctrl+shift+13"
pub fn combo_str(c: u32) -> String {
    let m = combo_mods(c);
    let mut s = String::new();
    for (bit, name) in [(M_CTRL, "ctrl"), (M_SHIFT, "shift"), (M_ALT, "alt"), (M_WIN, "win")] {
        if m & bit != 0 {
            s.push_str(name);
            s.push('+');
        }
    }
    s.push_str(&combo_vk(c).to_string());
    s
}

/// 글 목록 → 단축키 목록(쓸 수 없는 것은 버리고, 겹친 것은 하나로). 하나도 남지 않으면 처음 값(Ctrl+Enter).
pub fn keys_from<S: AsRef<str>>(list: &[S]) -> Vec<u32> {
    let mut out = Vec::new();
    for s in list {
        if let Some(c) = parse_combo(s.as_ref()) {
            if !out.contains(&c) && out.len() < MAX_KEYS {
                out.push(c);
            }
        }
    }
    if out.is_empty() {
        out.push(DEFAULT_KEY);
    }
    out
}

/// u.settings의 quickKeys 값(JSON 배열 글) → 단축키 목록. 없거나 망가졌으면 처음 값.
pub fn keys_from_setting(v: Option<&str>) -> Vec<u32> {
    let list: Vec<String> = v.and_then(|v| serde_json::from_str(v).ok()).unwrap_or_default();
    keys_from(&list)
}

/// 시작할 때 켤 단축키
fn initial_keys() -> Vec<u32> {
    match Data::open() {
        Ok(d) => keys_from_setting(d.setting("quickKeys").as_deref()),
        Err(_) => vec![DEFAULT_KEY],
    }
}

// ---------------------------------------------------------------- 화면에 내어 주는 명령

#[tauri::command]
pub fn quick_get() -> bool {
    #[cfg(windows)]
    {
        win::is_on()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
pub fn quick_set(on: bool) -> bool {
    #[cfg(windows)]
    {
        win::set_on(on)
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        false
    }
}

/// 지금 켜 둔 단축키들("ctrl+13" 꼴)
#[tauri::command]
pub fn quick_keys_get() -> Vec<String> {
    #[cfg(windows)]
    {
        win::keys().into_iter().map(combo_str).collect()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// 단축키를 바꾼다(곧바로 훅에 반영). 실제로 받아들인 목록을 돌려준다.
#[tauri::command]
pub fn quick_keys_set(keys: Vec<String>) -> Vec<String> {
    let ks = keys_from(&keys);
    #[cfg(windows)]
    win::set_keys(&ks);
    ks.into_iter().map(combo_str).collect()
}

/// 앱 시작 때 한 번 부른다
pub fn start() {
    let on = initially_on();
    let keys = initial_keys();
    #[cfg(windows)]
    win::start(on, &keys);
    #[cfg(not(windows))]
    let _ = (on, keys);
}

// ---------------------------------------------------------------- Windows

#[cfg(windows)]
mod win {
    use super::{combo, combo_mods, combo_vk, find, Data, MAX_KEYS, M_ALT, M_CTRL, M_SHIFT, M_WIN};
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, Ordering::SeqCst};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{CloseHandle, GlobalFree, HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Security::GetTokenInformation;
    use windows_sys::Win32::Security::{GetSidSubAuthority, GetSidSubAuthorityCount};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber,
        OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Diagnostics::Debug::MessageBeep;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, KEYBDINPUT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClassNameW, GetForegroundWindow, GetMessageW,
        GetWindowThreadProcessId, MsgWaitForMultipleObjects, PeekMessageW, PostMessageW, PostThreadMessageW, RegisterClassW,
        KillTimer, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, HHOOK, HWND_MESSAGE, KBDLLHOOKSTRUCT, MSG, WNDCLASSW,
    };

    // ---- 상수(필요한 것만 직접 적는다)
    const MAGIC: usize = 0x4456_5251; // 우리가 보낸 입력의 표지 'DVRQ'
    const WH_KEYBOARD_LL: i32 = 13;
    const LLKHF_UP: u32 = 0x80;
    const WM_APP: u32 = 0x8000;
    const WM_JOB: u32 = WM_APP + 1;
    const WM_HOOK_ON: u32 = WM_APP + 2;
    const WM_HOOK_OFF: u32 = WM_APP + 3;
    const WM_RENDERFORMAT: u32 = 0x0305;
    const WM_RENDERALLFORMATS: u32 = 0x0306;
    const WM_DESTROYCLIPBOARD: u32 = 0x0307;
    const WM_TIMER: u32 = 0x0113;
    const TIMER_RESTORE: usize = 1;
    /// 붙여 넣은 뒤 원래 클립보드를 돌려놓기까지 기다리는 시간.
    /// 상대 프로그램이 Ctrl+V를 늦게 처리해도 우리 글을 읽어 가도록 넉넉히 둔다.
    const RESTORE_MS: u32 = 1200;
    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const QS_ALLINPUT: u32 = 0x04FF;
    const PM_REMOVE: u32 = 0x0001;
    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_EXTENDEDKEY: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 2;
    const MB_ICONWARNING: u32 = 0x30;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_INTEGRITY_LEVEL: i32 = 25;

    const VK_RETURN: u16 = 0x0D;
    const VK_SHIFT: u16 = 0x10;
    const VK_CONTROL: u16 = 0x11;
    const VK_MENU: u16 = 0x12;
    const VK_HOME: u16 = 0x24;
    const VK_LEFT: u16 = 0x25;
    const VK_RIGHT: u16 = 0x27;
    const VK_LWIN: u16 = 0x5B;
    const VK_RWIN: u16 = 0x5C;
    const VK_LSHIFT: u16 = 0xA0;
    const VK_RSHIFT: u16 = 0xA1;
    const VK_LCONTROL: u16 = 0xA2;
    const VK_RCONTROL: u16 = 0xA3;
    const VK_LMENU: u16 = 0xA4;
    const VK_RMENU: u16 = 0xA5;
    /// 아무 뜻 없는 키. Alt·Win을 누른 채 단축키를 삼켰을 때 보내서, Alt를 뗄 때 메뉴가, Win을 뗄 때 시작 메뉴가 열리지 않게 한다.
    const VK_MASK: u16 = 0xE8;
    const VK_C: u16 = 0x43;
    const VK_F: u16 = 0x46;
    const VK_V: u16 = 0x56;

    // ---- 스레드 사이에 나누는 상태
    static ENABLED: AtomicBool = AtomicBool::new(true);
    static BUSY: AtomicBool = AtomicBool::new(false);
    static INTERRUPTED: AtomicBool = AtomicBool::new(false);
    /// 삼킨 단축키의 몸통 키: 그 키를 뗄 때도 삼킨다(0이면 없음)
    static EAT_UP: AtomicU32 = AtomicU32::new(0);
    /// 손으로 누르고 있는 수식키(M_CTRL 등의 묶음). 우리가 보낸 입력은 셈하지 않는다.
    static MODS_PHYS: AtomicU32 = AtomicU32::new(0);
    /// 켜 둔 단축키들(0은 빈 칸). 훅이 잠그지 않고 읽는다.
    static KEYS: [AtomicU32; MAX_KEYS] = [const { AtomicU32::new(0) }; MAX_KEYS];
    /// 마지막으로 누른 (수식키 아닌) 키가 장절 끝일 수 있는 키였는가. 글자 자체는 기억하지 않는다.
    static LAST_OK: AtomicBool = AtomicBool::new(true);
    static HOOK_TID: AtomicU32 = AtomicU32::new(0);
    static WORKER: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
    static HOOK: AtomicPtr<c_void> = AtomicPtr::new(null_mut());
    static OWN_IL: AtomicU32 = AtomicU32::new(0);

    pub fn is_on() -> bool {
        ENABLED.load(SeqCst)
    }

    pub fn set_on(on: bool) -> bool {
        ENABLED.store(on, SeqCst);
        let tid = HOOK_TID.load(SeqCst);
        if tid != 0 {
            unsafe { PostThreadMessageW(tid, if on { WM_HOOK_ON } else { WM_HOOK_OFF }, 0, 0) };
        }
        on
    }

    pub fn keys() -> Vec<u32> {
        KEYS.iter().map(|k| k.load(SeqCst)).filter(|&k| k != 0).collect()
    }

    pub fn set_keys(list: &[u32]) {
        for (i, k) in KEYS.iter().enumerate() {
            k.store(list.get(i).copied().unwrap_or(0), SeqCst);
        }
    }

    pub fn start(on: bool, keys: &[u32]) {
        set_keys(keys);
        ENABLED.store(on, SeqCst);
        let _ = std::thread::Builder::new().name("quick-worker".into()).spawn(worker_main);
        let _ = std::thread::Builder::new().name("quick-hook".into()).spawn(hook_main);
    }

    // ================================================================ 훅 스레드

    fn hook_main() {
        unsafe {
            let mut msg: MSG = std::mem::zeroed();
            // 메시지 큐를 먼저 만들어 둔다(PostThreadMessage가 실패하지 않게)
            PeekMessageW(&mut msg, null_mut(), 0, 0, 0);
            HOOK_TID.store(GetCurrentThreadId(), SeqCst);
            if ENABLED.load(SeqCst) {
                install();
            }
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                match msg.message {
                    WM_HOOK_ON => {
                        if ENABLED.load(SeqCst) {
                            install()
                        }
                    }
                    WM_HOOK_OFF => uninstall(),
                    _ => {
                        DispatchMessageW(&msg);
                    }
                }
            }
            uninstall();
        }
    }

    unsafe fn install() {
        if HOOK.load(SeqCst).is_null() {
            let h = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), GetModuleHandleW(null()), 0);
            HOOK.store(h, SeqCst);
        }
    }

    unsafe fn uninstall() {
        let h = HOOK.swap(null_mut(), SeqCst);
        if !h.is_null() {
            UnhookWindowsHookEx(h as HHOOK);
        }
    }

    fn down(vk: u16) -> bool {
        unsafe { GetAsyncKeyState(vk as i32) < 0 }
    }

    /// 장절 끝에 올 수 있는 키: 숫자, 숫자판, '절'의 ㄹ(F), 이동 키, Ctrl+V(붙여 넣은 뒤)
    fn plausible_last(vk: u16) -> bool {
        matches!(vk, 0x30..=0x39 | 0x60..=0x69 | VK_F | 0x21..=0x28) || (vk == VK_V && down(VK_CONTROL))
    }

    fn is_modifier(vk: u16) -> bool {
        matches!(vk, VK_SHIFT | VK_CONTROL | VK_MENU | VK_LWIN | VK_RWIN | 0xA0..=0xA5 | 0x14 | 0x15 | 0x19 | 0x90 | 0x91)
    }

    /// 수식키면 그 표지(M_CTRL 등)
    fn mod_bit(vk: u16) -> u32 {
        match vk {
            VK_CONTROL | VK_LCONTROL | VK_RCONTROL => M_CTRL,
            VK_SHIFT | VK_LSHIFT | VK_RSHIFT => M_SHIFT,
            VK_MENU | VK_LMENU | VK_RMENU => M_ALT,
            VK_LWIN | VK_RWIN => M_WIN,
            _ => 0,
        }
    }

    /// 지금 눌려 있는 수식키 묶음
    fn mods_now() -> u32 {
        let mut m = 0;
        if down(VK_CONTROL) {
            m |= M_CTRL;
        }
        if down(VK_SHIFT) {
            m |= M_SHIFT;
        }
        if down(VK_MENU) {
            m |= M_ALT;
        }
        if down(VK_LWIN) || down(VK_RWIN) {
            m |= M_WIN;
        }
        m
    }

    unsafe extern "system" fn hook_proc(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        if code == 0 && lp != 0 {
            let k = &*(lp as *const KBDLLHOOKSTRUCT);
            if k.dwExtraInfo != MAGIC {
                let up = k.flags & LLKHF_UP != 0;
                let vk = k.vkCode as u16;
                let bit = mod_bit(vk);
                if bit != 0 {
                    if up {
                        MODS_PHYS.fetch_and(!bit, SeqCst);
                    } else {
                        MODS_PHYS.fetch_or(bit, SeqCst);
                    }
                } else if up {
                    if EAT_UP.load(SeqCst) == vk as u32 && vk != 0 {
                        EAT_UP.store(0, SeqCst);
                        return 1;
                    }
                } else if wants(vk) {
                    EAT_UP.store(vk as u32, SeqCst);
                    return 1;
                } else if !is_modifier(vk) {
                    LAST_OK.store(vk != VK_RETURN && plausible_last(vk), SeqCst);
                    // 일하는 도중 사용자가 다른 키를 누르면 그 일은 그만둔다(입력이 뒤섞이지 않게)
                    if BUSY.load(SeqCst) {
                        INTERRUPTED.store(true, SeqCst);
                    }
                }
            }
        }
        CallNextHookEx(null_mut(), code, wp, lp)
    }

    /// 키가 눌렸을 때: 켜 둔 단축키이고 우리가 맡을 상황이면 일꾼에게 넘기고 true(삼킨다).
    /// 아니면 false: 키는 원래대로 프로그램에 간다.
    unsafe fn wants(vk: u16) -> bool {
        if !ENABLED.load(SeqCst) {
            return false;
        }
        let mods = mods_now();
        let c = combo(mods, vk as u32);
        if mods == 0 || !KEYS.iter().any(|k| k.load(SeqCst) == c) {
            return false;
        }
        if BUSY.load(SeqCst) {
            return true; // 일하는 중에 또 누른 단축키(키 반복 포함)는 삼킨다
        }
        if !LAST_OK.load(SeqCst) {
            return false;
        }
        let fg = GetForegroundWindow();
        let worker = WORKER.load(SeqCst);
        if fg.is_null() || worker.is_null() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, &mut pid);
        if pid == 0 || pid == GetCurrentProcessId() || skip_class(fg) || !can_drive(pid) {
            return false;
        }
        BUSY.store(true, SeqCst);
        INTERRUPTED.store(false, SeqCst);
        MODS_PHYS.fetch_or(mods, SeqCst);
        if mods & (M_ALT | M_WIN) != 0 {
            send(&[(VK_MASK, false), (VK_MASK, true)]);
        }
        if PostMessageW(worker as HWND, WM_JOB, fg as usize, c as LPARAM) == 0 {
            BUSY.store(false, SeqCst);
            return false;
        }
        true
    }

    /// 콘솔 창에서는 Ctrl+C가 프로그램을 멈추므로 손대지 않는다
    unsafe fn skip_class(h: HWND) -> bool {
        let mut buf = [0u16; 64];
        let n = GetClassNameW(h, buf.as_mut_ptr(), buf.len() as i32);
        let name = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        matches!(
            name.as_str(),
            "ConsoleWindowClass" | "CASCADIA_HOSTING_WINDOW_CLASS" | "mintty" | "VirtualConsoleClass" | "PuTTY" | "KiTTY"
        )
    }

    unsafe fn integrity(process: HANDLE) -> Option<u32> {
        let mut tok: HANDLE = null_mut();
        if OpenProcessToken(process, TOKEN_QUERY, &mut tok) == 0 {
            return None;
        }
        let mut buf = [0u8; 128];
        let mut len = 0u32;
        let ok = GetTokenInformation(tok, TOKEN_INTEGRITY_LEVEL, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut len);
        CloseHandle(tok);
        if ok == 0 {
            return None;
        }
        // TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid, Attributes } }
        let sid = *(buf.as_ptr() as *const *mut c_void);
        if sid.is_null() {
            return None;
        }
        let n = *GetSidSubAuthorityCount(sid);
        if n == 0 {
            return None;
        }
        Some(*GetSidSubAuthority(sid, (n - 1) as u32))
    }

    /// 상대 창이 우리보다 높은 권한(관리자)이면 입력을 보낼 수 없으니 맡지 않는다
    unsafe fn can_drive(pid: u32) -> bool {
        let mut own = OWN_IL.load(SeqCst);
        if own == 0 {
            own = integrity(GetCurrentProcess()).unwrap_or(0x2000);
            OWN_IL.store(own, SeqCst);
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let il = integrity(h);
        CloseHandle(h);
        matches!(il, Some(x) if x <= own)
    }

    // ================================================================ 일꾼 스레드

    thread_local! {
        static PENDING: RefCell<Option<Vec<u16>>> = const { RefCell::new(None) };
        static DATA: RefCell<Option<Data>> = const { RefCell::new(None) };
        /// 붙여 넣은 뒤 아직 돌려놓지 않은, 사용자의 원래 클립보드
        static HELD: RefCell<Option<Saved>> = const { RefCell::new(None) };
    }
    static RENDERED: AtomicBool = AtomicBool::new(false);

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn worker_main() {
        unsafe {
            let hinst = GetModuleHandleW(null());
            let class = wide("DvarimQuickClip");
            let wc = WNDCLASSW { lpfnWndProc: Some(wnd_proc), hInstance: hinst, lpszClassName: class.as_ptr(), ..std::mem::zeroed() };
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(0, class.as_ptr(), null(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), hinst, null());
            if hwnd.is_null() {
                return;
            }
            WORKER.store(hwnd, SeqCst);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }
        }
    }

    unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_JOB => {
                let c = lp as u32;
                let r = std::panic::catch_unwind(|| job(hwnd, wp as HWND, c));
                if r.is_err() {
                    restore_mods();
                }
                BUSY.store(false, SeqCst);
                0
            }
            WM_RENDERFORMAT => {
                if wp as u32 == CF_UNICODETEXT {
                    if let Some(data) = PENDING.with(|p| p.borrow_mut().take()) {
                        let h = global_from(bytes_of(&data));
                        if !h.is_null() && SetClipboardData(CF_UNICODETEXT, h).is_null() {
                            GlobalFree(h);
                        }
                    }
                    RENDERED.store(true, SeqCst);
                }
                0
            }
            WM_RENDERALLFORMATS => {
                if PENDING.with(|p| p.borrow().is_some()) && OpenClipboard(hwnd) != 0 {
                    if GetClipboardOwner() == hwnd {
                        if let Some(data) = PENDING.with(|p| p.borrow_mut().take()) {
                            let h = global_from(bytes_of(&data));
                            if !h.is_null() && SetClipboardData(CF_UNICODETEXT, h).is_null() {
                                GlobalFree(h);
                            }
                        }
                    }
                    CloseClipboard();
                }
                0
            }
            WM_TIMER if wp == TIMER_RESTORE => {
                KillTimer(hwnd, TIMER_RESTORE);
                // 그사이 사용자가 다른 것을 복사했으면(주인이 바뀌었으면) 건드리지 않는다
                if let Some(saved) = HELD.with(|h| h.borrow_mut().take()) {
                    if GetClipboardOwner() == hwnd && !restore_clipboard(hwnd, &saved) {
                        // 클립보드를 열지 못했다: 조금 뒤에 다시 해 본다
                        HELD.with(|h| *h.borrow_mut() = Some(saved));
                        SetTimer(hwnd, TIMER_RESTORE, 300, None);
                    }
                }
                0
            }
            WM_DESTROYCLIPBOARD => {
                PENDING.with(|p| p.borrow_mut().take());
                0
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }

    fn bytes_of(v: &[u16]) -> &[u8] {
        unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, v.len() * 2) }
    }

    unsafe fn global_from(bytes: &[u8]) -> HANDLE {
        let h = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
        if h.is_null() {
            return null_mut();
        }
        let p = GlobalLock(h) as *mut u8;
        if p.is_null() {
            GlobalFree(h);
            return null_mut();
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
        GlobalUnlock(h);
        h
    }

    /// 메시지를 돌리면서(클립보드 렌더 요청 등에 답하면서) 조건이 맞거나 시간이 다 될 때까지 기다린다
    fn pump_until(ms: u64, cond: impl Fn() -> bool) -> bool {
        let end = Instant::now() + Duration::from_millis(ms);
        loop {
            if cond() {
                return true;
            }
            let now = Instant::now();
            if now >= end {
                return cond();
            }
            let left = (end - now).as_millis().min(10) as u32;
            unsafe {
                MsgWaitForMultipleObjects(0, null(), 0, left.max(1), QS_ALLINPUT);
                let mut msg: MSG = std::mem::zeroed();
                while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                    if msg.message == WM_JOB {
                        continue; // 일하는 중에 온 일감은 버린다
                    }
                    DispatchMessageW(&msg);
                }
            }
        }
    }

    fn sleep(ms: u64) {
        pump_until(ms, || false);
    }

    fn key(vk: u16, up: bool) -> INPUT {
        let ext = matches!(vk, 0x21..=0x28 | 0x2D | 0x2E | VK_RCONTROL);
        let scan = unsafe { MapVirtualKeyW(vk as u32, 0) } as u16;
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: scan,
                    dwFlags: (if up { KEYEVENTF_KEYUP } else { 0 }) | (if ext { KEYEVENTF_EXTENDEDKEY } else { 0 }),
                    time: 0,
                    dwExtraInfo: MAGIC,
                },
            },
        }
    }

    fn send(keys: &[(u16, bool)]) {
        let v: Vec<INPUT> = keys.iter().map(|&(k, u)| key(k, u)).collect();
        unsafe { SendInput(v.len() as u32, v.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    }

    fn tap_with(m: u16, k: u16) {
        send(&[(m, false), (k, false), (k, true), (m, true)]);
    }

    /// 손으로 누르고 있는 수식키를 잠시 뗀 것으로 만든다(안 그러면 Shift+Home이 Ctrl+Shift+Home이 된다).
    /// Alt·Win은 삼킬 때 VK_MASK를 이미 보냈으니 떼어도 메뉴가 열리지 않는다.
    fn release_mods() {
        let ups: Vec<(u16, bool)> = [VK_LCONTROL, VK_RCONTROL, VK_LSHIFT, VK_RSHIFT, VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN]
            .into_iter()
            .filter(|&k| down(k))
            .map(|k| (k, true))
            .collect();
        if !ups.is_empty() {
            send(&ups);
        }
    }

    /// 일이 끝났을 때 사용자가 아직 Ctrl·Shift를 누르고 있으면 눌린 상태로 되돌린다
    /// (Alt·Win은 되돌리지 않는다: 손을 뗄 때 메뉴가 열릴 수 있다)
    fn restore_mods() {
        let m = MODS_PHYS.load(SeqCst);
        let mut keys = Vec::new();
        if m & M_CTRL != 0 && !down(VK_CONTROL) {
            keys.push((VK_LCONTROL, false));
        }
        if m & M_SHIFT != 0 && !down(VK_SHIFT) {
            keys.push((VK_LSHIFT, false));
        }
        if !keys.is_empty() {
            send(&keys);
        }
    }

    /// 장절이 아니었을 때: 사용자가 누른 단축키를 그대로 다시 보내 준다
    fn passthrough(c: u32) {
        let m = combo_mods(c);
        let vk = combo_vk(c) as u16;
        let mods: Vec<u16> = [(M_CTRL, VK_LCONTROL), (M_SHIFT, VK_LSHIFT), (M_ALT, VK_LMENU), (M_WIN, VK_LWIN)]
            .into_iter()
            .filter(|&(b, _)| m & b != 0)
            .map(|(_, k)| k)
            .collect();
        let mut keys: Vec<(u16, bool)> = mods.iter().map(|&k| (k, false)).collect();
        keys.push((vk, false));
        keys.push((vk, true));
        keys.extend(mods.iter().rev().map(|&k| (k, true)));
        send(&keys);
    }

    fn open_clip(hwnd: HWND, ms: u64) -> bool {
        pump_until(ms, || unsafe { OpenClipboard(hwnd) != 0 })
    }

    type Saved = Vec<(u32, Vec<u8>)>;

    /// 지금 클립보드에 있는 것을 (메모리 덩어리로 된 형식만) 떠 둔다
    fn save_clipboard(hwnd: HWND) -> Option<Saved> {
        if !open_clip(hwnd, 500) {
            return None;
        }
        let t0 = Instant::now();
        let mut out: Saved = Vec::new();
        let mut total = 0usize;
        unsafe {
            let mut fmts = Vec::new();
            let mut f = EnumClipboardFormats(0);
            while f != 0 {
                fmts.push(f);
                f = EnumClipboardFormats(f);
            }
            // 글자부터 뜨고, 나머지는 시간이 허락하는 만큼
            fmts.sort_by_key(|&f| f != CF_UNICODETEXT);
            for f in fmts {
                let gdi = matches!(f, 2 | 3 | 9 | 14 | 0x80..=0x8F | 0x200..=0x3FF);
                if gdi || (f != CF_UNICODETEXT && t0.elapsed() > Duration::from_millis(400)) {
                    continue;
                }
                let h = GetClipboardData(f);
                if h.is_null() {
                    continue;
                }
                let n = GlobalSize(h);
                if n == 0 || total + n > 64 << 20 {
                    continue;
                }
                let p = GlobalLock(h) as *const u8;
                if p.is_null() {
                    continue;
                }
                out.push((f, std::slice::from_raw_parts(p, n).to_vec()));
                GlobalUnlock(h);
                total += n;
            }
            CloseClipboard();
        }
        Some(out)
    }

    fn restore_clipboard(hwnd: HWND, saved: &Saved) -> bool {
        if !open_clip(hwnd, 1500) {
            return false;
        }
        unsafe {
            EmptyClipboard();
            for (f, bytes) in saved {
                let h = global_from(bytes);
                if !h.is_null() && SetClipboardData(*f, h).is_null() {
                    GlobalFree(h);
                }
            }
            CloseClipboard();
        }
        true
    }

    fn read_text(hwnd: HWND) -> Option<String> {
        if !open_clip(hwnd, 600) {
            return None;
        }
        unsafe {
            let mut out = None;
            let h = GetClipboardData(CF_UNICODETEXT);
            if !h.is_null() {
                let n = GlobalSize(h) / 2;
                let p = GlobalLock(h) as *const u16;
                if !p.is_null() {
                    let s = std::slice::from_raw_parts(p, n);
                    let end = s.iter().position(|&c| c == 0).unwrap_or(n);
                    out = Some(String::from_utf16_lossy(&s[..end]));
                    GlobalUnlock(h);
                }
            }
            CloseClipboard();
            out
        }
    }

    /// 붙일 글을 "늦은 렌더링"으로 올려 두고 Ctrl+V. 상대가 실제로 읽어 가는 때(WM_RENDERFORMAT)를 안다.
    /// 상대가 글을 읽어 갔으면 true
    fn paste(hwnd: HWND, target: HWND, text: &str) -> bool {
        if !open_clip(hwnd, 800) {
            return false;
        }
        unsafe {
            EmptyClipboard();
            PENDING.with(|p| *p.borrow_mut() = Some(wide(text)));
            RENDERED.store(false, SeqCst);
            SetClipboardData(CF_UNICODETEXT, null_mut());
            // 클립보드 기록(Win+V)·클라우드 클립보드에 남기지 않는다
            let fmt = RegisterClipboardFormatW(wide("ExcludeClipboardContentFromMonitorProcessing").as_ptr());
            if fmt != 0 {
                let h = global_from(&[0u8; 4]);
                if !h.is_null() && SetClipboardData(fmt, h).is_null() {
                    GlobalFree(h);
                }
            }
            CloseClipboard();
        }
        if !still_ok(target) {
            return false;
        }
        tap_with(VK_LCONTROL, VK_V);
        let got = pump_until(2500, || RENDERED.load(SeqCst));
        sleep(40);
        got
    }

    /// 입력을 보내도 되는가: 맡은 창이 그대로 앞에 있고, 사용자가 그사이 다른 키를 누르지 않았다
    fn still_ok(target: HWND) -> bool {
        !INTERRUPTED.load(SeqCst) && unsafe { GetForegroundWindow() } == target
    }

    /// 지금 골라진 글을 복사해서 읽는다. 아무것도 복사되지 않으면 None.
    fn copy_selection(hwnd: HWND) -> Option<String> {
        let seq0 = unsafe { GetClipboardSequenceNumber() };
        tap_with(VK_LCONTROL, VK_C);
        if !pump_until(800, || unsafe { GetClipboardSequenceNumber() } != seq0) {
            return None;
        }
        read_text(hwnd)
    }

    enum End {
        Pass,
        Beep,
        Done,
    }

    fn job(hwnd: HWND, target: HWND, c: u32) {
        // 사용자가 수식키를 뗄 때까지 잠깐 기다리고, 그래도 누르고 있으면 뗀 것으로 만든다
        pump_until(1000, || MODS_PHYS.load(SeqCst) == 0);
        release_mods();
        sleep(15);
        let end = if still_ok(target) { work(hwnd, target) } else { End::Done };
        match end {
            End::Pass if still_ok(target) => passthrough(c),
            End::Pass => {}
            End::Beep => unsafe {
                MessageBeep(MB_ICONWARNING);
            },
            End::Done => {}
        }
        restore_mods();
    }

    fn with_data<T>(f: impl FnOnce(&Data) -> T) -> Option<T> {
        DATA.with(|d| {
            let mut d = d.borrow_mut();
            if d.is_none() {
                *d = Data::open().ok();
            }
            d.as_ref().map(f)
        })
    }

    fn work(hwnd: HWND, target: HWND) -> End {
        // 바로 앞 구절 넣기의 클립보드를 아직 돌려놓지 않았으면, 지금 클립보드에는 앞 구절이 들어 있다.
        // 그것을 '원래 것'으로 떠 두면 안 되니, 그때 떠 둔 진짜 원래 것을 이어서 쓴다.
        unsafe { KillTimer(hwnd, TIMER_RESTORE) };
        let held = HELD.with(|h| h.borrow_mut().take()).filter(|_| unsafe { GetClipboardOwner() } == hwnd);
        let dirty = held.is_some();
        let saved = match held {
            Some(s) => s,
            None => match save_clipboard(hwnd) {
                Some(s) => s,
                None => return End::Pass,
            },
        };
        let seq_saved = unsafe { GetClipboardSequenceNumber() };
        // 끝낼 때 클립보드가 바뀌었으면 원래대로 돌려놓는다
        let fin = |e: End| -> End {
            if dirty || unsafe { GetClipboardSequenceNumber() } != seq_saved {
                restore_clipboard(hwnd, &saved);
            }
            e
        };
        // 고른 것을 풀어 커서를 고른 부분의 오른쪽 끝에 둔다
        let collapse = || {
            if still_ok(target) {
                send(&[(VK_RIGHT, false), (VK_RIGHT, true)]);
                sleep(15);
            }
        };
        if !still_ok(target) {
            return fin(End::Done);
        }
        // 줄 처음까지 골라 복사 (Home 같은 이동 키는 한글 조합 중인 글자도 확정시킨다)
        send(&[(VK_LSHIFT, false), (VK_HOME, false), (VK_HOME, true), (VK_LSHIFT, true)]);
        sleep(30);
        if !still_ok(target) {
            return fin(End::Done);
        }
        let text = match copy_selection(hwnd) {
            Some(t) if !t.is_empty() && !t.ends_with('\n') => t,
            // 아무것도 복사되지 않았거나(커서가 줄 처음, 복사를 못 하는 곳),
            // 고른 것 없이 줄 전체를 복사하는 프로그램(끝이 줄바꿈): 고른 것이 없으니 그대로 Ctrl+Enter
            _ => return fin(End::Pass),
        };
        let line_start = text.rfind('\n').map_or(0, |k| k + 1);
        let line = text[line_start..].trim_end_matches('\r');
        let found = with_data(|d| find(line, &d.books).map(|f| (f.clone(), d.render(&f)))).flatten();
        let Some((f, out)) = found else {
            collapse();
            return fin(End::Pass);
        };
        let Ok(out) = out else {
            collapse();
            return fin(End::Beep);
        };
        let tail = &line[f.start..];
        let trailing = &tail[tail.trim_end().len()..];
        let expect: &str = if f.start > 0 || line_start > 0 {
            // 고른 것을 풀고(오른쪽 끝으로) 장절 길이만큼만 다시 고른다
            collapse();
            if !still_ok(target) {
                return fin(End::Done);
            }
            let n = tail.chars().count();
            let mut keys = vec![(VK_LSHIFT, false)];
            for _ in 0..n {
                keys.push((VK_LEFT, false));
                keys.push((VK_LEFT, true));
            }
            keys.push((VK_LSHIFT, true));
            send(&keys);
            sleep(30);
            tail
        } else {
            &text
        };
        // 붙이기 전에 지금 골라진 것이 정말 그 장절인지 다시 복사해 확인한다.
        // 다르면(프로그램이 고른 것을 풀었거나 다르게 골랐으면) 아무것도 바꾸지 않는다.
        if !still_ok(target) {
            return fin(End::Done);
        }
        match copy_selection(hwnd) {
            Some(s) if s.trim_end_matches('\r') == expect.trim_end_matches('\r') => {}
            Some(_) => {
                collapse();
                return fin(End::Beep);
            }
            None => return fin(End::Beep),
        }
        if !paste(hwnd, target, &format!("{}{}", out, trailing).replace('\n', "\r\n")) {
            // 붙여 넣기가 일어나지 않았다: 고른 것을 남겨 두면 다음 타자가 장절을 지우므로 풀어 둔다
            collapse();
            return fin(End::Beep);
        }
        // 바로 돌려놓지 않는다. 클립보드를 지켜보는 다른 프로그램(원격 조종, 클립보드 관리 도구)이
        // 먼저 읽어 가면 '읽어 갔다'는 신호가 오는데, 그때 곧장 돌려놓으면 정작 붙여 넣을 프로그램은
        // 예전에 복사해 둔 글을 붙이게 된다. 잠시 뒤 타이머로 돌려놓는다.
        HELD.with(|h| *h.borrow_mut() = Some(saved));
        unsafe { SetTimer(hwnd, TIMER_RESTORE, RESTORE_MS, None) };
        End::Done
    }
}

// ---------------------------------------------------------------- 시험

#[cfg(test)]
mod tests {
    use super::*;

    fn books() -> Vec<Book> {
        let raw = [
            (1, "창세기", "창", "Genesis", 50),
            (5, "신명기", "신", "Deuteronomy", 34),
            (9, "사무엘상", "삼상", "1 Samuel", 31),
            (19, "시편", "시", "Psalms", 150),
            (21, "전도서", "전", "Ecclesiastes", 12),
            (23, "이사야", "사", "Isaiah", 66),
            (43, "요한복음", "요", "John", 21),
            (46, "고린도전서", "고전", "1 Corinthians", 16),
            (62, "요한1서", "요일", "1 John", 5),
            (65, "유다서", "유", "Jude", 1),
        ];
        raw.iter()
            .map(|&(b, n, a, e, c)| Book { b, name: n.into(), abbr: a.into(), en: e.into(), chapters: c })
            .collect()
    }

    fn f(s: &str) -> Option<(i64, String, usize)> {
        find(s, &books()).map(|x| (x.b, x.label(), x.start))
    }

    #[test]
    fn simple_forms() {
        assert_eq!(f("창 1:1"), Some((1, "1:1".into(), 0)));
        assert_eq!(f("창1:1"), Some((1, "1:1".into(), 0)));
        assert_eq!(f("창세기 1:1"), Some((1, "1:1".into(), 0)));
        assert_eq!(f("창세기1:1   "), Some((1, "1:1".into(), 0)));
        assert_eq!(f("삼상 3:10"), Some((9, "3:10".into(), 0)));
        assert_eq!(f("시 23:1"), Some((19, "23:1".into(), 0)));
        assert_eq!(f("창 1 : 1"), Some((1, "1:1".into(), 0)));
    }

    #[test]
    fn at_end_of_line() {
        let s = "오늘 말씀은 창세기 1:1";
        let r = f(s).unwrap();
        assert_eq!((r.0, r.1.as_str()), (1, "1:1"));
        assert_eq!(&s[r.2..], "창세기 1:1");
        assert_eq!(f("(창 1:1"), Some((1, "1:1".into(), 1)));
        assert!(f("창 1:1 입니다").is_none());
        assert!(f("창 1:1.").is_none());
    }

    #[test]
    fn ranges_and_lists() {
        assert_eq!(f("창 1:1-3").unwrap().1, "1:1-3");
        assert_eq!(f("창 1:1~3").unwrap().1, "1:1-3");
        assert_eq!(f("창 1:1,3").unwrap().1, "1:1,3");
        assert_eq!(f("창 1:1, 3-5").unwrap().1, "1:1,3-5");
        assert_eq!(f("창 1:31-2:3").unwrap().1, "1:31-2:3");
        assert_eq!(f("창 1:3-3").unwrap().1, "1:3");
        assert!(f("창 1:3-1").is_none());
        assert!(f("창 2:1-1:3").is_none());
    }

    #[test]
    fn jang_jeol() {
        assert_eq!(f("창 1장 1절").unwrap().1, "1:1");
        assert_eq!(f("창세기 1장1절").unwrap().1, "1:1");
        assert_eq!(f("창 1장 1-3절").unwrap().1, "1:1-3");
        assert_eq!(f("시편 23편 1절").unwrap().1, "23:1");
        assert!(f("창 1장").is_none());
    }

    #[test]
    fn word_boundary() {
        assert!(f("당신 1:1").is_none(), "당신 끝의 '신'은 신명기가 아니다");
        assert!(f("…당신 1:1").is_none());
        assert_eq!(f("고전 13:4").unwrap().0, 46, "고전의 '전'이 전도서로 잡히면 안 된다");
        assert_eq!(f("요일 4:8").unwrap().0, 62);
        assert_eq!(f("요 3:16").unwrap().0, 43);
        assert_eq!(f("말씀: 신 6:4").unwrap().0, 5);
        assert!(f("abc창 1:1").is_none());
    }

    #[test]
    fn english() {
        assert_eq!(f("John 3:16").unwrap().0, 43);
        assert_eq!(f("john 3:16").unwrap().0, 43);
        assert_eq!(f("1 John 4:8").unwrap().0, 62);
        assert_eq!(f("Psalm 23:1").unwrap().0, 19);
        assert!(f("Johnny 3:16").is_none());
    }

    #[test]
    fn bad_numbers() {
        assert!(f("창 0:1").is_none());
        assert!(f("창 51:1").is_none());
        assert!(f("창 :1").is_none());
        assert!(f("창 1:").is_none());
        assert!(f("창 1:0").is_none());
        assert!(f("창 1234:1").is_none());
        assert!(f("유 2:1").is_none());
        assert_eq!(f("유 1:3").unwrap().0, 65);
        assert!(f("1:1").is_none());
        assert!(f("").is_none());
    }

    /// 실제 자료로 확인(DVARIM_DATA에 data 폴더 경로가 있을 때만)
    #[test]
    fn real_db() {
        if std::env::var_os("DVARIM_DATA").is_none() {
            return;
        }
        let d = Data::open().expect("open");
        let go = |s: &str| d.render(&find(s, &d.books).expect(s));
        assert_eq!(go("창 1:1").unwrap(), "태초에 하나님이 천지를 창조하시니라 (창세기 1:1)");
        println!("{}", go("창 1:1-3").unwrap());
        assert_eq!(go("시 23:1").unwrap(), "여호와는 나의 목자시니 내가 부족함이 없으리로다 (시편 23:1)");
        println!("{}", go("요일 4:8").unwrap());
        println!("{}", go("고전 13:4,7").unwrap());
        println!("{}", go("창 1:31-2:2").unwrap());
        assert!(go("창 1:1-40").is_err());
        assert!(go("창 50:30").is_err());
    }

    #[test]
    fn tidy_text() {
        assert_eq!(tidy("In the beginning<WH7225> God<WH430> created."), "In the beginning God created.");
        assert_eq!(tidy("<font color='teal'>[제1권]</font> 복 있는 사람은"), "[제1권] 복 있는 사람은");
        assert_eq!(tidy("가<pb/>나"), "가 나");
        assert_eq!(tidy("<SUP>1</SUP>태초에  \t하나님이\r\n"), "1태초에 하나님이");
        assert_eq!(tidy("나를 꾸짖지 마십시오. / ①히, '스미닛'"), "나를 꾸짖지 마십시오.");
        assert_eq!(tidy("①팔현금에"), "팔현금에");
        assert_eq!(tidy("Тэгэхэд Бурхан / —Гэрэл бий болтугай!"), "Тэгэхэд Бурхан / —Гэрэл бий болтугай!");
        assert_eq!(tidy("Хүүгээ / Тэр"), "Хүүгээ / Тэр");
        assert_eq!(tidy("the earth①. / ①Or In the beginning"), "the earth.");
        assert_eq!(tidy("in our likeness / *Hebrew"), "in our likeness");
        assert_eq!(tidy("a < b"), "a < b");
        assert_eq!(tidy("x\u{93}y\u{94}\u{1}"), "x“y”");
    }

    #[test]
    fn combos() {
        let ce = combo(M_CTRL, 13);
        assert_eq!(ce, DEFAULT_KEY);
        assert_eq!(parse_combo("ctrl+13"), Some(ce));
        assert_eq!(parse_combo("Ctrl+Enter"), Some(ce));
        assert_eq!(parse_combo("shift+13"), Some(combo(M_SHIFT, 13)));
        assert_eq!(parse_combo("ctrl+shift+13"), Some(combo(M_CTRL | M_SHIFT, 13)));
        assert_eq!(parse_combo("shift+ctrl+13"), Some(combo(M_CTRL | M_SHIFT, 13)));
        assert_eq!(parse_combo("alt+13"), Some(combo(M_ALT, 13)));
        assert_eq!(parse_combo("ctrl+alt+81"), Some(combo(M_CTRL | M_ALT, 81)));
        assert_eq!(parse_combo("win+shift+66"), Some(combo(M_WIN | M_SHIFT, 66)));
        // 수식키 없음, 몸통 없음, 몸통이 수식키, 이상한 글
        for bad in ["13", "enter", "ctrl", "ctrl+", "ctrl+17", "ctrl+16", "alt+18", "ctrl+20", "ctrl+21", "ctrl+300", "ctrl+x", "foo+13", "ctrl+13+shift", ""] {
            assert_eq!(parse_combo(bad), None, "{bad}");
        }
        // 글자 입력을 막는 Shift 조합, 흔한 단축키, 윈도우가 쓰는 조합
        for bad in ["shift+65", "shift+49", "shift+32", "shift+186", "ctrl+67", "ctrl+86", "ctrl+65", "ctrl+90", "alt+9", "alt+115", "alt+32", "win+76", "ctrl+alt+46"] {
            assert_eq!(parse_combo(bad), None, "{bad}");
        }
        // 쓸 수 있는 것
        for ok in ["shift+45", "shift+113", "ctrl+81", "ctrl+shift+67", "alt+81", "ctrl+49", "ctrl+alt+86"] {
            assert!(parse_combo(ok).is_some(), "{ok}");
        }
        // 글로 돌려 적기
        for s in ["ctrl+13", "shift+13", "ctrl+shift+13", "alt+13", "ctrl+shift+alt+win+81"] {
            assert_eq!(combo_str(parse_combo(s).unwrap()), s);
        }
    }

    #[test]
    fn key_lists() {
        assert_eq!(keys_from_setting(None), vec![DEFAULT_KEY]);
        assert_eq!(keys_from_setting(Some("망가진 값")), vec![DEFAULT_KEY]);
        assert_eq!(keys_from_setting(Some("[]")), vec![DEFAULT_KEY]);
        assert_eq!(keys_from_setting(Some(r#"["shift+65"]"#)), vec![DEFAULT_KEY]);
        assert_eq!(keys_from_setting(Some(r#"["ctrl+13","shift+13"]"#)), vec![DEFAULT_KEY, combo(M_SHIFT, 13)]);
        // 겹친 것은 하나로, 못 쓰는 것은 빼고
        assert_eq!(keys_from_setting(Some(r#"["shift+13","ctrl+67","Shift+Enter","alt+13"]"#)), vec![combo(M_SHIFT, 13), combo(M_ALT, 13)]);
        let many: Vec<String> = (0x70..0x80).map(|v| format!("shift+{v}")).collect();
        assert_eq!(keys_from(&many).len(), MAX_KEYS);
    }

    fn vs() -> Vec<(i64, i64, String)> {
        vec![(1, 1, "태초에".into()), (1, 2, "땅이".into()), (2, 1, "천지와".into())]
    }

    #[test]
    fn formats() {
        let d = Fmt::default();
        let one = vec![(1, 1, "태초에 하나님이 천지를 창조하시니라".to_string())];
        // 처음 값은 1.2.0과 같다
        assert_eq!(compose(&d, "창세기", "1:1", "개역한글", &one), "태초에 하나님이 천지를 창조하시니라 (창세기 1:1)");
        assert_eq!(compose(&d, "창세기", "1:1-2:1", "", &vs()), "태초에 땅이 천지와 (창세기 1:1-2:1)");
        assert_eq!(Fmt::from_setting(None), d);
        assert_eq!(Fmt::from_setting(Some("망가진")), d);
        assert_eq!(Fmt::from_setting(Some(r#"{"vnum":"이상","refBr":"%%"}"#)), d);
        let f = Fmt::from_setting(Some(r#"{"name":"abbr","before":true,"refBr":"[]","vnum":"inline","vBr":"()","bodyBr":"『』","ver":true}"#));
        assert_eq!((f.name.as_str(), f.before, f.ref_br.as_str(), f.v_br.as_str()), ("abbr", true, "[]", "()"));
        assert_eq!(compose(&f, "창", "1:1-2:1", "개역한글", &vs()), "[창 1:1-2:1, 개역한글] 『(1) 태초에 (2) 땅이 (2:1) 천지와』");
        // 한 절이면 번호를 붙이지 않는다
        assert_eq!(compose(&f, "창", "1:1", "개역한글", &one), "[창 1:1, 개역한글] 『태초에 하나님이 천지를 창조하시니라』");
        let lines = Fmt { vnum: "lines".into(), ..Fmt::default() };
        assert_eq!(compose(&lines, "창세기", "1:1-2:1", "", &vs()), "1 태초에\n2 땅이\n2:1 천지와\n(창세기 1:1-2:1)");
        let each = Fmt { vnum: "each".into(), before: true, ref_br: "".into(), ..Fmt::default() };
        assert_eq!(compose(&each, "창세기", "1:1-2:1", "", &vs()), "창세기 1:1 태초에\n창세기 1:2 땅이\n창세기 2:1 천지와");
        let inl = Fmt { vnum: "inline".into(), ..Fmt::default() };
        assert_eq!(compose(&inl, "창세기", "1:1-2", "", &vs()[..2]), "1 태초에 2 땅이 (창세기 1:1-2)");
        let none = Fmt { ref_br: "".into(), ..Fmt::default() };
        assert_eq!(compose(&none, "창세기", "1:1", "", &one), "태초에 하나님이 천지를 창조하시니라 창세기 1:1");
    }

    #[test]
    fn book_names_by_language() {
        let gen = Book { b: 1, name: "창세기".into(), abbr: "창".into(), en: "Genesis".into(), chapters: 50 };
        assert_eq!(book_lang("몽골MAB2019", "etc"), "mn");
        assert_eq!(book_lang("몽골(내)MAN2017", "etc"), "mn");
        assert_eq!(book_lang("KJV", "en"), "en");
        assert_eq!(book_lang("개역한글", "ko"), "ko");
        assert_eq!(book_lang("BHS_NA27(1993)", "orig"), "ko");
        assert_eq!(book_label(&gen, "ko", false), "창세기");
        assert_eq!(book_label(&gen, "ko", true), "창");
        assert_eq!(book_label(&gen, "en", true), "Genesis");
        // 이름표에 없는 언어는 한국어로
        assert_eq!(book_label(&gen, "xx", true), "창");
        // 몽골어: 66권이 다 있고, 한국어가 아니다
        for b in 1..=66 {
            let (n, _) = booknames("mn", b).unwrap_or_else(|| panic!("몽골어 {b}권"));
            assert!(n.chars().any(|c| ('\u{400}'..='\u{4FF}').contains(&c)), "{b} {n}");
        }
        let mn = book_label(&gen, "mn", false);
        assert_ne!(mn, "창세기");
        assert_eq!(compose(&Fmt { before: true, ..Fmt::default() }, &mn, "3:1", "", &[(3, 1, "ЭЗЭН".into())]), format!("({mn} 3:1) ЭЗЭН"));
        assert_eq!(Fmt::from_setting(Some(r#"{"bookLang":"ko"}"#)).book_lang, "ko");
        assert_eq!(Fmt::from_setting(Some(r#"{"bookLang":"zz"}"#)).book_lang, "ver");
    }
}

#[cfg(test)]
#[test]
#[ignore]
fn render_from_env() {
    let d = Data::open().expect("open");
    for s in ["창 3:1", "요 3:16", "창 1:1-2"] {
        println!("{s} => {}", d.render(&find(s, &d.books).unwrap()).unwrap());
    }
}
