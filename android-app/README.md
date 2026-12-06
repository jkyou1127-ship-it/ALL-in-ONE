# ALL-in-ONE 안드로이드 앱 (Capacitor)

큐브 타이머 · OBD Cube · License를 묶은 통합 허브(`https://jkyou1127-ship-it.github.io/ALL-in-ONE/`)를
그대로 띄우는 Capacitor 기반 안드로이드 앱입니다. 로그인·대회·라이선스 등 모든 기능은 라이브 웹사이트가
그대로 처리하고(JS SDK로 Firebase Auth/Firestore 호출), 이 프로젝트는 그 위에 "네이티브 앱 껍데기"만
씌워 푸시 알림(FCM) 같은 네이티브 기능을 추가로 쓸 수 있게 해줍니다.

- 패키지명(applicationId): `com.cupompu.allinone`
- 로드하는 주소: `capacitor.config.json`의 `server.url` (지금은 GitHub Pages 라이브 URL)

## 빌드하기 전에 필요한 것

1. **Android SDK + JDK 17+ + Gradle** (Android Studio를 쓰면 전부 같이 설치됨)
2. **`android/app/google-services.json`** — Firebase 콘솔의 `all-in-one-bfc59` 프로젝트에
   패키지명 `com.cupompu.allinone`으로 안드로이드 앱을 추가하고 받은 파일을 그 경로에 놓으세요.
   (git에는 올라가지 않습니다 - `.gitignore`에 포함됨. 이 파일이 없으면 앱은 빌드되지만
   푸시 알림은 등록되지 않습니다.)
3. **서명 키(release 빌드용)** — `android/keystore.properties`를 만들고 아래 형식으로 채우세요
   (이것도 git에 안 올라갑니다):
   ```
   storeFile=../../keystore/allinone-release.keystore
   storePassword=...
   keyAlias=allinone
   keyPassword=...
   ```
   키스토어 파일 자체는 **잃어버리면 절대 복구 불가**하고, 잃어버리면 이후 업데이트를 같은 앱으로
   설치할 수 없게 됩니다. 반드시 git 밖의 안전한 곳에 백업하세요.

## 빌드

```bash
npm install
npx cap sync android
cd android
./gradlew assembleDebug     # 테스트용, 서명 없이 바로 설치 가능
./gradlew assembleRelease   # keystore.properties가 있어야 서명됨
```

결과물: `android/app/build/outputs/apk/debug|release/app-*.apk`

## 푸시 알림 (대회 시작 / 신청 승인 / 메신저)

클라이언트 쪽(`obdcube/public/js/push.js`, `license/public/js/push.js`)은 완료:
로그인하면 앱이 네이티브 환경인지 확인하고, 맞으면 알림 권한을 요청한 뒤 FCM 토큰을 발급받아
`users/{uid}.fcmTokens` 배열에 저장합니다.

**아직 없는 것**: 실제로 "대회가 시작됐어요", "신청이 승인됐어요", "새 메시지가 왔어요" 상황에
저 토큰으로 알림을 **보내주는** 서버 쪽(Cloud Functions)은 별도 작업입니다 - Firebase
Blaze(종량제) 요금제가 필요하고, Firestore 트리거 3종(대회 시작/신청 승인/teamChat 새 메시지)을
작성해 배포해야 합니다.

## 아이콘 바꾸기

`assets/icon.png`(1024x1024, 레거시 폴백용), `assets/icon-foreground.png`,
`assets/icon-background.png`(둘 다 1024x1024, 적응형 아이콘용)를 바꾼 뒤:

```bash
npx capacitor-assets generate --android
```
