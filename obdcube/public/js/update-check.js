// 네이티브 안드로이드 앱 전용 업데이트 확인(비트로그와 같은 방식: 자동 감지 + 다운로드 안내).
// 일반 브라우저에는 Capacitor 브리지가 없으므로 조용히 아무 일도 하지 않는다.
// version.json을 확인해서 설치된 버전보다 새 버전이 있으면 화면 위에 배너를 띄우고,
// 누르면 다운로드 페이지(APK)를 외부 브라우저로 연다.

const VERSION_JSON_URL = "https://jkyou1127-ship-it.github.io/ALL-in-ONE/version.json";

function showUpdateBanner(text, onClick) {
  if (document.getElementById("update-banner")) return;
  const bar = document.createElement("div");
  bar.id = "update-banner";
  bar.textContent = `${text} (눌러서 다운로드)`;
  bar.style.cssText =
    "position:fixed;left:0;right:0;top:0;z-index:2000;background:#5b7cff;color:#fff;" +
    "padding:10px 14px;text-align:center;font-size:13px;cursor:pointer;";
  bar.addEventListener("click", onClick);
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

    showUpdateBanner(`새 버전(${android.versionName})이 있습니다`, async () => {
      if (Browser) await Browser.open({ url: android.url });
      else window.open(android.url, "_blank");
    });
  } catch (err) {
    console.error("업데이트 확인 실패:", err);
  }
}

checkForAppUpdate();
