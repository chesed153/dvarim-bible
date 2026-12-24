#!/usr/bin/env python3
"""맥 서버에서 만든 앱 꾸러미(tar.gz)에 성경 자료를 넣고, 임시 서명을 다시 한 뒤 zip 하나로 묶는다.

  python tools/mac_pack.py <app.tar.gz> <자료 폴더> <나올.zip> [rcodesign 경로]

자료를 넣으면 꾸러미의 봉인이 깨져 맥이 열지 않으므로 rcodesign으로 다시 서명한다(인증서 없이 = 임시 서명).
윈도우에는 실행 권한이 없어서, 권한은 tar에 적힌 것을 그대로 zip에 옮겨 적는다.
"""
import shutil, subprocess, sys, tarfile, tempfile, zipfile
from pathlib import Path

DATA = ("dvarim.db", "grand.db")   # user.db(내 기록)는 넣지 않는다


def main(src, data, out, rcodesign="rcodesign"):
    data, out = Path(data), Path(out)
    for n in DATA:
        assert (data / n).is_file(), f"{data / n} 가 없습니다"
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        tmp = Path(tmp)
        with tarfile.open(src) as t:
            members = t.getmembers()
            assert not any(m.issym() or m.islnk() for m in members), "꾸러미에 링크가 있습니다. 이 도구는 링크를 옮기지 못합니다"
            modes = {m.name.rstrip("/"): m.mode for m in members}
            t.extractall(tmp, filter="data")
        apps = [p for p in tmp.iterdir() if p.suffix == ".app"]
        assert len(apps) == 1, f"앱 꾸러미가 하나가 아닙니다: {apps}"
        app = apps[0]
        dest = app / "Contents" / "Resources" / "data"
        dest.mkdir(parents=True, exist_ok=True)
        for n in DATA:
            shutil.copyfile(data / n, dest / n)
        subprocess.run([rcodesign, "sign", str(app)], check=True)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            for p in sorted(app.rglob("*")):
                arc = p.relative_to(tmp).as_posix()
                zi = zipfile.ZipInfo.from_file(p, arc)
                zi.create_system = 3   # 유닉스: 맥이 아래 권한을 읽는다
                if p.is_dir():
                    zi.external_attr = (0o40755 << 16) | 0x10
                    z.writestr(zi, b"")
                    continue
                zi.external_attr = (0o100000 | (modes.get(arc, 0o644) & 0o777)) << 16
                zi.compress_type = zipfile.ZIP_DEFLATED
                with p.open("rb") as f, z.open(zi, "w", force_zip64=True) as w:
                    shutil.copyfileobj(f, w, 1 << 20)
        exe = [i for i in zipfile.ZipFile(out).infolist() if "/Contents/MacOS/" in i.filename and not i.is_dir()]
        assert exe and all(i.external_attr >> 16 & 0o111 for i in exe), "실행 파일에 실행 권한이 없습니다"
    print(out, out.stat().st_size)


if __name__ == "__main__":
    main(*sys.argv[1:])
