// 최소 서비스워커. 설치 가능(installable) 조건을 만족시키는 용도일 뿐, 아무것도 캐싱하지
// 않는다 - Firebase Auth/Firestore를 쓰는 앱이라 오래된 데이터를 보여주는 위험을 피한다.
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  event.respondWith(fetch(event.request));
});
