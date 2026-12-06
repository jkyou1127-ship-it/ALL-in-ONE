# 푸시 알림 발송 스크립트 (GitHub Actions, Blaze 불필요)

Firebase 무료(Spark) 요금제에서는 Cloud Functions(Firestore 변화에 실시간 반응)를 못 쓰므로,
대신 GitHub Actions가 **5분마다** 이 스크립트를 돌려서 "지난 5분 사이에 생긴 일"을 확인하고
FCM으로 직접 알림을 보낸다. FCM 발송 자체는 요금제와 무관하게 무료다.

확인하는 것:
- `competitions.startedAt` - 참가 신청(roster)한 사용자에게 "대회 시작" 알림
- `applications.reviewedAt` - 대회 주최 신청자에게 승인/반려 알림
- `licenseApplications.reviewedAt` - 라이선스 신청자에게 승인/반려 알림
- `competitions/*/teamChat.createdAt` - 주최팀(주최자/공동주최자/스태프, 보낸 사람 제외)에게 새 메시지 알림

## 필요한 설정 (한 번만)

1. **서비스 계정 키 만들기**: Firebase 콘솔 → `all-in-one-bfc59` 프로젝트 → 톱니바퀴(프로젝트 설정)
   → **서비스 계정** 탭 → **새 비공개 키 생성**. JSON 파일이 다운로드됩니다. (Blaze가 아니어도
   생성 가능합니다 - 이 키는 과금과 무관합니다.)
2. **GitHub 저장소 시크릿으로 등록**: 저장소 → Settings → Secrets and variables → Actions →
   New repository secret
   - Name: `FIREBASE_SERVICE_ACCOUNT`
   - Secret: 방금 받은 JSON 파일 내용을 그대로 통째로 붙여넣기

이 두 가지만 하면 `.github/workflows/push-notifications.yml`이 5분마다 자동으로 돈다
(워크플로 탭에서 수동 실행도 가능: `workflow_dispatch`).

## 알아둘 점

- **5분 지연**: Cloud Functions처럼 즉시가 아니라 최대 5분(GitHub 혼잡 시 더 걸릴 수도 있음)
  지연 후 알림이 감. 실시간이 꼭 필요하면 나중에 Blaze로 올리고 Cloud Functions로 바꾸면 됨.
- **첫 실행**: `notifyState/cursor` 문서가 없는 첫 실행에서는 과거 데이터를 몰아서 알리지
  않도록 커서만 "지금"으로 세팅하고 끝남 (정상 동작).
- **메신저(teamChat) 색인 필요할 수 있음**: 처음 메시지 알림을 확인할 때 Firestore가
  "collectionGroup 쿼리에 색인이 필요하다"는 에러를 낼 수 있음. 그러면 GitHub Actions
  로그에 에러 메시지와 함께 색인을 바로 만들 수 있는 링크가 찍히니, 그 링크를 한 번
  열어서 "색인 만들기"를 눌러주면 그 다음부터는 정상 동작함.
- **로컬 테스트**: `FIREBASE_SERVICE_ACCOUNT='<json 내용>' node send-notifications.mjs`
