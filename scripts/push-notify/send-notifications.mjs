// GitHub Actions에서 5분마다 실행되는 푸시 알림 스크립트. Firebase Admin SDK는 Firestore
// 보안 규칙을 완전히 무시하고(서버 전용 권한) 전체 DB에 접근하므로, Cloud Functions(Blaze
// 전용) 없이도 "Firestore를 확인해서 알림을 보낸다"를 GitHub Actions 쪽에서 그대로 할 수 있다.
//
// 확인하는 것 세 가지:
//   1. competitions.startedAt   - 참가 신청한 사용자에게 "대회가 시작됐어요"
//   2. applications.reviewedAt / licenseApplications.reviewedAt - 신청자에게 "승인/반려됐어요"
//   3. competitions/*/teamChat.createdAt (collectionGroup) - 주최팀(주최자/공동주최자/스태프,
//      보낸 사람 본인 제외)에게 "새 메시지가 왔어요"
//
// 마지막으로 확인한 시각은 notifyState/cursor 문서에 저장해두고, 그 이후 것만 처리한다.
// 이 문서가 없는 첫 실행(부트스트랩)에서는 과거 전체를 몰아서 알리지 않도록 지금 시각으로만
// 커서를 세팅하고 끝낸다.

import admin from "firebase-admin";

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) {
  console.error("FIREBASE_SERVICE_ACCOUNT 환경변수(서비스 계정 JSON)가 없습니다.");
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(raw)),
});

const db = admin.firestore();
const messaging = admin.messaging();
const Timestamp = admin.firestore.Timestamp;

const CURSOR_REF = db.collection("notifyState").doc("cursor");

async function getCursor() {
  const snap = await CURSOR_REF.get();
  return snap.exists ? snap.data() : null;
}

async function sendToUser(uid, notification, data) {
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) return;
  const tokens = userSnap.data().fcmTokens;
  if (!Array.isArray(tokens) || tokens.length === 0) return;

  const res = await messaging.sendEachForMulticast({
    tokens,
    notification,
    data,
    android: { priority: "high" },
  });

  const deadTokens = [];
  res.responses.forEach((r, i) => {
    if (!r.success) {
      const code = r.error && r.error.code;
      if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-argument") {
        deadTokens.push(tokens[i]);
      } else {
        console.error(`FCM 전송 실패 (${uid}):`, code, r.error && r.error.message);
      }
    }
  });
  if (deadTokens.length > 0) {
    await db.collection("users").doc(uid).update({
      fcmTokens: admin.firestore.FieldValue.arrayRemove(...deadTokens),
    });
  }
}

async function checkCompetitionStarts(since, now) {
  const snap = await db.collection("competitions")
    .where("startedAt", ">", since)
    .where("startedAt", "<=", now)
    .get();

  for (const doc of snap.docs) {
    const comp = doc.data();
    const eventsSnap = await doc.ref.collection("events").get();
    const uids = new Set();
    for (const ev of eventsSnap.docs) {
      const rosterSnap = await ev.ref.collection("roster").get();
      rosterSnap.docs.forEach(r => uids.add(r.id));
    }
    for (const uid of uids) {
      await sendToUser(
        uid,
        { title: "대회가 시작됐어요", body: `"${comp.title}" 대회가 시작됐습니다. 지금 참여해보세요!` },
        { nav: "competitions", compId: doc.id }
      ).catch(err => console.error("대회 시작 알림 실패:", doc.id, uid, err.message));
    }
  }
  return snap.size;
}

async function checkApplicationReviews(collectionName, { nav, label }, since, now) {
  const snap = await db.collection(collectionName)
    .where("reviewedAt", ">", since)
    .where("reviewedAt", "<=", now)
    .get();

  for (const doc of snap.docs) {
    const app = doc.data();
    if (app.status !== "approved" && app.status !== "rejected") continue;
    const approved = app.status === "approved";
    const title = approved ? `${label} 승인됨` : `${label} 반려됨`;
    const body = approved
      ? `"${app.title || app.itemName || label}" 신청이 승인됐습니다.`
      : `"${app.title || app.itemName || label}" 신청이 반려됐습니다.${app.rejectReason ? ` (${app.rejectReason})` : ""}`;
    await sendToUser(app.applicantUid, { title, body }, { nav }).catch(
      err => console.error(`${label} 알림 실패:`, doc.id, err.message)
    );
  }
  return snap.size;
}

async function checkMessengerMessages(since, now) {
  let snap;
  try {
    snap = await db.collectionGroup("teamChat")
      .where("createdAt", ">", since)
      .where("createdAt", "<=", now)
      .get();
  } catch (err) {
    if (err.message && err.message.includes("requires an index")) {
      console.error("teamChat collectionGroup 쿼리에 색인이 필요합니다. 아래 링크를 한 번 열어서 만들어주세요:");
      console.error(err.message);
      return 0;
    }
    throw err;
  }

  for (const doc of snap.docs) {
    const msg = doc.data();
    const compRef = doc.ref.parent.parent; // competitions/{compId}
    const compSnap = await compRef.get();
    if (!compSnap.exists) continue;
    const comp = compSnap.data();
    const recipients = new Set([
      comp.organizerUid,
      ...(comp.coOrganizerUids || []),
      ...(comp.staffUids || []),
    ].filter(Boolean));
    recipients.delete(msg.senderUid);

    for (const uid of recipients) {
      await sendToUser(
        uid,
        { title: `${comp.title} - 새 메시지`, body: `${msg.senderNickname}: ${msg.text}` },
        { nav: "messenger", compId: compRef.id }
      ).catch(err => console.error("메신저 알림 실패:", doc.id, uid, err.message));
    }
  }
  return snap.size;
}

async function main() {
  const now = Timestamp.now();
  const cursor = await getCursor();

  if (!cursor) {
    console.log("첫 실행 - 과거 이벤트는 건너뛰고 커서만 지금 시각으로 세팅합니다.");
    await CURSOR_REF.set({
      competitionStart: now,
      applicationReview: now,
      licenseReview: now,
      messenger: now,
    });
    return;
  }

  const [compCount, appCount, licCount, msgCount] = await Promise.all([
    checkCompetitionStarts(cursor.competitionStart, now),
    checkApplicationReviews("applications", { nav: "mypage", label: "대회 주최 신청" }, cursor.applicationReview, now),
    checkApplicationReviews("licenseApplications", { nav: "", label: "라이선스 신청" }, cursor.licenseReview, now),
    checkMessengerMessages(cursor.messenger, now),
  ]);

  await CURSOR_REF.set({
    competitionStart: now,
    applicationReview: now,
    licenseReview: now,
    messenger: now,
  });

  console.log(`처리 완료 - 대회 시작 ${compCount}건, 대회 신청 심사 ${appCount}건, 라이선스 신청 심사 ${licCount}건, 메신저 메시지 ${msgCount}건`);
}

main().catch(err => {
  console.error("실패:", err);
  process.exit(1);
});
