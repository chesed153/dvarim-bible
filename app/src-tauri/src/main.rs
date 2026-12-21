// 드바림 성경(데스크톱): 앱 본체는 lib.rs의 run(). 안드로이드는 같은 run()을 mobile_entry_point로 부른다.
// 윈도우 릴리스 빌드에서 콘솔 창이 뜨지 않게 한다
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    dvarim_lib::run();
}
