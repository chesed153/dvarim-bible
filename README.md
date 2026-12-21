# 드바림 성경 (Dvarim Bible)

교회의 전도인과 목회자가 성경을 읽고, 대조하고, 원어를 살피고, 설교와 공부에 바로 쓸 수 있도록 만든 윈도우·안드로이드용 성경 프로그램입니다.

이 저장소에는 **프로그램의 소스 코드**(화면, 백엔드, 업데이트 방식, 빌드 도구)만 담겨 있습니다. 성경 본문·원어 사전·주석 같은 **자료 파일은 저작권 때문에 들어 있지 않습니다.** 자료는 각자 정당하게 가진 것을 `data/` 폴더에 두고 씁니다.

## 주요 기능

- 성경 읽기와 역본 대조(최대 8개 역본 나란히 보기)
- 원어 분해 띠, 낱말 풀이, 주석 패널, 스트롱 번호로 원어 검색
- 초성 색인, 장절 직접 입력, 낱말·원어 번호 검색
- 북마크, 형광펜, 절 메모와 태그, 성경 읽기표, 연구 기록
- 어디서나 단축키로 구절 넣기(장절을 적고 단축키를 누르면 본문으로 바뀜)
- 목회자용 프레젠테이션 화면과 내보내기
- 서명 검증을 거치는 온라인 업데이트(ed25519 서명 + sha256 확인)
- 안드로이드 터치 화면

## 구조

| 경로 | 내용 |
|---|---|
| `app/ui/` | 화면(HTML·CSS·JavaScript), 내장 글꼴, pdf.js |
| `app/src-tauri/src/` | Rust 백엔드: SQLite 질의(`lib.rs`), 사용자 자료 저장(`store.rs`), 구절 넣기(`quick.rs`), 자료 풀기(`unpack.rs`), 업데이트(`update.rs`, `update_core.rs`) |
| `app/src-tauri/gen/android/` | 안드로이드 프로젝트(Kotlin `MainActivity.kt`) |
| `tools/dvrelease/` | 업데이트 안내문(`latest.json`)을 만들고 서명·검증하는 도구 |
| `tools/` | 개발용 서버, 안드로이드 묶음, 업데이트 설치 파일(NSIS) 스크립트 |
| `.github/workflows/` | macOS 빌드 워크플로 |

## 빌드

필요한 것: Rust, Node.js, (윈도우) MSVC Build Tools, WebView2.

```
cd app
npm install
npx tauri build --no-bundle
```

실행 파일 옆 `data/dvarim.db`(성경 자료)와 `data/user.db`(사용자 자료)를 엽니다. 자료 파일은 이 저장소에 없습니다.

## 업데이트 서명

업데이트 안내문은 ed25519로 서명되며, 앱에는 공개 열쇠만 들어 있습니다(`update.rs`의 `PUBKEY`). 비밀 열쇠는 저장소에 두지 않습니다.

## 라이선스

- 소스 코드: [GNU General Public License v3.0](LICENSE)
- 글꼴은 각자의 라이선스를 따릅니다(`app/ui/fonts/LICENSES.txt`). KoPubWorld 바탕은 KoPub 서체 라이선스, 나머지는 SIL OFL 1.1입니다.
- pdf.js: Apache License 2.0
- 성경 본문, 사전, 주석 자료는 이 저장소에 포함되지 않으며 각 권리자의 저작권을 따릅니다.
