# 화면(app.js)이 부르는 다리(window.DvarimAndroid)의 이름을 그대로 둔다
-keepclassmembers class org.dvarim.bible.MainActivity$Bridge { @android.webkit.JavascriptInterface <methods>; }
-keep class org.dvarim.bible.MainActivity$Bridge
