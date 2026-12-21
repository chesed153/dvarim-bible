# 안드로이드용 자료 묶음: dvarim.db·grand.db를 zstd로 미리 압축해 APK 자산(assets/data/)에 넣을 파일을 만든다.
# 사용법: python tools/android_pack.py <data 폴더> <출력 폴더> [--id 1.2.0-20261210] [--level 19] [--verify]
#
# 출력: <출력 폴더>/dvarim.db.zst, grand.db.zst, manifest.json
#   manifest.json = {"format": 1, "id": "...", "window_log": 27,
#                    "files": [{"name": "dvarim.db", "asset": "data/dvarim.db.zst", "size": 원본 바이트,
#                               "sha256": 원본 sha256, "zsize": 압축 바이트}, ...]}
# 앱(src-tauri/src/unpack.rs)은 APK 안의 assets/data/manifest.json을 읽고, 각 asset을 풀면서 size·sha256을 맞춰 본다.
# 압축 파일은 APK에 무압축(stored)으로 넣어야 한다(gradle의 noCompress "zst").
#
# 원본 DB는 읽기만 한다. 창(--long) 크기는 폰 메모리를 생각해 2^27(128MB)로 묶는다(앱 쪽 풀기 한도도 27).
import argparse, datetime, hashlib, io, json, os, pathlib, sys, time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", line_buffering=True)

try:
    import zstandard as zstd
except ImportError:
    print("파이썬 zstandard 모듈이 없습니다. 먼저 설치하세요:  python -m pip install zstandard")
    sys.exit(2)

FORMAT = 1
WINDOW_LOG = 27  # 앱의 풀기 한도(window_log_max)와 같아야 한다. 올리지 말 것.
CHUNK = 4 << 20
FILES = ["dvarim.db", "grand.db"]


def default_id():
    """tauri.conf.json의 version + 오늘 날짜"""
    conf = pathlib.Path(__file__).resolve().parent.parent / "app" / "src-tauri" / "tauri.conf.json"
    try:
        ver = json.loads(conf.read_text(encoding="utf-8"))["version"]
    except Exception:
        ver = "0.0.0"
    return f"{ver}-{datetime.date.today():%Y%m%d}"


def pack_one(src: pathlib.Path, dst: pathlib.Path, level: int):
    size = src.stat().st_size
    params = zstd.ZstdCompressionParameters.from_level(
        level, source_size=size, window_log=WINDOW_LOG, enable_ldm=True, threads=-1, write_checksum=True)
    cctx = zstd.ZstdCompressor(compression_params=params)
    h = hashlib.sha256()
    part = dst.with_name(dst.name + ".part")
    done, t0, last = 0, time.time(), 0.0
    with open(src, "rb") as fin, open(part, "wb") as fout:
        with cctx.stream_writer(fout, size=size, closefd=False) as w:
            while True:
                b = fin.read(CHUNK)
                if not b:
                    break
                h.update(b)
                w.write(b)
                done += len(b)
                now = time.time()
                if now - last > 5:
                    last = now
                    print(f"  {src.name}: {done / size * 100:5.1f}%  {now - t0:.0f}초")
        fout.flush()
        os.fsync(fout.fileno())
    if done != size:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"{src.name}: 읽는 동안 크기가 바뀌었습니다({size} → {done})")
    os.replace(part, dst)
    return {"name": src.name, "asset": f"data/{dst.name}", "size": size, "sha256": h.hexdigest(),
            "zsize": dst.stat().st_size}, time.time() - t0


def verify_one(entry, path: pathlib.Path):
    dctx = zstd.ZstdDecompressor(max_window_size=1 << WINDOW_LOG)
    h = hashlib.sha256()
    n = 0
    with open(path, "rb") as f, dctx.stream_reader(f) as r:
        while True:
            b = r.read(CHUNK)
            if not b:
                break
            h.update(b)
            n += len(b)
    if n != entry["size"] or h.hexdigest() != entry["sha256"]:
        raise RuntimeError(f"{path.name}: 풀어 본 결과가 원본과 다릅니다")


def main():
    ap = argparse.ArgumentParser(description="안드로이드용 자료 묶음(zstd + manifest.json)")
    ap.add_argument("data", help="dvarim.db·grand.db가 있는 data 폴더")
    ap.add_argument("out", help="출력 폴더(APK의 assets/data/에 그대로 넣을 파일들)")
    ap.add_argument("--id", default=None, help="묶음 id(기본: 앱 버전-오늘 날짜). 바뀌면 폰에서 다시 풀어 낸다")
    ap.add_argument("--level", type=int, default=19, help="zstd 압축 레벨(기본 19)")
    ap.add_argument("--files", nargs="+", default=FILES, help="묶을 파일 이름(기본: dvarim.db grand.db)")
    ap.add_argument("--verify", action="store_true", help="다 묶은 뒤 풀어 보며 sha256을 다시 맞춰 본다")
    a = ap.parse_args()

    data = pathlib.Path(a.data).resolve()
    out = pathlib.Path(a.out).resolve()
    if data == out:
        print("출력 폴더는 data 폴더와 달라야 합니다")
        return 1
    for n in a.files:
        if "/" in n or "\\" in n or not (data / n).is_file():
            print(f"{data / n} 파일이 없습니다")
            return 1
    out.mkdir(parents=True, exist_ok=True)
    bid = a.id or default_id()
    old = out / "manifest.json"
    if old.exists():
        old.unlink()  # 반쯤 만든 묶음이 옛 manifest와 섞이지 않게

    print(f"묶음 id {bid}, 레벨 {a.level}, 창 2^{WINDOW_LOG}, 스레드 {os.cpu_count()}")
    entries, total0 = [], time.time()
    for n in a.files:
        e, sec = pack_one(data / n, out / f"{n}.zst", a.level)
        e["seconds"] = round(sec, 1)
        entries.append(e)
        print(f"{n}: {e['size'] / 1e6:,.1f}MB → {e['zsize'] / 1e6:,.1f}MB ({e['zsize'] / e['size'] * 100:.1f}%), {sec:.1f}초")
        if a.verify:
            t = time.time()
            verify_one(e, out / f"{n}.zst")
            print(f"  확인 끝 ({time.time() - t:.1f}초)")

    manifest = {"format": FORMAT, "id": bid, "window_log": WINDOW_LOG,
                "files": [{k: e[k] for k in ("name", "asset", "size", "sha256", "zsize")} for e in entries]}
    tmp = out / "manifest.json.part"
    tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, out / "manifest.json")
    s = sum(e["size"] for e in entries)
    z = sum(e["zsize"] for e in entries)
    print(f"합계: {s / 1e6:,.1f}MB → {z / 1e6:,.1f}MB ({z / s * 100:.1f}%), {time.time() - total0:.1f}초")
    print(f"출력: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
