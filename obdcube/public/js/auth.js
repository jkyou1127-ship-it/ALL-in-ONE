// 인증 + 프로필(닉네임) + 관리자 부트스트랩

const AppState = {
  user: null,        // firebase auth user
  profile: null,     // { nickname, email }
  isAdmin: false
};

async function ensureAdminBootstrap(user) {
  if (!user.email || user.email.toLowerCase() !== ADMIN_BOOTSTRAP_EMAIL.toLowerCase()) return;
  const ref = db.collection("admins").doc(user.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    await ref.set({ email: user.email, grantedAt: firebase.firestore.FieldValue.serverTimestamp(), grantedBy: "bootstrap" });
  }
}

async function refreshAdminStatus(uid) {
  const snap = await db.collection("admins").doc(uid).get();
  AppState.isAdmin = snap.exists;
  return AppState.isAdmin;
}

async function loadProfile(uid) {
  const snap = await db.collection("users").doc(uid).get();
  AppState.profile = snap.exists ? snap.data() : null;
  return AppState.profile;
}

// OBD ID 도입 이전에 가입한 계정에는 obdId가 없으므로, 로그인할 때마다
// 없으면 발급해서 채워준다. 실패해도 로그인 자체를 막지 않고 다음 로그인 때 다시 시도한다.
async function ensureObdIdAssigned(uid) {
  if (!AppState.profile || AppState.profile.obdId) return;
  try {
    const obdId = await generateObdId(AppState.profile.nickname);
    await db.collection("users").doc(uid).update({ obdId });
    AppState.profile.obdId = obdId;
  } catch (e) { /* 다음 로그인 때 다시 시도됨 */ }
}

async function isNicknameTaken(nickname) {
  const snap = await db.collection("nicknames").doc(nickname).get();
  return snap.exists;
}

