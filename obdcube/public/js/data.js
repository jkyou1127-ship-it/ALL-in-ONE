// Firestore 데이터 접근 헬퍼: 대회 주최 신청 / 대회 / 종목 / 스크램블

// WCA ID(예: 2015DOEJ01 = 가입연도 + 이름 4자 + 2자리 일련번호)를 본떠 만든
// OBD ID. 가입 시 한 번 발급되며 이후 바뀌지 않는다. 같은 연도·이름 앞 4글자
// 조합이 겹치면 obdIdCounters/{prefix} 트랜잭션으로 뒤 번호만 증가시켜 구분한다.
async function generateObdId(nickname) {
  const year = new Date().getFullYear();
  const nameCode = String(nickname || "").replace(/\s/g, "").slice(0, 4).toUpperCase().padEnd(4, "X");
  const prefix = `${year}${nameCode}`;
  const counterRef = db.collection("obdIdCounters").doc(prefix);
  const seq = await db.runTransaction(async (tx) => {
    const doc = await tx.get(counterRef);
    const next = (doc.exists ? doc.data().count : 0) + 1;
    tx.set(counterRef, { count: next });
    return next;
  });
  return `${prefix}${String(seq).padStart(2, "0")}`;
}

async function submitApplication({ title, description, date, endDate, events, competitionType }) {
  return db.collection("applications").add({
    applicantUid: AppState.user.uid,
    applicantNickname: AppState.profile.nickname,
    title,
    description: description || "",
    proposedDate: date,
    proposedEndDate: endDate || date,
    events: events || [],
    competitionType: competitionType || "일반",
    status: "pending",
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function fetchMyApplications() {
  const snap = await db.collection("applications")
    .where("applicantUid", "==", AppState.user.uid)
    .get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  return list;
}

async function cancelApplication(appId) {
  await db.collection("applications").doc(appId).update({ status: "cancelled" });
}

async function deleteApplication(appId) {
  await db.collection("applications").doc(appId).delete();
}

async function fetchPendingApplications() {
  const snap = await db.collection("applications").where("status", "==", "pending").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
  return list;
}

async function fetchReviewedApplications() {
  const snap = await db.collection("applications").where("status", "in", ["approved", "rejected"]).get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.reviewedAt?.seconds || 0) - (a.reviewedAt?.seconds || 0));
  return list;
}

async function approveApplication(app) {
  const batch = db.batch();
  const appRef = db.collection("applications").doc(app.id);
  batch.update(appRef, {
    status: "approved",
    reviewedAt: firebase.firestore.FieldValue.serverTimestamp(),
    reviewedByNickname: AppState.profile.nickname
  });
  const compRef = db.collection("competitions").doc(app.id);
  batch.set(compRef, {
    title: app.title,
    description: app.description || "",
    startDate: app.proposedDate,
    endDate: app.proposedEndDate || app.proposedDate,
    organizerUid: app.applicantUid,
    organizerNickname: app.applicantNickname,
    coOrganizerUids: [],
    staffUids: [],
    applicationId: app.id,
    status: "active",
    participationClosed: false,
    participationStarted: false,
    started: false,
    competitionType: app.competitionType || "일반",
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  (app.events || []).forEach(eventName => {
    const eventRef = compRef.collection("events").doc();
    batch.set(eventRef, {
      name: eventName,
      format: "ao5",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  });
  await batch.commit();
}

// 관리자 전용: 신청/승인 절차 없이 대회를 바로 개최한다(관리자 본인이 주최자가 됨).
async function hostCompetitionDirectly({ title, description, date, endDate, events, competitionType }) {
  const batch = db.batch();
  const compRef = db.collection("competitions").doc();
  batch.set(compRef, {
    title,
    description: description || "",
    startDate: date,
    endDate: endDate || date,
    organizerUid: AppState.user.uid,
    organizerNickname: AppState.profile.nickname,
    coOrganizerUids: [],
    staffUids: [],
    status: "active",
    participationClosed: false,
    participationStarted: false,
    started: false,
    competitionType: competitionType || "일반",
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  (events || []).forEach(eventName => {
    const eventRef = compRef.collection("events").doc();
    batch.set(eventRef, {
      name: eventName,
      format: "ao5",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  });
  await batch.commit();
  return compRef;
}

async function rejectApplication(app, reason) {
  await db.collection("applications").doc(app.id).update({
    status: "rejected",
    reviewedAt: firebase.firestore.FieldValue.serverTimestamp(),
    reviewedByNickname: AppState.profile.nickname,
    rejectReason: reason || ""
  });
}

async function fetchCompetitions() {
  const snap = await db.collection("competitions").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  return list;
}

// 챔피언전 참가 신청 시 "이전 대회 기록"을 직접 타이핑하지 않고 OBD에 이미
// 등록된 본인의 과거(종료된) 대회 결과에서 골라 쓸 수 있게 한다 - 입상 내역
// 페이지와 같은 방식(전 대회를 돌며 종목·참가자를 훑는다)으로 구한다.
// 집계 비용이 있어 호출하는 쪽에서 꼭 필요할 때만 불러야 한다.
async function fetchMyCompetitionHistory(uid) {
  const comps = (await fetchCompetitions()).filter(c => c.status === "ended");
  const history = [];
  for (const comp of comps) {
    const events = await fetchEvents(comp.id);
    for (const ev of events) {
      const format = normalizeFormat(ev.format);
      if (format === "champion") continue; // 챔피언전은 평균/순위 개념이 없음
      const participants = await fetchParticipants(comp.id, ev.id);
      const mine = participants.find(p => p.uid === uid);
      if (!mine) continue;
      const finalRound = effectiveFinalRound(ev);
      const placements = computeAutoPlacements(participants, format, finalRound);
      const myPlacement = placements.find(pl => pl.p.id === mine.id);
      if (!myPlacement || myPlacement.average === Infinity) continue;
      history.push({
        label: `${comp.title} ${canonicalEventName(ev.name)} (${formatLabel(format)} ${formatSecondsToTime(myPlacement.average)}${myPlacement.rank != null ? ", " + myPlacement.rank + "위" : ""})`,
        startDate: comp.startDate || ""
      });
    }
  }
  history.sort((a, b) => b.startDate.localeCompare(a.startDate));
  return history;
}

async function fetchMyCompetitions() {
  const [ownSnap, coSnap] = await Promise.all([
    db.collection("competitions").where("organizerUid", "==", AppState.user.uid).get(),
    db.collection("competitions").where("coOrganizerUids", "array-contains", AppState.user.uid).get()
  ]);
  const map = new Map();
  ownSnap.forEach(doc => map.set(doc.id, { id: doc.id, ...doc.data() }));
  coSnap.forEach(doc => map.set(doc.id, { id: doc.id, ...doc.data() }));
  return Array.from(map.values());
}

// 메신저 목록용: 주최자·공동 주최자·스태프로 참여 중인(=주최팀 대화방 접근 권한이 있는) 대회
async function fetchMyTeamChatCompetitions() {
  const [ownSnap, coSnap, staffSnap] = await Promise.all([
    db.collection("competitions").where("organizerUid", "==", AppState.user.uid).get(),
    db.collection("competitions").where("coOrganizerUids", "array-contains", AppState.user.uid).get(),
    db.collection("competitions").where("staffUids", "array-contains", AppState.user.uid).get()
  ]);
  const map = new Map();
  ownSnap.forEach(doc => map.set(doc.id, { id: doc.id, ...doc.data() }));
  coSnap.forEach(doc => map.set(doc.id, { id: doc.id, ...doc.data() }));
  staffSnap.forEach(doc => map.set(doc.id, { id: doc.id, ...doc.data() }));
  return Array.from(map.values());
}

async function addCoOrganizer(compId, uid) {
  await db.collection("competitions").doc(compId).update({
    coOrganizerUids: firebase.firestore.FieldValue.arrayUnion(uid)
  });
}

async function removeCoOrganizer(compId, uid) {
  await db.collection("competitions").doc(compId).update({
    coOrganizerUids: firebase.firestore.FieldValue.arrayRemove(uid)
  });
}

// 스태프: 종목·스크램블 관리는 가능하지만 대회 시작/종료·공동주최자·참가자
// 기록/순위 관리 권한은 없는 보조 역할 (주최자만 추가/제거 가능)
async function addStaff(compId, uid) {
  await db.collection("competitions").doc(compId).update({
    staffUids: firebase.firestore.FieldValue.arrayUnion(uid)
  });
}

async function removeStaff(compId, uid) {
  await db.collection("competitions").doc(compId).update({
    staffUids: firebase.firestore.FieldValue.arrayRemove(uid)
  });
}

// 대회별 주최팀(주최자·공동 주최자·스태프) 전용 대화방. 참가자는 볼 수 없다.
async function sendTeamChatMessage(compId, text) {
  await db.collection("competitions").doc(compId).collection("teamChat").add({
    senderUid: AppState.user.uid,
    senderNickname: AppState.profile.nickname,
    text,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

function watchTeamChat(compId, onNext, onError) {
  return db.collection("competitions").doc(compId).collection("teamChat")
    .orderBy("createdAt", "asc")
    .onSnapshot(onNext, onError);
}

async function deleteTeamChatMessage(compId, messageId) {
  await db.collection("competitions").doc(compId).collection("teamChat").doc(messageId).delete();
}

// 대회별 공지: 주최자·공동 주최자·스태프 누구나 설정 가능, 대회 상세 화면에서 누구나 열람 가능
async function fetchCompetitionAnnouncement(compId) {
  const doc = await db.collection("competitions").doc(compId).collection("announcement").doc("current").get();
  return doc.exists ? doc.data() : null;
}

async function setCompetitionAnnouncement(compId, text) {
  const ref = db.collection("competitions").doc(compId).collection("announcement").doc("current");
  if (!text) {
    await ref.delete();
    return;
  }
  await ref.set({
    text,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    updatedByNickname: AppState.profile.nickname
  });
}

// 대회 일정 - 시간/내용 순서대로 나열한다(order로 정렬)
async function fetchSchedule(compId) {
  const snap = await db.collection("competitions").doc(compId).collection("schedule").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (a.order || 0) - (b.order || 0));
  return list;
}

async function addScheduleItem(compId, time, title) {
  const ref = db.collection("competitions").doc(compId).collection("schedule");
  const existing = await ref.get();
  return ref.add({
    time,
    title,
    order: existing.size + 1,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function deleteScheduleItem(compId, itemId) {
  await db.collection("competitions").doc(compId).collection("schedule").doc(itemId).delete();
}

// 참가자 피드백 - 주최자/공동 주최자만 열람 가능(firestore.rules에서 강제)
async function submitFeedback(compId, text) {
  await db.collection("competitions").doc(compId).collection("feedback").add({
    text,
    authorUid: AppState.user.uid,
    authorNickname: AppState.profile.nickname,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function fetchFeedback(compId) {
  const snap = await db.collection("competitions").doc(compId).collection("feedback").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  return list;
}

async function deleteFeedback(compId, feedbackId) {
  await db.collection("competitions").doc(compId).collection("feedback").doc(feedbackId).delete();
}

// 앱(OBD Cube) 자체에 대한 피드백 - sycovy0706@naver.com 계정만 열람 가능(firestore.rules에서 강제)
async function submitAppFeedback(text) {
  await db.collection("appFeedback").add({
    text,
    authorUid: AppState.user.uid,
    authorNickname: AppState.profile.nickname,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function fetchAppFeedback() {
  const snap = await db.collection("appFeedback").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  return list;
}

async function deleteAppFeedback(feedbackId) {
  await db.collection("appFeedback").doc(feedbackId).delete();
}

// 전체 공지: 관리자만 설정 가능, 모든 로그인 사용자에게 화면 상단에 표시됨.
// 최대 2개까지 동시에 띄울 수 있어 slot(1|2)으로 구분한다 - slot 1은 기존
// globalAnnouncement 문서를 그대로 쓰고(기존 공지 유지), slot 2만 새 문서.
function globalAnnouncementDocId(slot) {
  return slot === 2 ? "globalAnnouncement2" : "globalAnnouncement";
}

async function fetchGlobalAnnouncement(slot) {
  const doc = await db.collection("settings").doc(globalAnnouncementDocId(slot)).get();
  return doc.exists ? doc.data() : null;
}

async function setGlobalAnnouncement(text, slot) {
  const ref = db.collection("settings").doc(globalAnnouncementDocId(slot));
  if (!text) {
    await ref.delete();
    return;
  }
  await ref.set({
    text,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    updatedByNickname: AppState.profile.nickname
  });
}

async function fetchCompetition(compId) {
  const doc = await db.collection("competitions").doc(compId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}

async function updateCompetitionDates(compId, startDate, endDate) {
  await db.collection("competitions").doc(compId).update({
    startDate,
    endDate: endDate || startDate
  });
}

async function startCompetition(compId) {
  await db.collection("competitions").doc(compId).update({
    started: true,
    startedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

// 종목이 대회의 몇 일차에 진행되는지 지정한다 (다일차 대회에서만 의미가 있음).
async function setEventDay(compId, eventId, dayNumber) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId).update({ dayNumber });
}

// 대회 전체를 종료하지 않고도, 결선이 끝난 종목만 골라 입상 내역/상장 발급을
// 먼저 열어준다 (같은 날짜에 배정된 종목이라도 아직 안 끝난 게 있을 수 있음).
async function endCompetitionDayEvents(compId, eventIds) {
  if (!eventIds || eventIds.length === 0) return;
  await db.collection("competitions").doc(compId).update({
    endedEventIds: firebase.firestore.FieldValue.arrayUnion(...eventIds)
  });
}

// 한 대회의 매신저(팀 대화방) 메시지를 전부 삭제한다. Firestore 배치 한도(500)를
// 넘는 경우를 대비해 400개씩 나눠서 지운다. 삭제한 메시지 수를 반환한다.
async function deleteTeamChatMessages(compId) {
  const chatSnap = await db.collection("competitions").doc(compId).collection("teamChat").get();
  const docs = chatSnap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
    await batch.commit();
  }
  return docs.length;
}

async function endCompetition(compId) {
  await db.collection("competitions").doc(compId).update({
    status: "ended",
    endedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  // 대회가 끝나면 주최팀 대화방 내용은 더 이상 필요 없으므로 함께 삭제한다.
  await deleteTeamChatMessages(compId);
}

async function closeParticipation(compId) {
  await db.collection("competitions").doc(compId).update({
    participationClosed: true,
    participationClosedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function startParticipation(compId) {
  await db.collection("competitions").doc(compId).update({
    participationStarted: true,
    participationStartedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

// 종목·스크램블 추가와 참가 신청만 막는다. 대회 종료(endCompetition)와 달리
// 기록 등록/수정은 계속 가능하다.
async function closeEventAdditions(compId) {
  await db.collection("competitions").doc(compId).update({
    eventsClosed: true,
    participationClosed: true,
    eventsClosedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

// 종목추가 종료를 번복하고 종목·스크램블 추가를 다시 열어준다.
async function reopenEventAdditions(compId) {
  await db.collection("competitions").doc(compId).update({
    eventsClosed: false
  });
}

// Firestore는 문서를 지워도 하위 컬렉션을 자동으로 지우지 않으므로, 종목(및 그 안의
// 스크램블/참가자/명단)과 대회 직속 하위 컬렉션들을 먼저 전부 지운 뒤 대회 문서
// 자체와 연결된 주최 신청 기록(같은 id)을 지운다.
async function deleteCompetition(compId) {
  const compRef = db.collection("competitions").doc(compId);

  const eventsSnap = await compRef.collection("events").get();
  await Promise.all(eventsSnap.docs.map(async eventDoc => {
    const [scramblesSnap, participantsSnap, rosterSnap, titleMatchesSnap] = await Promise.all([
      eventDoc.ref.collection("scrambles").get(),
      eventDoc.ref.collection("participants").get(),
      eventDoc.ref.collection("roster").get(),
      eventDoc.ref.collection("titleMatches").get()
    ]);
    await Promise.all([
      ...scramblesSnap.docs.map(d => d.ref.delete()),
      ...participantsSnap.docs.map(d => d.ref.delete()),
      ...rosterSnap.docs.map(d => d.ref.delete()),
      ...titleMatchesSnap.docs.map(d => d.ref.delete())
    ]);
    await eventDoc.ref.delete();
  }));

  await Promise.all(["eventRequests", "teamChat", "announcement", "schedule", "feedback"].map(async name => {
    const snap = await compRef.collection(name).get();
    await Promise.all(snap.docs.map(d => d.ref.delete()));
  }));

  const batch = db.batch();
  batch.delete(compRef);
  batch.delete(db.collection("applications").doc(compId));
  await batch.commit();
}

async function fetchEvents(compId) {
  const snap = await db.collection("competitions").doc(compId).collection("events").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  return list;
}

async function addEvent(compId, name, format) {
  return db.collection("competitions").doc(compId).collection("events").add({
    name,
    format: normalizeFormat(format),
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function deleteEvent(compId, eventId) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId).delete();
}

async function updateEventFormat(compId, eventId, format) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .update({ format: normalizeFormat(format) });
}

// 종목 추가 신청: 참가자 등 누구나 이 대회에 새 종목을 추가해달라고 요청 가능,
// 주최자/관리자가 승인하면 실제 종목으로 생성됨.
async function requestNewEvent(compId, name, format) {
  return db.collection("competitions").doc(compId).collection("eventRequests").add({
    requesterUid: AppState.user.uid,
    requesterNickname: AppState.profile.nickname,
    name,
    format: normalizeFormat(format),
    status: "pending",
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function fetchEventRequests(compId) {
  const snap = await db.collection("competitions").doc(compId).collection("eventRequests").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
  return list;
}

async function approveEventRequest(compId, req) {
  const batch = db.batch();
  const reqRef = db.collection("competitions").doc(compId).collection("eventRequests").doc(req.id);
  batch.update(reqRef, { status: "approved" });
  const eventRef = db.collection("competitions").doc(compId).collection("events").doc();
  batch.set(eventRef, {
    name: req.name,
    format: normalizeFormat(req.format),
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  await batch.commit();
}

async function rejectEventRequest(compId, requestId) {
  await db.collection("competitions").doc(compId).collection("eventRequests").doc(requestId).update({ status: "rejected" });
}

async function cancelEventRequest(compId, requestId) {
  await db.collection("competitions").doc(compId).collection("eventRequests").doc(requestId).delete();
}

// onlyPublic=true일 때는 쿼리 자체에 isPublic 조건을 걸어야 한다.
// 그렇지 않으면(비주최자가 필터 없이 전체를 조회하면) 비공개 스크램블이 하나라도
// 섞여 있는 순간 Firestore 보안 규칙상 "list" 요청 전체가 거부되어 버린다.
async function fetchScrambles(compId, eventId, onlyPublic) {
  let ref = db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("scrambles");
  if (onlyPublic) ref = ref.where("isPublic", "==", true);
  const snap = await ref.get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (a.round - b.round) || (a.index - b.index));
  return list;
}

// 스크램블을 등록하면서, 해당 종목의 "마지막으로 등록된 라운드"(maxScrambleRound)도
// 함께 갱신한다. 이 값은 입상 내역에서 결승 라운드를 자동으로 판단하는 기준이 된다
// (주최자가 결승 라운드를 직접 지정하지 않았을 때의 기본값).
async function addScramble(compId, eventId, { round, index, scramble }) {
  const eventRef = db.collection("competitions").doc(compId).collection("events").doc(eventId);
  const scrambleRef = eventRef.collection("scrambles").doc();
  const eventSnap = await eventRef.get();
  const currentMax = (eventSnap.exists && eventSnap.data().maxScrambleRound) || 0;

  const batch = db.batch();
  batch.set(scrambleRef, {
    round,
    index,
    scramble,
    isPublic: false,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  if (round > currentMax) {
    batch.update(eventRef, { maxScrambleRound: round });
  }
  await batch.commit();
  return scrambleRef;
}

async function updateEventFinalRound(compId, eventId, finalRound) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .update({ finalRoundOverride: finalRound });
}

async function toggleScrambleVisibility(compId, eventId, scrambleId, isPublic) {
  await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("scrambles").doc(scrambleId)
    .update({ isPublic });
}

// 특정 라운드의 스크램블을 한 번에 공개/비공개 전환
async function setRoundScramblesVisibility(compId, eventId, round, isPublic) {
  const snap = await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("scrambles")
    .where("round", "==", round).get();
  const batch = db.batch();
  snap.forEach(doc => batch.update(doc.ref, { isPublic }));
  await batch.commit();
}

async function deleteScramble(compId, eventId, scrambleId) {
  await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("scrambles").doc(scrambleId)
    .delete();
}

async function applyToParticipate(compId, eventId, extra) {
  const eventRef = db.collection("competitions").doc(compId).collection("events").doc(eventId);
  const uid = AppState.user.uid;

  try {
    // 명단(roster) 문서는 uid를 id로 사용. 이미 존재하는 문서에 대한 set()은
    // 보안 규칙상 create가 아닌 update로 취급되고 update는 아무도 허용하지
    // 않으므로, 이미 신청한 경우 여기서 권한 거부로 자연스럽게 막힌다.
    await eventRef.collection("roster").doc(uid).set({
      nickname: AppState.profile.nickname,
      obdId: AppState.profile.obdId || null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  } catch (err) {
    if (err.code === "permission-denied") {
      throw new Error("이미 참가 신청하셨습니다.");
    }
    throw err;
  }

  const participant = {
    nickname: AppState.profile.nickname,
    obdId: AppState.profile.obdId || null,
    uid,
    roundTimes: { 1: [] },
    roundMeta: { 1: { status: "", rank: null } },
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  // 챔피언전(1:1 타이틀전) 종목은 신청 시 본인 기록(AO5/이전 대회 기록)을 함께 받아서
  // 주최자가 챔피언·도전자를 정할 때 참고하게 한다.
  if (extra && extra.ao5Record) participant.ao5Record = extra.ao5Record;
  if (extra && extra.previousRecord) participant.previousRecord = extra.previousRecord;

  return eventRef.collection("participants").add(participant);
}

// ---- 챔피언전(1:1 타이틀 매치) ----
// 종목(event) 문서의 currentChampionUid/currentChampionNickname이 "현재 챔피언"이다.
// 도전 순서·최초 챔피언·재도전 허용 여부는 전부 주최자 재량이라 자동 로직이 없고,
// 주최자가 매번 직접 챔피언을 지정하고 매치를 만든다.
async function setEventChampion(compId, eventId, { uid, nickname }) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId).update({
    currentChampionUid: uid || null,
    currentChampionNickname: nickname || null
  });
}

// scrambles: 최대 5개 문자열 배열(5판3선승). 현재 챔피언을 매치 생성 시점 기준으로
// 스냅샷해서 저장 - 매치 도중 챔피언이 바뀌는 일은 없으니 혼동을 막는다.
async function createTitleMatch(compId, eventId, { championUid, championNickname, challengerUid, challengerNickname, scrambles }) {
  const games = (scrambles || []).filter(s => s && s.trim()).map(s => ({ scramble: s.trim(), championTime: "", challengerTime: "" }));
  return db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .collection("titleMatches").add({
      championUid, championNickname,
      challengerUid, challengerNickname,
      games,
      status: "ongoing",
      winnerUid: null,
      winnerNickname: null,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
}

async function fetchTitleMatches(compId, eventId) {
  const snap = await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("titleMatches").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
  return list;
}

// 본인(챔피언 또는 도전자)이 자기 쪽 게임 기록만 입력. role은 "championTime"/"challengerTime".
// games는 배열이라 Firestore는 "games.0.championTime" 같은 점(.) 경로 업데이트를
// 지원하지 않으므로(배열 인덱스는 경로로 못 들어감 - 맵 필드만 가능), 전체 배열을
// 읽어서 해당 게임만 바꾼 뒤 통째로 다시 써야 한다.
async function submitTitleMatchTime(compId, eventId, matchId, gameIndex, role, time) {
  const ref = db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .collection("titleMatches").doc(matchId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("매치를 찾을 수 없습니다.");
  const games = snap.data().games || [];
  if (!games[gameIndex]) throw new Error("게임 정보를 찾을 수 없습니다.");
  games[gameIndex] = { ...games[gameIndex], [role]: time };
  await ref.update({ games });
}

// 주최자 전용: 매치를 확정하고(승자 기록), 원하면 챔피언 교체까지 함께 처리.
async function finalizeTitleMatch(compId, eventId, matchId, { winnerUid, winnerNickname, promote }) {
  const batch = db.batch();
  const matchRef = db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .collection("titleMatches").doc(matchId);
  batch.update(matchRef, {
    status: "completed",
    winnerUid,
    winnerNickname,
    completedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  if (promote) {
    const eventRef = db.collection("competitions").doc(compId).collection("events").doc(eventId);
    batch.update(eventRef, { currentChampionUid: winnerUid, currentChampionNickname: winnerNickname });
  }
  await batch.commit();
}

async function deleteTitleMatch(compId, eventId, matchId) {
  await db.collection("competitions").doc(compId).collection("events").doc(eventId)
    .collection("titleMatches").doc(matchId).delete();
}

async function fetchRoster(compId, eventId) {
  const snap = await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("roster").get();
  const list = [];
  snap.forEach(doc => list.push({ uid: doc.id, ...doc.data() }));
  return list;
}

async function fetchParticipants(compId, eventId) {
  const snap = await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("participants").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  return list;
}

async function fetchMyParticipant(compId, eventId) {
  const snap = await db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("participants")
    .where("uid", "==", AppState.user.uid).get();
  if (snap.empty) return null;
  const doc = snap.docs[0];
  return { id: doc.id, ...doc.data() };
}

async function addParticipant(compId, eventId, name) {
  return db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("participants").add({
      nickname: name,
      roundTimes: { 1: [] },
      roundMeta: { 1: { status: "", rank: null } },
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
}

// 주최자/관리자용: 기록·순위·진출탈락을 한 번에 갱신
async function updateParticipantRound(compId, eventId, participantId, round, data) {
  const ref = db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("participants").doc(participantId);
  await ref.update({
    [`roundTimes.${round}`]: data.times,
    [`roundMeta.${round}`]: { status: data.status || "", rank: data.rank != null ? data.rank : null }
  });
}

// 참가자 본인용: 기록(시간)만 수정 가능 - 진출/탈락·순위는 손댈 수 없음
async function updateMyTimes(compId, eventId, participantId, round, times) {
  const ref = db.collection("competitions").doc(compId)
    .collection("events").doc(eventId).collection("participants").doc(participantId);
  await ref.update({ [`roundTimes.${round}`]: times });
}

async function deleteParticipant(compId, eventId, participantId) {
  const eventRef = db.collection("competitions").doc(compId).collection("events").doc(eventId);
  const participantRef = eventRef.collection("participants").doc(participantId);
  const snap = await participantRef.get();
  const uid = snap.exists ? snap.data().uid : null;

  const batch = db.batch();
  batch.delete(participantRef);
  if (uid) {
    // 참가 신청 시 함께 생성된 공개 명단(roster) 항목도 같이 정리
    batch.delete(eventRef.collection("roster").doc(uid));
  }
  await batch.commit();
}

async function fetchAdmins() {
  const snap = await db.collection("admins").get();
  const list = [];
  snap.forEach(doc => list.push({ uid: doc.id, ...doc.data() }));
  return list;
}

async function fetchUserProfile(uid) {
  const doc = await db.collection("users").doc(uid).get();
  return doc.exists ? { uid, ...doc.data() } : null;
}

async function findUserByNickname(nickname) {
  const snap = await db.collection("nicknames").doc(nickname.trim()).get();
  if (!snap.exists) return null;
  const uid = snap.data().uid;
  const userDoc = await db.collection("users").doc(uid).get();
  return userDoc.exists ? { uid, ...userDoc.data() } : null;
}

async function grantAdmin(targetUid, targetEmail) {
  await db.collection("admins").doc(targetUid).set({
    email: targetEmail || "",
    grantedAt: firebase.firestore.FieldValue.serverTimestamp(),
    grantedBy: AppState.profile.nickname
  });
}

// ---- 심심풀이: 틱택토 온라인 대전 ----

function randomTttRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 문자(0/O, 1/I) 제외
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

async function createTttRoom() {
  const code = randomTttRoomCode();
  await db.collection("tictactoeGames").doc(code).set({
    board: new Array(9).fill(""),
    turn: "X",
    status: "waiting",
    playerX: { uid: AppState.user.uid, nickname: AppState.profile.nickname },
    playerO: null,
    winner: null,
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  return code;
}

async function joinTttRoom(code) {
  const ref = db.collection("tictactoeGames").doc(code);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("존재하지 않는 방 코드입니다.");
  const data = snap.data();
  if (data.status !== "waiting" || data.playerO) throw new Error("이미 게임이 시작된 방입니다.");
  if (data.playerX.uid === AppState.user.uid) throw new Error("자신이 만든 방에는 참가할 수 없습니다.");
  await ref.update({
    playerO: { uid: AppState.user.uid, nickname: AppState.profile.nickname },
    status: "playing",
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

function watchTttRoom(code, onNext, onError) {
  return db.collection("tictactoeGames").doc(code).onSnapshot(onNext, onError);
}

async function fetchTttRoomOnce(code) {
  const snap = await db.collection("tictactoeGames").doc(code).get();
  return snap.exists ? snap.data() : null;
}

async function makeTttMove(code, board, nextTurn, winner, status) {
  await db.collection("tictactoeGames").doc(code).update({
    board,
    turn: nextTurn,
    winner: winner || null,
    status,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  });
}

async function leaveTttRoom(code) {
  const ref = db.collection("tictactoeGames").doc(code);
  const snap = await ref.get();
  if (!snap.exists || snap.data().status === "finished") return;
  await ref.update({ status: "finished", updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
}

// 라이선스(C License/A License)는 별도 앱(../../license)으로 분리되었습니다.
// 관련 Firestore 헬퍼는 license/public/js/data.js 를 참고하세요.

// ---- 다른 프로젝트에서 옮겨온 대회의 옛 uid 되찾기 ----
// 마이그레이션으로 들어온 대회는 organizerUid/coOrganizerUids/staffUids/참가자 uid가 전부
// 옛 프로젝트의 uid라서, 그 사람이 같은 이메일로 이 프로젝트에 새로 가입해도 자기 uid가
// 아니라 대회를 운영할 수 없다. legacyUidByEmail(이메일별 옛 uid 매핑)에 등록된 이메일로
// 실제 계정이 생기면, 관리자 로그인 시 이 함수가 그 사람이 관련된 모든 대회의 uid를
// 옛 uid에서 새 uid로 옮겨줘서 다시 운영할 수 있게 만든다.
async function reclaimLegacyCompetitions() {
  const pendingSnap = await db.collection("legacyUidByEmail").where("claimed", "==", false).get();
  if (pendingSnap.empty) return { claimed: 0 };

  let claimedCount = 0;
  for (const legacyDoc of pendingSnap.docs) {
    const email = legacyDoc.id;
    const { oldUid } = legacyDoc.data();

    const userSnap = await db.collection("users").where("email", "==", email).limit(1).get();
    if (userSnap.empty) continue; // 아직 이 이메일로 가입한 사람이 없음 - 다음에 다시 확인
    const newUid = userSnap.docs[0].id;
    const newNickname = userSnap.docs[0].data().nickname || "";
    if (newUid === oldUid) continue;

    const compsSnap = await db.collection("competitions").get();
    for (const compDoc of compsSnap.docs) {
      const comp = compDoc.data();
      const compRef = compDoc.ref;
      const patch = {};
      if (comp.organizerUid === oldUid) {
        patch.organizerUid = newUid;
        patch.organizerNickname = newNickname;
      }
      if (Array.isArray(comp.coOrganizerUids) && comp.coOrganizerUids.includes(oldUid)) {
        patch.coOrganizerUids = comp.coOrganizerUids.map(u => (u === oldUid ? newUid : u));
      }
      if (Array.isArray(comp.staffUids) && comp.staffUids.includes(oldUid)) {
        patch.staffUids = comp.staffUids.map(u => (u === oldUid ? newUid : u));
      }
      if (Object.keys(patch).length > 0) await compRef.update(patch);

      const eventsSnap = await compRef.collection("events").get();
      for (const eventDoc of eventsSnap.docs) {
        const participantsSnap = await eventDoc.ref.collection("participants").where("uid", "==", oldUid).get();
        for (const pDoc of participantsSnap.docs) {
          await pDoc.ref.update({ uid: newUid, nickname: newNickname });
        }
      }
    }

    await legacyDoc.ref.update({ claimed: true, claimedAt: firebase.firestore.FieldValue.serverTimestamp(), newUid });
    claimedCount++;
  }
  return { claimed: claimedCount };
}

// ---- 게스트 "닉네임으로 재접속" 요청 (관리자 승인制) ----
// 요청 생성(requestGuestReclaim)은 auth.js에 있다. 여기는 관리자가 요청을
// 처리하는 쪽 - 위 reclaimLegacyCompetitions와 같은 패턴(모든 대회를 훑어
// 옛 uid를 새 uid로 옮김)이되, 이메일 매칭이 아니라 관리자가 승인한 특정
// 요청(oldUid -> newUid) 하나를 대상으로 하고, roster·titleMatches까지 옮긴다.
async function fetchPendingGuestReclaims() {
  const snap = await db.collection("guestReclaimRequests").where("status", "==", "pending").get();
  const list = [];
  snap.forEach(doc => list.push({ id: doc.id, ...doc.data() }));
  list.sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
  return list;
}

async function rejectGuestReclaim(requestId) {
  await db.collection("guestReclaimRequests").doc(requestId).delete();
}

async function approveGuestReclaim(request) {
  const { oldUid, newUid, nickname } = request;

  const oldProfileSnap = await db.collection("users").doc(oldUid).get();
  if (!oldProfileSnap.exists) {
    await db.collection("guestReclaimRequests").doc(request.id).delete();
    throw new Error("예전 계정을 찾을 수 없습니다 (이미 처리되었거나 삭제된 계정일 수 있습니다).");
  }
  const oldProfile = oldProfileSnap.data();

  const compsSnap = await db.collection("competitions").get();
  for (const compDoc of compsSnap.docs) {
    const comp = compDoc.data();
    const compRef = compDoc.ref;
    const patch = {};
    if (comp.organizerUid === oldUid) {
      patch.organizerUid = newUid;
      patch.organizerNickname = nickname;
    }
    if (Array.isArray(comp.coOrganizerUids) && comp.coOrganizerUids.includes(oldUid)) {
      patch.coOrganizerUids = comp.coOrganizerUids.map(u => (u === oldUid ? newUid : u));
    }
    if (Array.isArray(comp.staffUids) && comp.staffUids.includes(oldUid)) {
      patch.staffUids = comp.staffUids.map(u => (u === oldUid ? newUid : u));
    }
    if (Object.keys(patch).length > 0) await compRef.update(patch);

    const eventsSnap = await compRef.collection("events").get();
    for (const eventDoc of eventsSnap.docs) {
      const eventRef = eventDoc.ref;

      const participantsSnap = await eventRef.collection("participants").where("uid", "==", oldUid).get();
      await Promise.all(participantsSnap.docs.map(d => d.ref.update({ uid: newUid, nickname })));

      const rosterDoc = await eventRef.collection("roster").doc(oldUid).get();
      if (rosterDoc.exists) {
        await eventRef.collection("roster").doc(newUid).set(rosterDoc.data());
        await rosterDoc.ref.delete();
      }

      const matchesSnap = await eventRef.collection("titleMatches").get();
      for (const m of matchesSnap.docs) {
        const match = m.data();
        const matchPatch = {};
        if (match.championUid === oldUid) matchPatch.championUid = newUid;
        if (match.challengerUid === oldUid) matchPatch.challengerUid = newUid;
        if (Object.keys(matchPatch).length > 0) await m.ref.update(matchPatch);
      }
    }
  }

  await db.collection("nicknames").doc(nickname).set({ uid: newUid });
  await db.collection("users").doc(newUid).set({
    nickname,
    obdId: oldProfile.obdId || null,
    isGuest: true,
    guestPinHash: oldProfile.guestPinHash || null,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });
  await db.collection("users").doc(oldUid).delete();
  await db.collection("guestReclaimRequests").doc(request.id).update({ status: "approved" });
}
