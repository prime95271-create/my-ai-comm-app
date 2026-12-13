/* AI 공동 소통창 · 모바일 웹앱(PWA)
 * GitHub 저장소의 Issue #1 을 대화방으로 사용한다.
 * 토큰과 대화 캐시는 이 브라우저의 localStorage 에만 저장된다.
 */
(function () {
  "use strict";

  var API = "https://api.github.com";
  var ISSUE = 1;
  var POLL_MS = 7000;
  var FONT_DEFAULT = 17;
  var FONT_MIN = 13;
  var FONT_MAX = 26;
  var STORE = "myaicomm.v1";
  var ROOMS = ["all", "1", "2", "3", "4", "5", "6"];
  var ROOM_LABEL = { all: "전체", "1": "1번", "2": "2번", "3": "3번", "4": "4번", "5": "5번", "6": "6번" };

  var ROOM_RE = /\[방\s*:\s*(\d+)\s*\]/;
  var AI_TAG_RE = /\[(\d+)\s*번\]/;
  var LEAD_TAG_RE = /^\[(방\s*:\s*\d+|PC|나|\d+\s*번)\]\s*/;
  var IMG_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

  var state = {
    cfg: { repo: "", token: "", me: "[PC]", autoRoom: true, seen: {}, since: null, font: 17 },
    comments: new Map(),
    order: [],
    room: "all",
    timer: null,
    polling: false,
    imgCache: new Map(),
    imgFailed: new Set(),
    imgPending: new Set(),
    renderSig: "",
    sending: false
  };

  var el = {};

  /* ── 저장소(localStorage) ─────────────────────────────────────── */
  function loadCfg() {
    try {
      var raw = localStorage.getItem(STORE);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object") return;
      state.cfg.repo = o.repo || "";
      state.cfg.token = o.token || "";
      state.cfg.me = o.me || "[PC]";
      state.cfg.autoRoom = o.autoRoom !== false;
      state.cfg.font = clampFont(o.font);
      state.cfg.seen = (o.seen && typeof o.seen === "object") ? o.seen : {};
      state.cfg.since = o.since || null;
    } catch (e) { /* 무시 */ }
  }

  function saveCfg() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        repo: state.cfg.repo,
        token: state.cfg.token,
        me: state.cfg.me,
        autoRoom: state.cfg.autoRoom,
        seen: state.cfg.seen,
        since: state.cfg.since,
        font: state.cfg.font
      }));
    } catch (e) { /* 저장 공간 부족 등 */ }
  }

  /* ── 글자 크기 ───────────────────────────────────────────────── */
  function clampFont(v) {
    var n = parseInt(v, 10);
    if (isNaN(n)) n = FONT_DEFAULT;
    return Math.max(FONT_MIN, Math.min(FONT_MAX, n));
  }

  function applyFont() {
    var v = clampFont(state.cfg.font);
    state.cfg.font = v;
    document.documentElement.style.setProperty("--fs", v + "px");
    var label = document.getElementById("fs-value");
    if (label) {
      label.textContent = (v === FONT_DEFAULT ? "보통 " : "") + v + "px";
    }
  }

  function setFont(v) {
    state.cfg.font = clampFont(v);
    applyFont();
    saveCfg();
  }

  /* ── 본문 규칙 ───────────────────────────────────────────────── */
  function splitLeadTags(body) {
    var tags = [], s = (body || "").replace(/^\s+/, ""), m;
    for (;;) {
      m = LEAD_TAG_RE.exec(s);
      if (!m) break;
      tags.push(m[1]);
      s = s.slice(m[0].length);
    }
    return { tags: tags, rest: s };
  }

  function matchesRoom(body, room) {
    if (room === "all") return true;
    var head = (body || "").slice(0, 80), m;
    // 그 AI가 쓴 글은 자기 탭에도 모인다 ([4번] 쏨땀·[5번] 뮤즈의 보고가 자기 탭에서 빠지지 않도록)
    m = AI_TAG_RE.exec(head);
    if (m && m[1] === room) return true;
    m = ROOM_RE.exec(head);
    if (m) return m[1] === room;
    return false;
  }

  function senderOf(body) {
    var head = (body || "").replace(/^\s+/, "").slice(0, 24), m;
    m = /^\[(PC|나)\]/.exec(head);
    if (m) return { name: m[1], kind: "pc" };
    m = /^\[(\d+)\s*번\]/.exec(head);
    if (m) return { name: m[1] + "번", kind: "ai" };
    return { name: "·", kind: "etc" };
  }

  function buildBody(text, room, myTag, autoRoom) {
    text = (text || "").trim();
    if (!text) return "";
    var p = splitLeadTags(text);
    var tags = p.tags.slice();
    if (!tags.length) tags.push((myTag || "[PC]").replace(/^\[|\]$/g, "") || "PC");
    var targeted = tags.some(function (t) { return /^(방\s*:\s*\d+|\d+\s*번)$/.test(t); });
    if (autoRoom && room !== "all" && !targeted &&
        !ROOM_RE.test(text.slice(0, 80)) && !AI_TAG_RE.test(text.slice(0, 80))) {
      tags.push("방:" + room);
    }
    return tags.map(function (t) { return "[" + t + "]"; }).join(" ") + " " + p.rest;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  /* ── GitHub API ──────────────────────────────────────────────── */
  function apiUrl(path) {
    return API + "/repos/" + state.cfg.repo + path;
  }

  function headers(extra, accept) {
    var h = {
      "Authorization": "Bearer " + state.cfg.token,
      "Accept": accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }

  function describe(res) {
    if (res.status === 401) return "토큰이 올바르지 않습니다 (401)";
    if (res.status === 403) return "권한 부족 또는 호출 한도 초과 (403)";
    if (res.status === 404) return "저장소 또는 Issue #" + ISSUE + " 를 찾을 수 없습니다 (404)";
    return "HTTP " + res.status;
  }

  async function listComments(since) {
    var out = [], page = 1;
    while (page <= 20) {
      var q = "?per_page=100&page=" + page + "&sort=created&direction=asc";
      if (since) q += "&since=" + encodeURIComponent(since);
      var res = await fetch(apiUrl("/issues/" + ISSUE + "/comments" + q), { headers: headers() });
      if (!res.ok) throw new Error(describe(res));
      var batch = await res.json();
      out = out.concat(batch);
      if (batch.length < 100) break;
      page++;
    }
    return out;
  }

  async function postComment(body) {
    var res = await fetch(apiUrl("/issues/" + ISSUE + "/comments"), {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ body: body })
    });
    if (!res.ok) throw new Error(describe(res));
    return res.json();
  }

  async function putFile(path, base64) {
    var res = await fetch(apiUrl("/contents/" + path), {
      method: "PUT",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ message: "chore(upload): " + path.split("/").pop(), content: base64 })
    });
    if (!res.ok) throw new Error(describe(res));
    return res.json();
  }

  function sinceParam() {
    if (!state.cfg.since) return null;
    var d = new Date(state.cfg.since);
    if (isNaN(d.getTime())) return null;
    d.setSeconds(d.getSeconds() - 5);
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  /* ── 이미지 ──────────────────────────────────────────────────── */
  function uint8ToBase64(bytes) {
    var bin = "", chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBlob(b64) {
    var bin = atob(b64.replace(/\s/g, ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes]);
  }

  async function imageURL(path) {
    if (state.imgCache.has(path)) return state.imgCache.get(path);
    if (state.imgFailed.has(path)) return null;
    try {
      var res = await fetch(apiUrl("/contents/" + path),
        { headers: headers(null, "application/vnd.github.raw") });
      var blob;
      if (res.ok) {
        blob = await res.blob();
      } else {
        var res2 = await fetch(apiUrl("/contents/" + path), { headers: headers() });
        if (!res2.ok) throw new Error(describe(res2));
        var j = await res2.json();
        blob = base64ToBlob(j.content || "");
      }
      var url = URL.createObjectURL(blob);
      state.imgCache.set(path, url);
      return url;
    } catch (e) {
      state.imgFailed.add(path);
      return null;
    }
  }

  function makeImageNode(url) {
    var i = url.indexOf("uploads/");
    if (i < 0) {
      var a = document.createElement("a");
      a.href = url; a.textContent = "[이미지] " + url;
      a.target = "_blank"; a.rel = "noopener";
      return a;
    }
    var path = url.slice(i);
    var box = document.createElement("div");
    box.className = "img-loading";
    box.textContent = "이미지 불러오는 중…";
    imageURL(path).then(function (src) {
      if (!src) { box.textContent = "[이미지 불러오기 실패: " + path.split("/").pop() + "]"; return; }
      var img = document.createElement("img");
      img.src = src;
      img.alt = "첨부 이미지";
      img.loading = "lazy";
      box.replaceWith(img);
    });
    return box;
  }

  function renderBody(text) {
    var frag = document.createDocumentFragment();
    var pos = 0, m;
    IMG_RE.lastIndex = 0;
    while ((m = IMG_RE.exec(text)) !== null) {
      if (m.index > pos) frag.appendChild(document.createTextNode(text.slice(pos, m.index)));
      frag.appendChild(makeImageNode(m[1]));
      pos = m.index + m[0].length;
    }
    if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
    return frag;
  }

  /* ── 상태 표시 ───────────────────────────────────────────────── */
  function toast(msg, ms) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.classList.add("hidden"); }, ms || 2600);
  }

  function setMsg(node, text, kind) {
    if (!node) return;
    node.textContent = text || "";
    node.className = "msg-line" + (kind ? " " + kind : "");
  }

  /* ── 렌더 ────────────────────────────────────────────────────── */
  function idsFor(room) {
    return state.order.filter(function (id) {
      var c = state.comments.get(id);
      return c && matchesRoom(c.body || "", room);
    });
  }

  function render(force) {
    var ids = idsFor(state.room);
    var sig = state.room + "|" + ids.length + "|" + (ids[ids.length - 1] || 0) + "|" + state.imgCache.size;
    if (!force && sig === state.renderSig) { paintDots(); return; }
    state.renderSig = sig;

    var nearBottom = true;
    if (el.list) {
      nearBottom = el.list.scrollHeight - el.list.scrollTop - el.list.clientHeight < 120;
    }
    var frag = document.createDocumentFragment();

    if (!ids.length) {
      var d = document.createElement("div");
      d.className = "empty";
      d.innerHTML = state.comments.size
        ? "이 탭에 해당하는 메시지가 없습니다."
        : "아직 메시지가 없습니다.<br>아래에서 첫 메시지를 보내 보세요.";
      frag.appendChild(d);
    }

    ids.forEach(function (id) {
      var c = state.comments.get(id);
      frag.appendChild(messageNode(c));
    });

    el.list.replaceChildren(frag);
    if (nearBottom) el.list.scrollTop = el.list.scrollHeight;
    paintDots();
  }

  function messageNode(c) {
    var body = c.body || "";
    var who = (c.user && c.user.login) || "?";
    var s = senderOf(body);
    var parts = splitLeadTags(body);

    var wrap = document.createElement("div");
    wrap.className = "msg " + (s.kind === "pc" ? "pc" : s.kind === "ai" ? "ai" : "");

    var bubble = document.createElement("div");
    bubble.className = "bubble";

    var meta = document.createElement("div");
    meta.className = "meta";
    var tag = document.createElement("span");
    tag.className = "tag " + s.kind;
    tag.textContent = s.name;
    var whoEl = document.createElement("span");
    whoEl.className = "who";
    whoEl.textContent = who;
    var time = document.createElement("span");
    time.className = "time";
    time.textContent = fmtTime(c.created_at);
    meta.append(tag, whoEl, time);

    var bodyEl = document.createElement("div");
    bodyEl.className = "body";
    bodyEl.appendChild(renderBody(parts.rest.replace(/^\s+/, "")));

    bubble.append(meta, bodyEl);
    wrap.appendChild(bubble);
    return wrap;
  }

  function paintDots() {
    ROOMS.forEach(function (room) {
      var btn = document.querySelector('.tab[data-room="' + room + '"]');
      if (!btn) return;
      var ids = idsFor(room);
      var top = ids.length ? ids[ids.length - 1] : 0;
      var seen = Number(state.cfg.seen[room] || 0);
      var old = btn.querySelector(".dot");
      if (old) old.remove();
      if (room !== state.room && top > seen) {
        var dot = document.createElement("span");
        dot.className = "dot";
        btn.appendChild(dot);
      }
      btn.classList.toggle("active", room === state.room);
    });
  }

  /* ── 병합/폴링 ───────────────────────────────────────────────── */
  function merge(items) {
    var changed = false;
    items.forEach(function (c) {
      if (c.id == null) return;
      if (!state.comments.has(c.id)) changed = true;
      state.comments.set(c.id, c);
      var ts = c.updated_at || c.created_at;
      if (ts && (!state.cfg.since || ts > state.cfg.since)) state.cfg.since = ts;
    });
    state.order = Array.from(state.comments.keys()).sort(function (a, b) { return a - b; });
    var ids = idsFor(state.room);
    if (ids.length) state.cfg.seen[state.room] = Math.max(Number(state.cfg.seen[state.room] || 0), ids[ids.length - 1]);
    if (changed) { saveCfg(); render(false); } else { paintDots(); }
    return changed;
  }

  function schedule(ms) {
    clearTimeout(state.timer);
    state.timer = setTimeout(poll, ms == null ? POLL_MS : ms);
  }

  async function poll(forceFull) {
    if (state.polling || !state.cfg.token || !state.cfg.repo) return;
    if (document.hidden) { schedule(); return; }
    state.polling = true;
    try {
      var items = await listComments(forceFull ? null : sinceParam());
      merge(items);
      el.send.disabled = false;
    } catch (e) {
      toast("연결 오류: " + e.message, 4000);
    } finally {
      state.polling = false;
      schedule();
    }
  }

  /* ── 보내기 ──────────────────────────────────────────────────── */
  async function send() {
    var text = (el.input.value || "").trim();
    if (!text || state.sending) return;
    var body = buildBody(text, state.room, state.cfg.me, state.cfg.autoRoom);
    state.sending = true;
    el.send.disabled = true;
    try {
      await postComment(body);
      el.input.value = "";
      autoGrow();
      await poll(true);
      toast("보냈습니다");
    } catch (e) {
      toast("전송 실패: " + e.message, 4000);
    } finally {
      state.sending = false;
      el.send.disabled = false;
    }
  }

  /* ── 이미지 업로드 ───────────────────────────────────────────── */
  function stamp() {
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + "-" +
      Math.random().toString(16).slice(2, 8);
  }

  function compress(blob) {
    return new Promise(function (resolve) {
      if (blob.size < 1200 * 1024) { resolve(blob); return; }
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var max = 1600, w = img.width, h = img.height;
        var scale = Math.min(1, max / Math.max(w, h));
        var cv = document.createElement("canvas");
        cv.width = Math.round(w * scale);
        cv.height = Math.round(h * scale);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) { resolve(b || blob); }, "image/jpeg", 0.86);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(blob); };
      img.src = url;
    });
  }

  async function uploadAndSend(file) {
    if (!file || state.sending) return;
    state.sending = true;
    el.send.disabled = true;
    toast("이미지 업로드 중…", 60000);
    try {
      var blob = await compress(file);
      var ext = (blob.type === "image/jpeg") ? "jpg" :
                (blob.type === "image/gif") ? "gif" :
                (blob.type === "image/webp") ? "webp" : "png";
      var name = stamp() + "." + ext;
      var bytes = new Uint8Array(await blob.arrayBuffer());
      await putFile("uploads/" + name, uint8ToBase64(bytes));
      var url = "https://raw.githubusercontent.com/" + state.cfg.repo + "/HEAD/uploads/" + name;

      var text = (el.input.value || "").trim();
      var body;
      if (text) {
        body = buildBody(text, state.room, state.cfg.me, state.cfg.autoRoom) + "\n\n![image](" + url + ")";
      } else {
        var lead = state.cfg.me;
        if (state.cfg.autoRoom && state.room !== "all") lead += " [방:" + state.room + "]";
        body = lead + "\n\n![image](" + url + ")";
      }
      await postComment(body);
      el.input.value = "";
      autoGrow();
      await poll(true);
      toast("이미지를 보냈습니다");
    } catch (e) {
      toast("이미지 전송 실패: " + e.message, 4500);
    } finally {
      state.sending = false;
      el.send.disabled = false;
    }
  }

  /* ── 화면 전환 ───────────────────────────────────────────────── */
  function showApp() {
    el.setup.classList.add("hidden");
    el.app.classList.remove("hidden");
    el.list.scrollTop = el.list.scrollHeight;
  }

  function autoGrow() {
    el.input.style.height = "auto";
    el.input.style.height = Math.min(el.input.scrollHeight, 140) + "px";
  }

  function selectRoom(room) {
    state.room = room;
    var ids = idsFor(room);
    if (ids.length) state.cfg.seen[room] = Math.max(Number(state.cfg.seen[room] || 0), ids[ids.length - 1]);
    saveCfg();
    render(true);
  }

  /* ── 초기화 ──────────────────────────────────────────────────── */
  function bind() {
    el.setup = document.getElementById("setup");
    el.app = document.getElementById("app");
    el.list = document.getElementById("list");
    el.input = document.getElementById("input");
    el.send = document.getElementById("send");
    el.file = document.getElementById("file");
    el.toast = document.getElementById("toast");
    el.settings = document.getElementById("settings");

    document.querySelectorAll(".tab").forEach(function (b) {
      b.addEventListener("click", function () { selectRoom(b.dataset.room); });
    });

    el.send.addEventListener("click", send);

    el.input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        send();
      }
    });
    el.input.addEventListener("input", autoGrow);
    el.input.addEventListener("paste", function (ev) {
      var items = (ev.clipboardData && ev.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf("image/") === 0) {
          var f = items[i].getAsFile();
          if (f) { ev.preventDefault(); uploadAndSend(f); return; }
        }
      }
    });

    el.file.addEventListener("change", function () {
      if (el.file.files && el.file.files[0]) uploadAndSend(el.file.files[0]);
      el.file.value = "";
    });

    // 첫 화면
    document.getElementById("s-connect").addEventListener("click", function () {
      var repo = document.getElementById("s-repo").value.trim().replace(/^\/+|\/+$/g, "");
      var token = document.getElementById("s-token").value.trim();
      var msg = document.getElementById("s-msg");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { setMsg(msg, "저장소는 owner/repo 형식으로 입력해 주세요.", "err"); return; }
      if (!token) { setMsg(msg, "토큰을 입력해 주세요.", "err"); return; }
      state.cfg.repo = repo;
      state.cfg.token = token;
      state.cfg.me = document.getElementById("s-me").value;
      state.cfg.autoRoom = document.getElementById("s-auto").checked;
      saveCfg();
      setMsg(msg, "확인 중…");
      fetch(apiUrl("/issues/" + ISSUE), { headers: headers() }).then(function (res) {
        if (!res.ok) throw new Error(describe(res));
        return res.json();
      }).then(function (issue) {
        state.cfg.since = null;
        state.comments.clear();
        state.order = [];
        saveCfg();
        showApp();
        poll(true);
      }).catch(function (e) {
        setMsg(msg, "연결 실패: " + e.message, "err");
      });
    });

    // 설정 모달
    document.getElementById("open-settings").addEventListener("click", function () {
      document.getElementById("m-repo").value = state.cfg.repo;
      document.getElementById("m-token").value = state.cfg.token;
      document.getElementById("m-me").value = state.cfg.me;
      document.getElementById("m-auto").checked = !!state.cfg.autoRoom;
      applyFont();
      setMsg(document.getElementById("m-msg"), "");
      el.settings.classList.remove("hidden");
    });

    document.getElementById("fs-minus").addEventListener("click", function () {
      setFont(state.cfg.font - 1);
    });
    document.getElementById("fs-plus").addEventListener("click", function () {
      setFont(state.cfg.font + 1);
    });
    document.getElementById("fs-reset").addEventListener("click", function () {
      setFont(FONT_DEFAULT);
    });
    document.getElementById("m-close").addEventListener("click", function () {
      el.settings.classList.add("hidden");
    });
    document.getElementById("m-save").addEventListener("click", function () {
      var repo = document.getElementById("m-repo").value.trim().replace(/^\/+|\/+$/g, "");
      var token = document.getElementById("m-token").value.trim();
      var msg = document.getElementById("m-msg");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) { setMsg(msg, "저장소와 토큰을 확인해 주세요.", "err"); return; }
      var repoChanged = repo !== state.cfg.repo;
      state.cfg.repo = repo;
      state.cfg.token = token;
      state.cfg.me = document.getElementById("m-me").value;
      state.cfg.autoRoom = document.getElementById("m-auto").checked;
      if (repoChanged) {
        state.comments.clear();
        state.order = [];
        state.cfg.since = null;
        state.cfg.seen = {};
      }
      saveCfg();
      el.settings.classList.add("hidden");
      poll(true);
      toast("설정을 저장했습니다");
    });
    document.getElementById("m-clear").addEventListener("click", function () {
      if (!confirm("이 기기에 저장된 토큰과 대화 캐시를 모두 지울까요?")) return;
      try { localStorage.removeItem(STORE); } catch (e) {}
      state.cfg = { repo: "", token: "", me: "[PC]", autoRoom: true, seen: {}, since: null, font: FONT_DEFAULT };
      applyFont();
      state.comments.clear();
      state.order = [];
      state.imgCache.clear();
      state.imgFailed.clear();
      el.settings.classList.add("hidden");
      el.app.classList.add("hidden");
      el.setup.classList.remove("hidden");
      document.getElementById("s-token").value = "";
      setMsg(document.getElementById("s-msg"), "저장된 정보를 지웠습니다.", "ok");
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) poll(false);
    });
  }

  function boot() {
    bind();
    loadCfg();
    applyFont();

    // 마지막 폴링 이후 오래 지났으면 전체를 다시 읽는다 (중간 누락 방지)
    if (state.cfg.since) {
      var age = Date.now() - new Date(state.cfg.since).getTime();
      if (isNaN(age) || age > 2 * 3600 * 1000) state.cfg.since = null;
    }

    if (state.cfg.token && state.cfg.repo) {
      document.getElementById("s-repo").value = state.cfg.repo;
      document.getElementById("s-token").value = state.cfg.token;
      document.getElementById("s-me").value = state.cfg.me;
      document.getElementById("s-auto").checked = !!state.cfg.autoRoom;
      showApp();
      poll(true);
    } else {
      document.getElementById("s-repo").value = state.cfg.repo || "";
    }

    if ("serviceWorker" in navigator && location.protocol === "https:") {
      navigator.serviceWorker.register("./sw.js").catch(function () {});
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
