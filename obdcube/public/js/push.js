// 푸시 알림 (네이티브 안드로이드 앱 전용). 일반 브라우저에는 Capacitor 브리지가 없으므로
// 모든 함수가 조용히 아무 일도 하지 않는다 - 웹에서는 영향 없음.
// 로그인 시 FCM 토큰을 발급받아 Firestore(users/{uid}.fcmTokens)에 저장해두면,
// 서버(Cloud Functions)가 대회 시작/신청 승인/메신저 새 메시지 때 그 토큰으로 알림을 보낸다.

function isNativeApp() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

function getPushPlugin() {
  return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PushNotifications;
}

async function registerPushToken() {
  if (!isNativeApp() || !AppState.user) return;
  const PushNotifications = getPushPlugin();
  if (!PushNotifications) return;

  try {
    const current = await PushNotifications.checkPermissions();
    let granted = current.receive === "granted";
    if (!granted) {
      const requested = await PushNotifications.requestPermissions();
      granted = requested.receive === "granted";
    }
    if (!granted) return;
    await PushNotifications.register();
  } catch (err) {
    console.error("푸시 알림 권한/등록 실패:", err);
  }
}

function initPushNotificationListeners() {
  if (!isNativeApp()) return;
  const PushNotifications = getPushPlugin();
  if (!PushNotifications) return;

  PushNotifications.addListener("registration", async (token) => {
    try {
      if (!AppState.user || !token || !token.value) return;
      await db.collection("users").doc(AppState.user.uid).set({
        fcmTokens: firebase.firestore.FieldValue.arrayUnion(token.value)
      }, { merge: true });
    } catch (err) {
      console.error("FCM 토큰 저장 실패:", err);
    }
  });

  PushNotifications.addListener("registrationError", (err) => {
    console.error("FCM 등록 실패:", err);
  });

  // 앱이 켜져 있는 동안(포그라운드) 수신한 알림은 OS 알림센터 대신 토스트로 보여준다.
  PushNotifications.addListener("pushNotificationReceived", (notification) => {
    const title = notification.title || (notification.data && notification.data.title);
    const body = notification.body || (notification.data && notification.data.body);
    const text = [title, body].filter(Boolean).join(" - ");
    if (text) showToast(text, "success");
  });

  // 알림을 탭해서 앱을 열었을 때 - data.nav(필요하면 data.compId)로 해당 화면으로 이동.
  PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
    const data = (action.notification && action.notification.data) || {};
    if (!data.nav) return;
    onNavigate(data.nav)
      .then(() => {
        if (data.compId && typeof openCompetitionDetail === "function") {
          return openCompetitionDetail(data.compId);
        }
      })
      .catch(() => {});
  });
}

initPushNotificationListeners();
