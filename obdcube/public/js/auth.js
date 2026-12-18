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
// 닉네임을 직접 못 받는 흐름이라 자동으로 닉네임을 만들어 붙여준다.
//
// 순차 Firestore 왕복 횟수를 최대한 줄였다 - 중복 확인 왕복(최대 5회)을 생략하고
// (대신 접미사 공간을 9000가지로 충분히 넓게 둬서 충돌 가능성을 낮춤), OBD ID
// 발급과 Auth 프로필 업데이트를 병렬로, 닉네임 예약과 프로필 저장을 배치 하나로
// 묶었다. 이 샌드박스 환경에서 왕복 1회당 지연이 꽤 커서(프록시를 거침),
// 예전 방식은 로그인 프로필 로딩 재시도 시간(10.5초)을 실제로 넘겨버렸다.
async function createAutoProfile(user, { prefix, isGuest, nickname: customNickname, guestPinHash }) {
  const existing = await db.collection("users").doc(user.uid).get();
  if (existing.exists) {
    AppState.profile = existing.data();
    return;
  }

  const nickname = customNickname || `${prefix}${Math.floor(1000 + Math.random() * 9000)}`;

  // 게스트(익명)는 실제 OBD ID 발급 대상이 아니므로 카운터를 쓰지 않고 고정값으로 둔다.
  // 이메일 링크 로그인은 정식 계정이므로 그대로 실제 OBD ID를 발급한다.
  const [obdId] = await Promise.all([
    isGuest ? Promise.resolve("notuser") : generateObdId(Math.random().toString(36).slice(2, 6)),
    user.updateProfile({ displayName: nickname }).catch(() => {})
  ]);

  const profile = {
    nickname,
    obdId,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  if (isGuest) profile.isGuest = true;
  if (guestPinHash) profile.guestPinHash = guestPinHash;
  if (user.email) profile.email = user.email;

  const batch = db.batch();
  batch.set(db.collection("nicknames").doc(nickname), { uid: user.uid });
  batch.set(db.collection("users").doc(user.uid), profile);
  await batch.commit();

  AppState.profile = profile;
}

// SHA-256 해시를 16진 문자열로. PIN을 평문으로 저장하지 않기 위함이지만, users
// 문서는 로그인한 누구나 읽을 수 있어서(기록·순위 열람 때문에) 4자리 PIN은
// 오프라인 전수조사로 깨질 수 있다 - 진짜 비밀번호가 아니라 "닉네임을 아는
// 사람 아무나 가져가지 못하게" 막는 가벼운 수준의 보호임을 전제로 한다.
async function hashPin(pin) {
  const data = new TextEncoder().encode(pin);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function isValidPin(pin) {
  return /^\d{4}$/.test(String(pin || ""));
}

// 익명 로그인("게스트로 둘러보기") - 가입 없이 바로 대회 목록 등을 둘러볼 수 있다.
// 같은 기기/브라우저에서 다시 들어오면 Firebase가 같은 익명 계정으로 복원해준다.
// 닉네임을 직접 입력하면 그 닉네임을 쓰고, 비워두면 기존처럼 자동 생성된다.
// 닉네임을 직접 정하는 경우에는 4자리 PIN도 함께 받는다 - 나중에 다른 기기/
// 브라우저에서 같은 닉네임+PIN으로 "닉네임으로 재접속"을 요청할 수 있게 하기 위함.
// 익명 계정부터 만들고 나서 닉네임 중복으로 실패하면 계정만 덩그러니 남으므로,
// 익명 로그인을 하기 전에 먼저 닉네임을 검증한다.
async function signInAsGuest(customNickname, pin) {
  let nickname = null;
  let pinHash = null;
  if (customNickname && customNickname.trim()) {
    nickname = customNickname.trim();
    if (nickname.length < 2 || nickname.length > 16) {
      throw new Error("닉네임은 2~16자로 입력해주세요.");
    }
    if (!isValidPin(pin)) {
      throw new Error("닉네임을 직접 정하려면 4자리 숫자 PIN도 함께 입력해주세요.");
    }
    if (await isNicknameTaken(nickname)) {
      throw new Error("이미 사용 중인 닉네임입니다. 원래 쓰던 닉네임이면 \"닉네임으로 재접속\"을 이용해주세요.");
    }
    pinHash = await hashPin(pin);
  }
  const cred = await auth.signInAnonymously();
  await createAutoProfile(cred.user, { prefix: "게스트", isGuest: true, nickname, guestPinHash: pinHash });
  return cred.user;
}

// 다른 기기/브라우저에서 예전에 쓰던 게스트 닉네임+PIN으로 돌아오고 싶을 때 쓴다.
// 그 자리에서 바로 기록을 옮겨주지는 않는다(보안 규칙을 넓혀야 해서 위험함) -
// 닉네임+PIN이 맞으면 요청만 남기고, 관리자가 승인해야 실제로 기록이 넘어온다.
// 승인 전까지는 임시 프로필(기존 닉네임 + "승인 대기중" 표시)로 둘러볼 수 있다.
async function requestGuestReclaim(nickname, pin) {
  nickname = (nickname || "").trim();
  if (!nickname) throw new Error("닉네임을 입력해주세요.");
  if (!isValidPin(pin)) throw new Error("PIN 4자리를 입력해주세요.");

  const nickDoc = await db.collection("nicknames").doc(nickname).get();
  if (!nickDoc.exists) throw new Error("해당 닉네임의 계정을 찾을 수 없습니다.");
  const oldUid = nickDoc.data().uid;

  // users/{uid} 읽기는 로그인한 사용자만 가능해서(Missing or insufficient
  // permissions), PIN을 확인하려면 먼저 (새) 익명 계정으로 로그인해야 한다.
  // 검증에 실패하면 이 임시 계정은 다시 로그아웃시켜서 빈 계정으로 남지 않게 한다.
  const cred = await auth.signInAnonymously();
  const newUid = cred.user.uid;

  try {
    const oldProfileSnap = await db.collection("users").doc(oldUid).get();
    if (!oldProfileSnap.exists || !oldProfileSnap.data().isGuest) {
      throw new Error("게스트 닉네임만 재접속을 요청할 수 있습니다.");
    }
    const oldProfile = oldProfileSnap.data();
    if (!oldProfile.guestPinHash) {
      throw new Error("이 계정은 PIN이 설정되어 있지 않아 재접속할 수 없습니다.");
    }
    const enteredHash = await hashPin(pin);
    if (enteredHash !== oldProfile.guestPinHash) {
      throw new Error("닉네임 또는 PIN이 일치하지 않습니다.");
    }
  } catch (err) {
    await auth.signOut();
    throw err;
  }

  if (newUid === oldUid) {
    // 같은 기기에 이미 그 계정 세션이 남아있던 경우 - 요청할 필요 없이 바로 그 계정임.
    await createAutoProfile(cred.user, { prefix: "게스트", isGuest: true });
    return cred.user;
  }

  await db.collection("guestReclaimRequests").add({
    nickname, oldUid, newUid,
    status: "pending",
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  });

  const tempProfile = {
    nickname: `${nickname} (승인 대기중)`,
    obdId: null,
    isGuest: true,
    pendingReclaim: true,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  await db.collection("users").doc(newUid).set(tempProfile);
  AppState.profile = tempProfile;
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
