// 네이티브 안드로이드 앱 전용 업데이트 확인(비트로그와 같은 방식: 자동 감지 + 자동 다운로드).
// 일반 브라우저에는 Capacitor 브리지가 없으므로 조용히 아무 일도 하지 않는다.
//
// 안드로이드는 출처를 알 수 없는 앱 설치 보안 정책 때문에 완전 자동 설치(사용자
// 확인 없이 덮어쓰기)는 불가능하다 - 그래서 "최대한 자동화"는: 새 버전을 발견하면
// 탭 없이 바로 다운로드를 시작하고(배너는 상태 표시용), 다운로드가 끝나면 OS가
// 자체적으로 "다운로드 완료, 눌러서 설치" 알림을 띄운다(그 설치 확인창까지는
// 생략할 수 없음 - OS 보안정책). 같은 버전을 매번 실행할 때마다 다시 받지 않도록
// localStorage에 마지막으로 다운로드를 시작한 versionCode를 기억해둔다.

const VERSION_JSON_URL = "https://jkyou1127-ship-it.github.io/ALL-in-ONE/version.json";
const UPDATE_PROMPTED_KEY = "obdcube-update-prompted-versionCode";

function showUpdateBanner(text) {
  if (document.getElementById("update-banner")) return;
  const bar = document.createElement("div");
  bar.id = "update-banner";
  bar.textContent = text;
  bar.style.cssText =
    "position:fixed;left:0;right:0;top:0;z-index:2000;background:#5b7cff;color:#fff;" +
    "padding:10px 14px;text-align:center;font-size:13px;";
  document.body.appendChild(bar);
}

async function checkForAppUpdate() {
  if (!isNativeApp()) return;
  const AppPlugin = window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  const Browser = window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
  if (!AppPlugin) return;

  try {
    const [info, res] = await Promise.all([
      AppPlugin.getInfo(),
      fetch(VERSION_JSON_URL, { cache: "no-store" }),
    ]);
    if (!res.ok) return;
    const remote = await res.json();
    const android = remote.android;
    if (!android) return;

    const currentBuild = parseInt(info.build, 10) || 0;
    if (android.versionCode <= currentBuild) return;

    showUpdateBanner(`새 버전(${android.versionName})을 다운로드하고 있어요. 받으면 설치 알림을 눌러주세요.`);

    let alreadyPrompted = null;
    try { alreadyPrompted = localStorage.getItem(UPDATE_PROMPTED_KEY); } catch (e) {}
    if (String(android.versionCode) === alreadyPrompted) return;
    try { localStorage.setItem(UPDATE_PROMPTED_KEY, String(android.versionCode)); } catch (e) {}

    if (Browser) await Browser.open({ url: android.url });
    else window.open(android.url, "_blank");
  } catch (err) {
    console.error("업데이트 확인 실패:", err);
  }
}

checkForAppUpdate();