// 닉네임이 필요한 신규 계정(게스트/이메일 링크 최초 로그인)에 쓰는 공용 로직.
// 닉네임을 직접 못 받는 흐름이라 자동으로 안 겹치는 닉네임을 만들어 붙여준다.
async function createAutoProfile(user, { prefix, isGuest }) {
  const existing = await db.collection("users").doc(user.uid).get();
  if (existing.exists) {
    AppState.profile = existing.data();
    return;
  }

  let nickname = null;
  for (let attempt = 0; attempt < 5 && !nickname; attempt++) {
    const candidate = `${prefix}${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await isNicknameTaken(candidate))) nickname = candidate;
  }
  if (!nickname) nickname = `${prefix}${Date.now().toString().slice(-6)}`;

  // OBD ID 카운터는 "연도 + 닉네임 앞 4글자"를 문서 id로 쓰는데, 게스트/이메일 링크
  // 닉네임은 전부 같은 접두사("게스트"/"큐버")로 시작해 그 앞 4글자가 겹치기 쉽다.
  // 동시에 여러 명이 들어오면 전부 같은 카운터 문서를 두고 트랜잭션이 충돌 ->
  // 재시도가 쌓여서 로그인 자체가 느려지는 문제가 생긴다(실제로 재현 확인함).
  // 표시 닉네임과 별개로, 카운터 분산용으로만 쓰는 충분히 무작위한 문자열을 넘긴다.
  const obdId = await generateObdId(Math.random().toString(36).slice(2, 6));
  await db.collection("nicknames").doc(nickname).set({ uid: user.uid });
  const profile = {
    nickname,
    obdId,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  if (isGuest) profile.isGuest = true;
  if (user.email) profile.email = user.email;
  await db.collection("users").doc(user.uid).set(profile);
  await user.updateProfile({ displayName: nickname }).catch(() => {});
  AppState.profile = profile;
}

// 익명 로그인("게스트로 둘러보기") - 가입 없이 바로 대회 목록 등을 둘러볼 수 있다.
// 같은 기기/브라우저에서 다시 들어오면 Firebase가 같은 익명 계정으로 복원해준다.
async function signInAsGuest() {
  const cred = await auth.signInAnonymously();
  await createAutoProfile(cred.user, { prefix: "게스트", isGuest: false });
  return cred.user;
}

// 이메일 링크(비밀번호 없는) 로그인. 1) 이메일만 입력받아 로그인 링크를 보내고,
// 2) 그 링크를 눌러 돌아오면 완료한다 - 같은 기기가 아니면 이메일을 한 번 더 물어본다.
const EMAIL_LINK_STORAGE_KEY = "obdcube-email-for-signin";

async function sendLoginLink(email) {
  email = email.trim();
  if (!email) throw new Error("이메일을 입력해주세요.");
  await auth.sendSignInLinkToEmail(email, {
    url: window.location.href,
    handleCodeInApp: true
  });
  try { localStorage.setItem(EMAIL_LINK_STORAGE_KEY, email); } catch (e) {}
}

async function completeEmailLinkSignInIfPresent() {
  if (!auth.isSignInWithEmailLink(window.location.href)) return;

  let email = null;
  try { email = localStorage.getItem(EMAIL_LINK_STORAGE_KEY); } catch (e) {}
  if (!email) {
    email = (prompt("로그인에 사용하신 이메일 주소를 입력해주세요.") || "").trim();
  }
  if (!email) return;

  try {
    const cred = await auth.signInWithEmailLink(email, window.location.href);
    try { localStorage.removeItem(EMAIL_LINK_STORAGE_KEY); } catch (e) {}
    await createAutoProfile(cred.user, { prefix: "큐버", isGuest: false });
    await ensureAdminBootstrap(cred.user);
  } catch (err) {
    showToast("이메일 링크 로그인에 실패했습니다: " + (err.message || ""), "error");
  } finally {
    // 주소창에 로그인 토큰이 남아있지 않도록 정리
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

async function signUp(nickname, email, password) {
  nickname = nickname.trim();
  if (nickname.length < 2 || nickname.length > 16) {
    throw new Error("닉네임은 2~16자로 입력해주세요.");
  }
  if (await isNicknameTaken(nickname)) {
    throw new Error("이미 사용 중인 닉네임입니다.");
  }

  const cred = await auth.createUserWithEmailAndPassword(email, password);
  const uid = cred.user.uid;

  try {
    const obdId = await generateObdId(nickname);
    await db.collection("nicknames").doc(nickname).set({ uid });
    await db.collection("users").doc(uid).set({
      nickname,
      email,
      obdId,
      hasPassword: true,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    await cred.user.updateProfile({ displayName: nickname });
  } catch (e) {
    // 프로필 생성 실패 시 계정만 남지 않도록 정리 시도
    await cred.user.delete().catch(() => {});
    throw e;
  }

  await ensureAdminBootstrap(cred.user);
  return cred.user;
}

async function logIn(email, password) {
  const cred = await auth.signInWithEmailAndPassword(email, password);
  await ensureAdminBootstrap(cred.user);
  return cred.user;
}

async function logOut() {
  await auth.signOut();
}

async function updateNickname(newNickname) {
  newNickname = newNickname.trim();
  if (newNickname.length < 2 || newNickname.length > 16) {
    throw new Error("닉네임은 2~16자로 입력해주세요.");
  }
  const uid = AppState.user.uid;
  const oldNickname = AppState.profile ? AppState.profile.nickname : null;
  if (newNickname === oldNickname) return;

  if (await isNicknameTaken(newNickname)) {
    throw new Error("이미 사용 중인 닉네임입니다.");
  }

  await db.collection("nicknames").doc(newNickname).set({ uid });
  await db.collection("users").doc(uid).update({ nickname: newNickname });
  if (oldNickname) {
    await db.collection("nicknames").doc(oldNickname).delete().catch(() => {});
  }
  AppState.profile.nickname = newNickname;
  await AppState.user.updateProfile({ displayName: newNickname }).catch(() => {});
}

// 회원 탈퇴: 주최 중인 대회·참가 기록 등은 자동으로 정리하지 않고
// 계정 자체(로그인 정보·프로필·닉네임 예약)만 삭제한다.
// Firebase는 오래 전에 로그인한 계정의 삭제를 거부하므로 재인증을 먼저 진행한다
// (비밀번호가 없는 게스트/이메일 링크 계정은 재인증할 수단이 없으니 건너뛴다 -
// 세션이 오래돼 삭제가 거부되면 다시 로그인한 뒤 재시도하라고 안내한다).
async function deleteMyAccount(password) {
  const user = auth.currentUser;
  const nickname = AppState.profile ? AppState.profile.nickname : null;

  if (password) {
    const credential = firebase.auth.EmailAuthProvider.credential(user.email, password);
    await user.reauthenticateWithCredential(credential);
  }

  const batch = db.batch();
  batch.delete(db.collection("users").doc(user.uid));
  if (nickname) batch.delete(db.collection("nicknames").doc(nickname));
  await batch.commit();
  await db.collection("admins").doc(user.uid).delete().catch(() => {});

  await user.delete();
}
