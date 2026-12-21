# 보충 역본 DB 만들기: 베들레헴 꼴 .bdb 하나를 드바림이 시작할 때 dvarim.db에 합치는 작은 파일로 바꾼다.
# 사용법: python make_addon.py <원본.bdb> <출력.db>
#   역본 이름·언어·정렬 순서는 build_db.py의 classify와 같은 규칙으로 파일 이름에서 정한다.
#   본문은 build_db.py와 똑같이 btext.strip()만 한다(글자를 빼거나 바꾸지 않는다).
# 출력 꼴: versions(name, lang, kind, file, ord) 한 줄, verses(b, c, v, t)
#   합치기는 app/src-tauri/src/store.rs의 merge_addons가 한다(이름이 이미 있으면 건너뜀).
import sqlite3, sys, os, io, importlib.util

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
SRC, OUT = sys.argv[1], sys.argv[2]

# build_db.py의 classify를 그대로 쓴다(그 파일은 실행 때 바로 DB를 만들므로 함수만 떼어 읽는다)
here = os.path.dirname(os.path.abspath(__file__))
code = open(os.path.join(here, "build_db.py"), encoding="utf-8").read()
start = code.index("def classify(")
end = code.index("\nPRIORITY")
ns = {"re": __import__("re"), "os": os}
exec(code[start:end], ns)
name, lang, kind, ord_ = ns["classify"](os.path.basename(SRC))

s = sqlite3.connect("file:" + SRC.replace("\\", "/") + "?mode=ro", uri=True)
rows = s.execute("select book,chapter,verse,btext from Bible where book between 1 and 66 and btext is not null").fetchall()
if os.path.exists(OUT):
    os.remove(OUT)
d = sqlite3.connect(OUT)
d.executescript("""
CREATE TABLE versions(name TEXT, lang TEXT, kind TEXT, file TEXT, ord INTEGER);
CREATE TABLE verses(b INTEGER, c INTEGER, v INTEGER, t TEXT, PRIMARY KEY(b,c,v)) WITHOUT ROWID;
""")
d.execute("insert into versions values(?,?,?,?,?)", (name, lang, kind, os.path.basename(SRC), ord_))
d.executemany("insert or ignore into verses values(?,?,?,?)", ((b, c, v, (t or "").strip()) for b, c, v, t in rows if v))
d.commit()
n = d.execute("select count(*) from verses").fetchone()[0]
d.execute("vacuum")
d.close()
print(f"{name} ({lang}, {kind}, 순서 {ord_}): 원본 {len(rows)}줄 → {n}절, {os.path.getsize(OUT) / 1e6:.1f}MB")
