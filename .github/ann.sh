#!/bin/bash
# 명령을 돌리고, 실패하면 끝부분을 오류 표시(annotation)로 남긴다. 로그인하지 않아도 무엇이 틀렸는지 읽을 수 있게.
"$@" 2>&1 | tee /tmp/step.log
rc=${PIPESTATUS[0]}
if [ "$rc" -ne 0 ]; then
  msg=$(sed $'s/\x1b\\[[0-9;]*m//g' /tmp/step.log | grep -Ev '^ *(Compiling|Downloaded|Downloading|Checking|Fresh) ' | tail -n 70 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0}')
  echo "::error title=실패: $1 $2 $3::$msg"
fi
exit "$rc"
