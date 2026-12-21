# 안드로이드 빌드 도구 다시 받기: JDK 17, Android SDK(명령줄 도구·플랫폼·빌드 도구), NDK, 가상 기기. 모두 C:\Users\User\android-dev 안에만 둔다.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$R = 'C:\Users\User\android-dev'; $dl = "$R\dl"; New-Item -ItemType Directory -Force $dl | Out-Null
function Say($m) { "{0:HH:mm:ss} {1}" -f (Get-Date), $m }
if (-not (Test-Path "$R\jdk\bin\java.exe")) {
  Say 'JDK 17 받는 중'
  curl.exe -sSfL -o "$dl\jdk.zip" 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse'
  if (Test-Path "$R\jdk-x") { Remove-Item -Recurse -Force "$R\jdk-x" }; New-Item -ItemType Directory "$R\jdk-x" | Out-Null
  tar.exe -xf "$dl\jdk.zip" -C "$R\jdk-x"
  Move-Item (Get-ChildItem "$R\jdk-x" -Directory | Select-Object -First 1).FullName "$R\jdk"; Remove-Item -Recurse -Force "$R\jdk-x"
}
$env:JAVA_HOME = "$R\jdk"; $env:ANDROID_HOME = "$R\sdk"; $env:ANDROID_SDK_ROOT = "$R\sdk"; $env:ANDROID_AVD_HOME = "$R\avd"
& "$R\jdk\bin\java.exe" -version 2>&1 | Select-Object -First 1
$sm = "$R\sdk\cmdline-tools\latest\bin\sdkmanager.bat"
if (-not (Test-Path $sm)) {
  Say '명령줄 도구 받는 중'
  curl.exe -sSfL -o "$dl\clt.zip" 'https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip'
  New-Item -ItemType Directory -Force "$R\sdk\cmdline-tools" | Out-Null
  tar.exe -xf "$dl\clt.zip" -C "$R\sdk\cmdline-tools"
  Move-Item "$R\sdk\cmdline-tools\cmdline-tools" "$R\sdk\cmdline-tools\latest"
}
Say '약관 동의'
$ErrorActionPreference = 'Continue'
(1..40 | ForEach-Object { 'y' }) | & $sm --licenses 2>&1 | Select-Object -Last 2
foreach ($p in $args) { Say "설치: $p"; & $sm $p 2>&1 | Where-Object { $_ -notmatch '^\s*\[' } | Select-Object -Last 3 }
Say '끝'; & $sm --list_installed 2>&1 | Select-Object -Last 14
