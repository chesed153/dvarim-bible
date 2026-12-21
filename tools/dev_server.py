"""드바림 성경 화면을 브라우저에서 시험하는 작은 서버.

app/ui 를 그대로 내보내고, 화면이 쓰는 두 통로를 흉내 낸다.
  POST /q      {sql, params} -> {rows} 또는 {error}   (Tauri 의 q 명령과 같은 모양)
  GET  /blob?p= 그랜드 주석 쪽(PDF) 한 장

안전: data/dvarim.db 와 grand.db 는 읽기 전용으로 열고, 내 기록(user.db)은 임시 폴더에 복사본을 만들어 붙인다.
진짜 user.db 는 건드리지 않는다.

  python tools/dev_server.py                 # http://127.0.0.1:8765
  python tools/dev_server.py --fresh         # 빈 내 기록으로 시작
  python tools/dev_server.py --mock-xref     # 시험용 관주(temp.xref)를 만든다. 진짜 DB 는 그대로.
"""
import argparse, json, os, shutil, sqlite3, sys, tempfile, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI, DATA = ROOT / 'app' / 'ui', ROOT / 'data'

# 시험용 관주: (b,c,v) -> [(tb,tc,tv,te)]
MOCK_XREF = {
    (1, 1, 1): [(43, 1, 1, 3), (58, 11, 3, 0), (19, 33, 6, 0), (23, 42, 5, 0), (44, 14, 15, 0), (66, 4, 11, 0), (19, 102, 25, 27), (51, 1, 16, 17)],
    (1, 1, 2): [(23, 45, 18, 0), (24, 4, 23, 0), (18, 26, 13, 0), (19, 104, 30, 0)],
    (1, 1, 3): [(19, 33, 9, 0), (47, 4, 6, 0), (43, 1, 4, 5)],
    (1, 1, 26): [(1, 9, 6, 0), (49, 4, 24, 0), (51, 3, 10, 0), (59, 3, 9, 0), (19, 8, 6, 8)],
    (1, 1, 27): [(40, 19, 4, 0), (41, 10, 6, 0), (46, 11, 7, 0)],
    (43, 1, 1): [(1, 1, 1, 0), (62, 1, 1, 2), (66, 19, 13, 0), (20, 8, 22, 30), (51, 1, 17, 0)],
    (43, 1, 14): [(50, 2, 7, 0), (54, 3, 16, 0), (58, 2, 14, 0), (62, 1, 1, 3)],
    (43, 3, 16): [(45, 5, 8, 0), (62, 4, 9, 10), (1, 22, 2, 0), (23, 9, 6, 0), (45, 8, 32, 0)],
}
# 여러 절에 관주가 많을 때의 모양을 보려고: 창 1장 모든 절에 몇 개씩 더한다
for v in range(4, 32):
    MOCK_XREF.setdefault((1, 1, v), [(19, 104, (v % 30) + 1, 0), (23, 40, (v % 25) + 1, 0)])
MOCK_XREF[(1, 1, 5)] = [(19, 74, 16, 0)] + [(19, 136, 5 + i, 0) for i in range(14)]   # 12개가 넘는 경우


def open_db(args):
    main = DATA / 'dvarim.db'
    con = sqlite3.connect(f'file:{main.as_posix()}?mode=ro', uri=True, check_same_thread=False, isolation_level=None)
    tmp = Path(tempfile.mkdtemp(prefix='dvarim-dev-'))
    user = tmp / 'user.db'
    src = Path(args.user) if args.user else DATA / 'user.db'
    if not args.fresh and src.exists():
        shutil.copyfile(src, user)
    con.execute('ATTACH DATABASE ? AS u', (str(user),))
    grand = DATA / 'grand.db'
    if grand.exists() and not args.no_grand:
        con.execute('ATTACH DATABASE ? AS g', (f'file:{grand.as_posix()}?mode=ro',))
    has_xref = con.execute("select count(*) from main.sqlite_master where name='xref'").fetchone()[0]
    if args.mock_xref and has_xref:
        print('진짜 관주 표(main.xref)가 있어 시험용 관주는 만들지 않습니다.', flush=True)
    elif args.mock_xref:
        con.execute('CREATE TEMP TABLE xref(b INTEGER, c INTEGER, v INTEGER, i INTEGER, tb INTEGER, tc INTEGER, tv INTEGER, te INTEGER, PRIMARY KEY(b,c,v,i)) WITHOUT ROWID')
        con.executemany('INSERT INTO temp.xref VALUES(?,?,?,?,?,?,?,?)',
                        [(b, c, v, i, *t) for (b, c, v), ts in MOCK_XREF.items() for i, t in enumerate(ts)])
    print(f'user.db 복사본: {user}', flush=True)
    return con


class Handler(SimpleHTTPRequestHandler):
    con = None
    lock = threading.Lock()

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(UI), **k)

    def log_message(self, fmt, *a):
        if '/q' not in self.path:
            sys.stderr.write('%s\n' % (fmt % a))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def reply(self, code, body, ctype='application/json; charset=utf-8'):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if urlparse(self.path).path != '/q':
            return self.reply(404, {'error': 'not found'})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
            with self.lock:
                cur = self.con.execute(req['sql'], req.get('params') or [])
                if cur.description is None:
                    rows = [[cur.rowcount, cur.lastrowid]]
                else:
                    rows = [[None if isinstance(x, bytes) else x for x in r] for r in cur.fetchall()]
            self.reply(200, {'rows': rows})
        except Exception as e:  # 화면은 error 를 받아 예외로 바꾼다
            self.reply(200, {'error': str(e)})

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/blob':
            try:
                p = int(parse_qs(u.query)['p'][0])
                with self.lock:
                    r = self.con.execute('select pdf from g.pages where p=?', (p,)).fetchone()
                return self.reply(200, r[0], 'application/pdf') if r else self.reply(404, {'error': 'no page'})
            except Exception as e:
                return self.reply(500, {'error': str(e)})
        return super().do_GET()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--fresh', action='store_true', help='빈 내 기록으로 시작')
    ap.add_argument('--user', help='복사해 쓸 user.db 경로 (기본: data/user.db)')
    ap.add_argument('--mock-xref', action='store_true', help='시험용 관주 표(temp.xref)를 만든다')
    ap.add_argument('--no-grand', action='store_true', help='grand.db 를 붙이지 않는다')
    args = ap.parse_args()
    Handler.con = open_db(args)
    srv = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'http://127.0.0.1:{args.port}/', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
