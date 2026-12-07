/* AI 공동 소통창 · 서비스 워커
 * 앱 껍데기(HTML/CSS/JS/아이콘)만 캐시합니다.
 * 대화 내용과 토큰은 절대 캐시하거나 저장하지 않습니다.
 */
var CACHE = "my-ai-comm-shell-v4";

var ASSETS = [
  "./",
  "./index.html",
  "./reader.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(ASSETS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE) return caches.delete(key);
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  // GitHub API 등 외부 요청은 그대로 통과 (캐시 금지)
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request).then(function (response) {
      if (response && response.ok) {
        var copy = response.clone();
        caches.open(CACHE).then(function (cache) {
          cache.put(request, copy).catch(function () {});
        });
      }
      return response;
    }).catch(function () {
      return caches.match(request).then(function (cached) {
        if (cached) return cached;
        // 원고 리더(reader.html)는 소통창이 아니라 같은 리더로 되돌린다
        if (request.mode === "navigate" && url.pathname.indexOf("/reader.html") > -1) {
          return caches.match("./reader.html");
        }
        return caches.match("./index.html");
      });
    })
  );
});
