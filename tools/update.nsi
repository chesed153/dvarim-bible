; 드바림 성경 업데이트 파일: 이미 설치된 드바림 성경의 실행 파일과 관주 자료만 바꾼다. 성경 데이터(1.5GB)와 내 기록은 그대로 둔다.
; 만들기: makensis /DVER=1.2.0 /DEXE=<dvarim.exe> /DXREF=<xref.db> /DICON=<icon.ico> /DOUT=<결과.exe> update.nsi
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"

Name "드바림 성경 ${VER} 업데이트"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\드바림 성경"
BrandingText "드바림 성경"
!define MUI_ICON "${ICON}"
!define MUI_WELCOMEPAGE_TITLE "드바림 성경을 ${VER} 판으로 바꿉니다"
!define MUI_WELCOMEPAGE_TEXT "이미 설치된 드바림 성경에 새 기능만 더합니다.$\r$\n$\r$\n· 절마다 관주 보기$\r$\n· 어디서나 구절 넣기 (창 1:1 을 쓰고 Ctrl+Enter)$\r$\n· 여러 성경을 나란히 보는 분할 보기$\r$\n$\r$\n북마크, 형광펜, 읽기표, 연구기록은 그대로 남습니다.$\r$\n$\r$\n드바림 성경이 켜져 있으면 닫은 뒤 [다음]을 눌러 주세요."
!define MUI_FINISHPAGE_TITLE "업데이트를 마쳤습니다"
!define MUI_FINISHPAGE_TEXT "드바림 성경 ${VER} 판이 준비되었습니다."
!define MUI_FINISHPAGE_RUN "$INSTDIR\dvarim.exe"
!define MUI_FINISHPAGE_RUN_TEXT "드바림 성경 열기"
!define MUI_DIRECTORYPAGE_TEXT_TOP "드바림 성경이 설치된 폴더를 찾지 못했습니다. 설치된 폴더(dvarim.exe가 있는 곳)를 골라 주세요."

!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipDirIfFound
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckDir
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "Korean"

Function .onInit
  ReadRegStr $0 HKCU "Software\dvarim\드바림 성경" ""
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\dvarim.exe"
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function SkipDirIfFound
  ${If} ${FileExists} "$INSTDIR\dvarim.exe"
  ${AndIf} ${FileExists} "$INSTDIR\data\dvarim.db"
    Abort
  ${EndIf}
FunctionEnd

Function CheckDir
  ${IfNot} ${FileExists} "$INSTDIR\dvarim.exe"
    MessageBox MB_ICONEXCLAMATION "이 폴더에는 드바림 성경(dvarim.exe)이 없습니다. 드바림 성경을 먼저 설치했는지 확인해 주세요."
    Abort
  ${EndIf}
  ${IfNot} ${FileExists} "$INSTDIR\data\dvarim.db"
    MessageBox MB_ICONEXCLAMATION "이 폴더에는 성경 데이터(data\dvarim.db)가 없습니다. 드바림 성경이 설치된 폴더를 골라 주세요."
    Abort
  ${EndIf}
FunctionEnd

Section
  ; 켜져 있으면 닫는다: 먼저 점잖게, 남아 있으면 끝낸다
  nsExec::Exec 'taskkill /IM dvarim.exe'
  Sleep 1500
  nsExec::Exec 'taskkill /F /IM dvarim.exe'
  Sleep 500
  SetOverwrite on
  ; 바꾸기 전 실행 파일을 한 벌 남겨 둔다
  CopyFiles /SILENT "$INSTDIR\dvarim.exe" "$INSTDIR\dvarim.이전판.exe"
  SetOutPath "$INSTDIR"
  ClearErrors
  File "/oname=dvarim.exe" "${EXE}"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "실행 파일을 바꾸지 못했습니다. 드바림 성경을 닫고 다시 실행해 주세요."
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR\data"
  File "/oname=xref.db" "${XREF}"
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\드바림 성경" "DisplayName"
  ${If} $0 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\드바림 성경" "DisplayVersion" "${VER}"
  ${EndIf}
SectionEnd
