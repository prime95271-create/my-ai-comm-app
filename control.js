/* AI 공동 소통창 · 3D 피클 관제탑
 * Issue #1 을 15초마다 읽어 다섯 피클의 상태·진행률을 그린다.
 * 관제 명령은 [나] [방:N] 댓글로 실제 게시한다.
 * 토큰·저장소는 소통창과 같은 localStorage 키(myaicomm.v1)를 공유한다.
 */
(function () {
  "use strict";

  var API = "https://api.github.com";
  var ISSUE = 1;
  var STORE = "myaicomm.v1";
  var DEFAULT_REPO = "prime95271-create/my-ai-comm";
  var POLL_MS = 15000;
  var PAGE_SIZE = 100;   // GitHub 댓글 API 한 페이지 최대 건수
  var LATEST_PAGES = 3;  // 첫 로드·강제 새로고침에서 읽는 최근 페이지 수(최대 300건)
  var CATCHUP_PAGES = 5; // since 폴링 한 번에 따라잡는 최대 페이지 수(최대 500건)
  var P = window.PickleParse;

  var state = {
    cfg: { repo: "", token: "" },
    demo: /[?&]demo=1\b/.test(location.search),
    byId: new Map(),
    comments: [],
    since: null,
    analysis: null,
    pollTimer: null,
    countdown: POLL_MS / 1000,
    polling: false,
    tab: "stage",
    targets: (function () {
      var t = { all: true };
      P.AGENTS.forEach(function (a) { t[a.id] = true; });
      return t;
    })(),
    sending: false,
    authFailed: false,
    seenAgentMax: {},
    firstLoad: true,
    demoSeq: 900000
  };

  var cursors = [];
  var el = {};

  /* ── 저장소 설정 (소통창과 공유) ──────────────────────────── */
  function loadCfg() {
    try {
      var o = JSON.parse(localStorage.getItem(STORE) || "{}") || {};
      state.cfg.repo = o.repo || "";
      state.cfg.token = o.token || "";
    } catch (e) { /* 무시 */ }
    if (!state.cfg.repo) state.cfg.repo = DEFAULT_REPO;
  }

  function saveCfg(patch) {
    var o = {};
    try { o = JSON.parse(localStorage.getItem(STORE) || "{}") || {}; } catch (e) { o = {}; }
    o.repo = patch.repo || state.cfg.repo;
    o.token = patch.token != null ? patch.token : state.cfg.token;
    try { localStorage.setItem(STORE, JSON.stringify(o)); } catch (e) { /* 무시 */ }
    state.cfg.repo = o.repo;
    state.cfg.token = o.token;
  }

  /* ── GitHub API ──────────────────────────────────────────── */
  function api(path, opts) {
    opts = opts || {};
    var h = {
      "Authorization": "Bearer " + state.cfg.token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (opts.body) h["Content-Type"] = "application/json";
    return fetch(API + "/repos/" + state.cfg.repo + path, {
      method: opts.method || "GET",
      headers: h,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
  }

  function describe(res) {
    if (res.status === 401) return "토큰이 올바르지 않습니다 (401)";
    if (res.status === 403) return "권한 부족 또는 호출 한도 초과 (403)";
    if (res.status === 404) return "저장소·Issue #1을 찾을 수 없습니다 (404)";
    return "HTTP " + res.status;
  }

  /* ── 데모 데이터 (검증용 · 실제 원고 내용 없음) ───────────── */
  function demoComments() {
    var now = Date.now();
    var m = function (min) { return new Date(now - min * 60000).toISOString(); };
    return [
      { id: 1, created_at: m(58), body: "[나] 이번 주는 원고 전수 점검이다. 구간을 나눠 맡아라." },
      { id: 2, created_at: m(56), body: "[1번] [방:2] [방:3] [방:4] 구간 배분: 2번 1~10장, 3번 11~21장, 4번 22~33장. 30분 뒤 중간 보고." },
      { id: 3, created_at: m(54), body: "[2번] [방:1] 확인 — 1~10장 바로 착수합니다. 17:30 중간 보고하겠습니다." },
      { id: 4, created_at: m(53), body: "[3번] [방:1] 확인 — 11~21장 착수합니다." },
      { id: 5, created_at: m(52), body: "[4번] 확인 — 22~33장 + 에필로그 착수합니다. 18:30 전 1차 목록 올리겠습니다." },
      { id: 6, created_at: m(41), body: "[1번] [방:2] [방:3] [방:4] 중간 취합 시작합니다. 각자 목록은 표로 올려 주세요." },
      { id: 7, created_at: m(33), body: "[3번] [방:1] ✅ 완료: 11~21장 전수 점검 1차 목록 — 47건 제출." },
      { id: 8, created_at: m(31), body: "[2번] [방:1] 🔍 1~10장 전수 재점검 1차 목록 제출 — 30건." },
      { id: 9, created_at: m(29), body: "[4번] [방:1] 🔍 22~33장 전수 재점검 1차 목록 제출 — 32건." },
      { id: 10, created_at: m(21), body: "[나] 29장은 다음 장에서 풀리더라도 그 자리에서 알기 쉽게 써야 된다. 총체적으로 너무 추상적이다." },
      { id: 11, created_at: m(19), body: "[1번] [방:2] [방:3] [방:4] 본부장님 지시 확인했습니다. 압축 금지, 장면을 살려 다시 쓰는 원칙으로 통합하겠습니다. 진행률 45%." },
      { id: 12, created_at: m(17), body: "[2번] [방:1] 확인했습니다. 줄이지 않고 풀어쓰는 쪽으로 맞추겠습니다." },
      { id: 13, created_at: m(16), body: "[3번] [방:1] 확인했습니다. 47건과 보류 7건 모두 분량을 늘려 다시 정리하겠습니다." },
      { id: 14, created_at: m(14), body: "[4번] [방:1] 확인했습니다. 29장 수정안과 함께 32건 다시 맞추겠습니다." },
      { id: 15, created_at: m(12), body: "[5번] [방:1] 확인했습니다. 29장이 열리는 자리를 장면으로 보여줄 아이디어 3안 정리해 올리겠습니다. 진행률 35%." }
    ];
  }

  /* ── 폴링 ────────────────────────────────────────────────── */
  function merge(items) {
    var added = [];
    items.forEach(function (c) {
      if (c && c.id != null && !state.byId.has(c.id)) {
        state.byId.set(c.id, c);
        added.push(c);
        var t = c.updated_at || c.created_at;
        if (t && (!state.since || t > state.since)) state.since = t;
      } else if (c && c.id != null) {
        state.byId.set(c.id, c); // 수정된 댓글 반영
      }
    });
    var all = Array.from(state.byId.values()).sort(function (a, b) {
      return (P.ts(a) - P.ts(b)) || (a.id - b.id);
    });
    if (all.length > 500) {
      all.slice(0, all.length - 500).forEach(function (c) { state.byId.delete(c.id); });
      all = all.slice(-500);
    }
    state.comments = all;
    var newest = all.length ? (all[all.length - 1].updated_at || all[all.length - 1].created_at) : null;
    if (newest && (!state.since || newest > state.since)) state.since = newest;
    return added;
  }

  /* ── 댓글 페이지 받기 ────────────────────────────────────────
   * GitHub 댓글 API는 sort·direction 을 무시하고 늘 오래된 순으로 준다.
   * 그래서 마지막 페이지(가장 최근 댓글)를 먼저 알아내야 최신 대화가 보인다.
   */
  function lastPageOf(link) {
    if (!link) return 0;
    var m = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link);
    if (!m) return 0;
    var n = parseInt(m[1], 10);
    return n > 0 ? n : 0;
  }

  async function commentsPage(params, page) {
    var res = await api("/issues/" + ISSUE + "/comments?per_page=" + PAGE_SIZE + params + "&page=" + page);
    if (!res.ok) throw new Error(describe(res));
    var batch = await res.json();
    return { res: res, batch: Array.isArray(batch) ? batch : [] };
  }

  /* 마지막 페이지(가장 최근 댓글 페이지)를 알아내 그 앞 2페이지까지 함께 받는다. */
  async function fetchLatest() {
    var last = 0;
    try {
      // Issue의 전체 댓글 수로 마지막 페이지를 계산한다 (헤더 노출 여부에 기대지 않는 경로).
      var info = await api("/issues/" + ISSUE);
      if (info.ok) {
        var d = await info.json();
        if (d && d.comments >= 0) last = Math.max(1, Math.ceil(d.comments / PAGE_SIZE));
      }
    } catch (e) { /* 아래 Link 헤더 경로로 */ }
    var first = null;
    if (!last) {
      first = await commentsPage("", 1);
      last = lastPageOf(first.res.headers.get("link")) || 1;
    }
    var start = Math.max(1, last - (LATEST_PAGES - 1));
    var out = [];
    for (var p = start; p <= last; p++) {
      if (p === 1 && first) { out = out.concat(first.batch); continue; }
      var r = await commentsPage("", p);
      out = out.concat(r.batch);
      if (r.batch.length < PAGE_SIZE) break;
    }
    return out;
  }

  /* since 폴링 — 새 댓글이 100건을 넘으면 마지막 페이지까지 이어 받는다. */
  async function fetchSince(since) {
    var q = "&since=" + encodeURIComponent(since), out = [];
    for (var p = 1; p <= CATCHUP_PAGES; p++) {
      var r = await commentsPage(q, p);
      out = out.concat(r.batch);
      if (r.batch.length < PAGE_SIZE) break;
    }
    return out;
  }

  async function pull(force) {
    if (!state.demo && (!state.cfg.token || !state.cfg.repo)) {
      setConn("wait", "토큰 없음");
      showNotice("none");
      return;
    }
    if (state.polling) return;
    var isFirst = state.firstLoad;
    state.polling = true;
    if (isFirst || el.conn.classList.contains("err")) setConn("wait", "동기화 중");
    try {
      var batch;
      if (state.demo) {
        batch = demoComments();
      } else {
        batch = (force || !state.since)
          ? await fetchLatest()
          : await fetchSince(state.since);
      }
      var added = merge(batch);
      analyse();
      renderAll();
      setConn("live", state.demo ? "데모" : "연결됨");
      state.authFailed = false;
      el.notice.classList.add("hidden");
      if (!isFirst) flashNew(added);
      state.firstLoad = false;
      state.countdown = POLL_MS / 1000;
    } catch (e) {
      setConn("err", "오류");
      el.stripSub.textContent = "연결 오류: " + e.message;
      if (/401|403|404/.test(e.message)) { state.authFailed = true; showNotice("err"); }
      toast("연결 오류: " + e.message, 4200);
    } finally {
      state.polling = false;
    }
  }

  function analyse() {
    state.analysis = P.analyze(state.comments, Date.now());
  }

  /* 새 회신 감지 → 커서·노드·카드 점등 */
  function flashNew(added) {
    if (!added || !added.length || state.firstLoad) return;
    var fresh = {};
    added.forEach(function (c) {
      var p = P.stripLeads(c.body), k = P.kindOf(p.tags);
      if (k.kind === "agent" && (!fresh[k.agent] || P.ts(c) > P.ts(fresh[k.agent]))) fresh[k.agent] = c;
    });
    Object.keys(fresh).forEach(function (id, i) {
      setTimeout(function () { flashAgent(id, true); }, 380 + i * 320);
      var a = state.analysis && state.analysis.agents.filter(function (x) { return x.id === id; })[0];
      if (state.firstLoad || !a) return;
      var c = fresh[id], p = P.stripLeads(c.body);
      toast(id + "번 " + (a.name) + " 회신 도착 · " + p.rest.replace(/\s+/g, " ").slice(0, 34), 3400);
    });
  }

  function flashAgent(id, rush) {
    var node = document.getElementById("node-" + id);
    var card = document.querySelector('.card[data-agent="' + id + '"]');
    [node, card].forEach(function (n) {
      if (!n) return;
      n.classList.remove("hit");
      void n.offsetWidth;
      n.classList.add("hit");
      setTimeout(function () { n.classList.remove("hit"); }, 1200);
    });
    if (rush) {
      var c = cursors.filter(function (x) { return x.id === id; })[0];
      var core = el.core;
      if (c && core) {
        var r = core.getBoundingClientRect(), sr = el.stage.getBoundingClientRect();
        goTo(c, r.left + r.width / 2 - sr.left, r.top + r.height / 2 - sr.top, 1100, function () {
          ripple(r.left + r.width / 2 - sr.left, r.top + r.height / 2 - sr.top, c.color);
          el.core.classList.remove("pulse"); void el.core.offsetWidth; el.core.classList.add("pulse");
          setTimeout(function () { backHome(c); }, 700);
        });
      }
    }
  }

  /* ── 렌더 ────────────────────────────────────────────────── */
  function renderAll() {
    renderCore();
    renderNodes();
    renderCards();
    renderHistory();
    if (state.analysis) {
      var a = state.analysis;
      el.stripSub.textContent = "마지막 갱신 " + fmtClock(a.updatedAt) +
        " · 댓글 " + a.count + "건" + (state.demo ? " · 데모 데이터" : "");
    }
  }

  function renderCore() {
    var a = state.analysis;
    var total = a ? a.total : 0;
    el.totalPct.textContent = a ? total : "--";
    el.arc.style.strokeDashoffset = String(540.35 * (1 - total / 100));
    el.totalMeta.textContent = a ? ("· 회신 " + a.replied + "/" + a.totalAgents) : "· 연결 대기";
    var cap = el.core.querySelector(".core-cap");
    cap.style.opacity = a ? 1 : .6;
  }

  function renderNodes() {
    P.AGENTS.forEach(function (a) {
      var node = document.getElementById("node-" + a.id);
      if (!node) return;
      var st = node.querySelector(".st");
      var ag = state.analysis && state.analysis.agents.filter(function (x) { return x.id === a.id; })[0];
      st.textContent = ag ? (ag.status + " " + ag.pct + "%") : "—";
      node.style.setProperty("--c", a.color);
      var cur = cursors.filter(function (c) { return c.id === a.id; })[0];
      if (cur) {
        var b = cur.el.querySelector(".bub");
        b.innerHTML = "";
        var bb = document.createElement("b");
        bb.textContent = ag ? ag.status : "대기";
        var bs = document.createElement("span");
        bs.textContent = ag ? (ag.stageLabel + " · " + ag.pct + "%") : "보고 없음";
        b.append(bb, bs);
        var cp = cur.el.querySelector(".cp");
        if (cp) cp.textContent = ag ? ag.pct + "%" : "—";
        cur.el.classList.toggle("dim", !ag || ag.status === "대기");
      }
    });
  }

  function buildCards() {
    el.cards.innerHTML = "";
    P.AGENTS.forEach(function (a) {
      var card = document.createElement("article");
      card.className = "card";
      card.dataset.agent = a.id;
      card.style.setProperty("--c", a.color);
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", a.id + "번 " + a.name + " 최근 보고 열기");
      card.innerHTML =
        '<div class="hd"><span class="no">' + a.id + '번</span><span class="nm">' + a.name +
        '</span><span class="role">' + a.role + "</span></div>" +
        '<div class="st-row"><span class="pill waiting">대기</span><span class="sl"></span>' +
        '<span class="pct">0<small>%</small></span></div>' +
        '<div class="bar"><i></i></div>' +
        '<div class="sub"><span class="cnt">오늘 0건</span><span class="t">—</span></div>' +
        '<div class="snippet">아직 보고가 없습니다.</div>';
      card.addEventListener("click", function () { openReport(a.id); });
      card.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openReport(a.id); }
      });
      el.cards.appendChild(card);
    });
  }

  function renderCards() {
    P.AGENTS.forEach(function (a) {
      var card = el.cards.querySelector('.card[data-agent="' + a.id + '"]');
      if (!card) return;
      var ag = state.analysis && state.analysis.agents.filter(function (x) { return x.id === a.id; })[0];
      var pill = card.querySelector(".pill");
      var sl = card.querySelector(".sl");
      var pct = card.querySelector(".pct");
      var bar = card.querySelector(".bar i");
      var cnt = card.querySelector(".cnt");
      var t = card.querySelector(".t");
      var snip = card.querySelector(".snippet");
      if (!ag) {
        pill.className = "pill waiting"; pill.textContent = "대기";
        sl.textContent = "연결 대기"; pct.innerHTML = "0<small>%</small>";
        bar.style.width = "0%"; return;
      }
      pill.className = "pill " + (ag.status === "완료" ? "done" : ag.status === "대기" ? "waiting" : "working");
      pill.textContent = ag.status;
      sl.textContent = ag.stageLabel;
      pct.innerHTML = ag.pct + "<small>%</small>";
      bar.style.width = ag.pct + "%";
      cnt.textContent = "오늘 " + ag.countToday + "건";
      t.textContent = ag.lastAt ? rel(ag.lastAt) : "—";
      snip.textContent = clean(ag.lastBody) || "아직 보고가 없습니다.";
    });
  }

  function renderHistory() {
    var humans = state.comments.filter(function (c) {
      var p = P.stripLeads(c.body);
      return P.kindOf(p.tags).kind === "human";
    }).slice(-6).reverse();
    if (!humans.length) {
      el.history.innerHTML = '<div class="hitem"><span class="hb">아직 불러온 지시가 없습니다.</span></div>';
      return;
    }
    el.history.innerHTML = "";
    humans.forEach(function (c) {
      var p = P.stripLeads(c.body);
      var d = document.createElement("div");
      d.className = "hitem";
      var t = document.createElement("span"); t.className = "ht"; t.textContent = fmtShort(P.ts(c));
      var b = document.createElement("span"); b.className = "hb"; b.textContent = clean(p.rest).slice(0, 160);
      d.append(t, b);
      el.history.appendChild(d);
    });
  }

  /* ── 최근 보고 전문 모달 ─────────────────────────────────── */
  function openReport(id) {
    var a = P.AGENTS.filter(function (x) { return x.id === id; })[0];
    var ag = state.analysis && state.analysis.agents.filter(function (x) { return x.id === id; })[0];
    el.sheet.style.setProperty("--c", a.color);
    el.modalTitle.textContent = id + "번 " + a.name + " · 최근 보고";
    el.modalMeta.textContent = ag
      ? [ag.status, ag.stageLabel, "진행 " + ag.pct + "%",
         "오늘 " + ag.countToday + "건",
         ag.lastAt ? fmtClock(ag.lastAt) : ""].filter(Boolean).join(" · ")
      : "아직 보고가 없습니다.";
    el.modalBody.textContent = (ag && ag.lastBody) ? ag.lastBody : "아직 이 피클의 보고가 없습니다.";
    el.modalPrev.innerHTML = "";
    var prevs = ag ? ag.recent.slice(1) : [];
    el.prevHead.classList.toggle("hidden", !prevs.length);
    prevs.forEach(function (r) {
      var d = document.createElement("div");
      d.className = "prev-item";
      var b = document.createElement("b"); b.textContent = fmtClock(r.at);
      d.appendChild(b);
      d.appendChild(document.createTextNode(clean(r.body).slice(0, 400)));
      el.modalPrev.appendChild(d);
    });
    el.modal.classList.remove("hidden");
  }

  function closeModal() { el.modal.classList.add("hidden"); }

  /* ── 가상 커서 ───────────────────────────────────────────── */
  function buildCursors() {
    el.cursors.innerHTML = "";
    cursors = P.AGENTS.map(function (a, i) {
      var d = document.createElement("div");
      d.className = "cur";
      d.style.setProperty("--c", a.color);
      d.innerHTML =
        '<div class="bub"><b>대기</b><span>연결 대기</span></div>' +
        '<svg viewBox="0 0 22 26" aria-hidden="true">' +
        '<path d="M2 2 L2 21 L7.5 15.6 L11.4 24 L15 22.3 L11.2 14.2 L19 14.2 Z" ' +
        'fill="currentColor" stroke="#04070f" stroke-width="1.4" stroke-linejoin="round"/></svg>' +
        '<span class="tag">' + a.id + "번 " + a.name + '<i class="cp">—</i></span>';
      d.style.color = a.color;
      el.cursors.appendChild(d);
      var c = { id: a.id, el: d, color: a.color, x: 0, y: 0, timer: null, moveTimer: null, home: i };
      return c;
    });
    layoutCursorsHome(true);
  }

  function stageRect() { return el.stage.getBoundingClientRect(); }

  function clampPos(x, y) {
    var r = stageRect();
    var padX = 74, padTop = 52, padBot = 58;
    return {
      x: Math.max(padX, Math.min(r.width - padX, x)),
      y: Math.max(padTop, Math.min(r.height - padBot, y))
    };
  }

  function goTo(c, x, y, dur, onArrive) {
    var p = clampPos(x, y);
    c.x = p.x; c.y = p.y;
    var w = stageRect().width;
    c.el.classList.toggle("flip", p.x > w * 0.58);
    c.el.style.transitionDuration = (dur || 1900) + "ms";
    c.el.style.transform = "translate3d(" + p.x + "px," + p.y + "px,0)";
    clearTimeout(c.moveTimer);
    if (onArrive) c.moveTimer = setTimeout(onArrive, (dur || 1900) + 40);
  }

  function nodeCenter(id) {
    var n = document.getElementById("node-" + id);
    if (!n) return { x: 120, y: 120 };
    var r = n.getBoundingClientRect(), s = stageRect();
    return { x: r.left - s.left + r.width / 2, y: r.top - s.top + r.height * 0.42 };
  }

  function coreCenter() {
    var r = el.core.getBoundingClientRect(), s = stageRect();
    return { x: r.left - s.left + r.width / 2, y: r.top - s.top + r.height / 2 };
  }

  function floorPoint() {
    var r = stageRect();
    if (r.width < 560) {
      var left = Math.random() < 0.5;
      return {
        x: left ? 60 + Math.random() * (r.width * 0.24) : r.width * 0.62 + Math.random() * (r.width * 0.26),
        y: r.height * 0.44 + Math.random() * r.height * 0.38
      };
    }
    return { x: 90 + Math.random() * (r.width - 180), y: r.height * 0.42 + Math.random() * r.height * 0.42 };
  }

  function pickTarget(c) {
    var roll = Math.random();
    var narrow = stageRect().width < 560;
    if (roll < (narrow ? 0.62 : 0.42)) {
      var p = nodeCenter(c.id);
      return { x: p.x + (Math.random() * 56 - 28), y: p.y + (Math.random() * 34 - 17) };
    }
    if (!narrow && roll < 0.56) {
      var cc = coreCenter();
      return { x: cc.x + (Math.random() * 120 - 60), y: cc.y + (Math.random() * 80 - 40) };
    }
    return floorPoint();
  }

  function ripple(x, y, color) {
    var d = document.createElement("span");
    d.className = "ripple";
    d.style.left = x + "px";
    d.style.top = y + "px";
    d.style.setProperty("--c", color);
    el.stage.appendChild(d);
    setTimeout(function () { d.remove(); }, 900);
  }

  function backHome(c) {
    var p = nodeCenter(c.id);
    goTo(c, p.x + 26, p.y + 18, 1500);
  }

  function step(c) {
    if (document.hidden) { c.timer = setTimeout(function () { step(c); }, 4000); return; }
    var t = pickTarget(c);
    var dur = 1500 + Math.random() * 900;
    goTo(c, t.x, t.y, dur, function () {
      ripple(c.x, c.y, c.color);
      c.el.classList.remove("click");
      void c.el.offsetWidth;
      c.el.classList.add("click");
      setTimeout(function () { c.el.classList.remove("click"); }, 340);
    });
    c.timer = setTimeout(function () { step(c); }, dur + 1500 + Math.random() * 2200);
  }

  function layoutCursorsHome(initial) {
    cursors.forEach(function (c, i) {
      var p = nodeCenter(c.id);
      clearTimeout(c.timer);
      setTimeout(function () {
        goTo(c, p.x + 24 + (i % 2) * 6, p.y + 16, initial ? 1400 : 900, function () {
          if (initial) ripple(c.x, c.y, c.color);
        });
        step(c);
      }, 200 + i * 120);
    });
  }

  function rushAll() {
    el.stage.classList.remove("alert");
    void el.stage.offsetWidth;
    el.stage.classList.add("alert");
    setTimeout(function () { el.stage.classList.remove("alert"); }, 1400);
    var core = coreCenter();
    var mid = (cursors.length - 1) / 2;
    cursors.forEach(function (c, i) {
      clearTimeout(c.timer);
      setTimeout(function () {
        goTo(c, core.x + (i - mid) * 34, core.y + (i % 2 ? 26 : -22), 900, function () {
          ripple(c.x, c.y, c.color);
          el.core.classList.remove("pulse"); void el.core.offsetWidth; el.core.classList.add("pulse");
          setTimeout(function () {
            var p = nodeCenter(c.id);
            goTo(c, p.x + 24, p.y + 16, 1300, function () { step(c); });
          }, 620 + i * 90);
        });
      }, i * 110);
    });
  }

  /* ── 관제 명령 ───────────────────────────────────────────── */
  function selectedTargets() {
    var out = [];
    P.AGENTS.forEach(function (a) { if (state.targets[a.id]) out.push(a.id); });
    return out;
  }

  function allSelected() { return selectedTargets().length === P.AGENTS.length; }

  function buildCommandBody() {
    var text = (el.input.value || "").trim();
    if (!text) return "";
    var ids = selectedTargets();
    var lead = "[나]";
    if (!allSelected()) lead += " " + ids.map(function (i) { return "[방:" + i + "]"; }).join(" ");
    return lead + " " + text;
  }

  function updatePreview() {
    var body = buildCommandBody();
    el.preview.textContent = body || "[나] ";
    var ids = selectedTargets();
    el.send.disabled = !body || state.sending;
    el.send.textContent = ids.length === 0 ? "대상을 고르세요"
      : (allSelected() ? "전체에게 명령 발송" : ids.length + "명에게 명령 발송");
  }

  function setTargets(allOn) {
    P.AGENTS.forEach(function (a) { state.targets[a.id] = allOn ? true : false; });
    state.targets.all = allOn;
    syncChips();
  }

  function syncChips() {
    el.targets.querySelectorAll(".chip").forEach(function (b) {
      var t = b.dataset.target;
      var on = t === "all" ? allSelected() : !!state.targets[t];
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  async function sendCommand() {
    if (state.sending) return;
    var body = buildCommandBody();
    if (!body) { setMsg("지시 내용을 입력해 주세요.", "err"); return; }
    if (!state.demo && !state.cfg.token) {
      setMsg("먼저 GitHub 토큰을 연결해 주세요.", "err");
      openSetup();
      return;
    }
    state.sending = true;
    el.send.disabled = true;
    el.send.textContent = "게시 중…";
    setMsg("Issue #1에 올리는 중입니다…", "");
    try {
      var res;
      if (state.demo) {
        var now = new Date().toISOString();
        merge([{ id: ++state.demoSeq, created_at: now, body: body }]);
        res = { ok: true };
        demoReplies();
      } else {
        res = await api("/issues/" + ISSUE + "/comments", { method: "POST", body: { body: body } });
        if (!res.ok) throw new Error(describe(res));
        await res.json();
      }
      el.input.value = "";
      setMsg("게시했습니다. 피클들 회신을 기다립니다.", "ok");
      toast("명령을 게시했습니다", 2600);
      rushAll();
      setTimeout(function () { pull(true); }, 700);
      if (state.demo) setTimeout(function () { pull(true); }, 5000);
    } catch (e) {
      setMsg("전송 실패: " + e.message, "err");
    } finally {
      state.sending = false;
      updatePreview();
    }
  }

  function demoReplies() {
    var ids = selectedTargets();
    var now = Date.now();
    var names = { "1": "무삥", "2": "무뎅", "3": "무뚠", "4": "쏨땀", "5": "뮤즈", "6": "지티" };
    ids.forEach(function (id, i) {
      setTimeout(function () {
        merge([{
          id: ++state.demoSeq,
          created_at: new Date().toISOString(),
          body: "[" + id + "번] [방:1] 확인 — 지시 접수했습니다. 바로 반영하겠습니다."
        }]);
        analyse(); renderAll();
      }, 3000 + i * 2600);
    });
  }

  /* ── 화면 조작 ───────────────────────────────────────────── */
  function setTab(name) {
    state.tab = name;
    document.querySelectorAll(".segbtn").forEach(function (b) {
      var on = b.dataset.pane === name;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.getElementById("pane-stage").classList.toggle("on", name === "stage");
    document.getElementById("pane-command").classList.toggle("on", name === "command");
    try { history.replaceState(null, "", name === "command" ? "#command" : location.pathname + location.search); } catch (e) { /* 무시 */ }
    if (name === "command") setTimeout(function () { el.input.focus(); }, 60);
    if (name === "stage") layoutCursorsHome(false);
  }

  function showNotice(kind) {
    if (kind === "none") {
      el.noticeTxt.textContent = "🔑 GitHub 토큰이 이 기기에 없습니다. 한 번만 넣으면 소통창과 같은 설정을 함께 씁니다.";
    } else {
      el.noticeTxt.textContent = "⚠ 연결이 거부되었습니다. 토큰 권한·만료를 확인하고 다시 넣어 주세요.";
    }
    el.notice.classList.remove("hidden");
  }

  function setConn(kind, text) {
    el.conn.className = "conn " + kind;
    el.connTxt.textContent = text;
  }

  function setMsg(text, kind) {
    el.cmdMsg.textContent = text || "";
    el.cmdMsg.className = "msg" + (kind ? " " + kind : "");
  }

  function toast(msg, ms) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.classList.add("hidden"); }, ms || 2800);
  }

  function openSetup() {
    el.sRepo.value = state.cfg.repo || DEFAULT_REPO;
    el.sToken.value = state.cfg.token || "";
    el.setupMsg.textContent = "";
    el.setup.classList.remove("hidden");
    setTimeout(function () { el.sToken.focus(); }, 80);
  }
  function closeSetup() { el.setup.classList.add("hidden"); }

  function saveSetup() {
    var repo = (el.sRepo.value || "").trim().replace(/^\/+|\/+$/g, "");
    var token = (el.sToken.value || "").trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { el.setupMsg.textContent = "저장소는 owner/repo 형식으로 넣어 주세요."; el.setupMsg.className = "msg err"; return; }
    if (!token) { el.setupMsg.textContent = "토큰을 넣어 주세요."; el.setupMsg.className = "msg err"; return; }
    saveCfg({ repo: repo, token: token });
    closeSetup();
    state.authFailed = false;
    setConn("wait", "연결 중");
    pull(true);
    toast("연결했습니다");
  }

  /* ── 시간 표기 ───────────────────────────────────────────── */
  function two(n) { return (n < 10 ? "0" : "") + n; }
  function fmtClock(ms) {
    if (!ms) return "—";
    var d = new Date(ms);
    return two(d.getHours()) + ":" + two(d.getMinutes());
  }
  function fmtShort(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    return two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  }
  function rel(ms) {
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return "방금";
    if (s < 3600) return Math.floor(s / 60) + "분 전";
    if (s < 86400) return Math.floor(s / 3600) + "시간 전";
    return Math.floor(s / 86400) + "일 전";
  }
  function clean(s) {
    return String(s || "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "[이미지]")
      .replace(/[*_`>#|]/g, "")
      .replace(/^[-=]{3,}$/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* ── 초기화 ──────────────────────────────────────────────── */
  function stars() {
    var box = el.sky;
    for (var i = 0; i < 34; i++) {
      var s = document.createElement("i");
      s.className = "star";
      s.style.left = (Math.random() * 100).toFixed(2) + "%";
      s.style.top = (Math.random() * 62).toFixed(2) + "%";
      s.style.animationDelay = (-Math.random() * 6).toFixed(2) + "s";
      s.style.opacity = (0.18 + Math.random() * 0.55).toFixed(2);
      var sz = (Math.random() < 0.2 ? 3 : 2);
      s.style.width = s.style.height = sz + "px";
      box.appendChild(s);
    }
  }

  function bind() {
    el.stage = document.getElementById("stage");
    el.sky = document.getElementById("sky");
    el.core = document.getElementById("core");
    el.cursors = document.getElementById("cursors");
    el.cards = document.getElementById("cards");
    el.totalPct = document.getElementById("total-pct");
    el.totalMeta = document.getElementById("total-meta");
    el.arc = document.getElementById("gauge-arc");
    el.conn = document.getElementById("conn");
    el.connTxt = document.getElementById("conn-txt");
    el.stripSub = document.getElementById("strip-sub");
    el.nextPoll = document.getElementById("next-poll");
    el.refresh = document.getElementById("refresh");
    el.notice = document.getElementById("setup-notice");
    el.noticeTxt = document.getElementById("notice-txt");
    el.input = document.getElementById("cmd-input");
    el.preview = document.getElementById("preview");
    el.send = document.getElementById("send");
    el.cmdMsg = document.getElementById("cmd-msg");
    el.targets = document.getElementById("targets");
    el.history = document.getElementById("history");
    el.modal = document.getElementById("modal");
    el.modalTitle = document.getElementById("modal-title");
    el.modalMeta = document.getElementById("modal-meta");
    el.modalBody = document.getElementById("modal-body");
    el.modalPrev = document.getElementById("modal-prev");
    el.prevHead = document.getElementById("prev-head");
    el.sheet = document.getElementById("sheet");
    el.setup = document.getElementById("setup");
    el.sRepo = document.getElementById("s-repo");
    el.sToken = document.getElementById("s-token");
    el.setupMsg = document.getElementById("setup-msg");
    el.toast = document.getElementById("toast");

    document.querySelectorAll(".segbtn").forEach(function (b) {
      b.addEventListener("click", function () { setTab(b.dataset.pane); });
    });

    el.targets.addEventListener("click", function (e) {
      var b = e.target.closest(".chip");
      if (!b) return;
      var t = b.dataset.target;
      if (t === "all") {
        setTargets(!allSelected());
      } else {
        state.targets[t] = !state.targets[t];
        state.targets.all = allSelected();
        syncChips();
      }
      updatePreview();
    });

    el.input.addEventListener("input", updatePreview);
    el.input.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); sendCommand(); }
    });
    el.send.addEventListener("click", sendCommand);
    el.refresh.addEventListener("click", function () { state.authFailed = false; pull(true); });
    document.getElementById("open-setup").addEventListener("click", openSetup);
    document.getElementById("setup-save").addEventListener("click", saveSetup);
    document.getElementById("setup-close").addEventListener("click", closeSetup);
    document.getElementById("setup-cancel").addEventListener("click", closeSetup);
    document.getElementById("modal-close").addEventListener("click", closeModal);
    el.modal.addEventListener("click", function (e) { if (e.target === el.modal) closeModal(); });
    el.setup.addEventListener("click", function (e) { if (e.target === el.setup) closeSetup(); });

    P.AGENTS.forEach(function (a) {
      var n = document.getElementById("node-" + a.id);
      if (!n) return;
      n.addEventListener("click", function () { openReport(a.id); });
      n.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openReport(a.id); }
      });
    });
    el.core.addEventListener("click", function () {
      if (state.tab !== "stage") setTab("stage");
      if (state.analysis) {
        var a = state.analysis;
        openReport(a.agents.slice().sort(function (x, y) { return y.pct - x.pct; })[0].id);
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeModal(); closeSetup(); }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) pull(false);
    });
  }

  function tick() {
    if (document.hidden) return;
    state.countdown = Math.max(0, state.countdown - 1);
    el.nextPoll.textContent = state.authFailed ? "정지" : state.countdown + "s";
    if (state.countdown === 0) {
      state.countdown = POLL_MS / 1000;
      if (!state.authFailed) pull(false);
    }
  }

  function boot() {
    bind();
    stars();
    loadCfg();
    buildCards();
    buildCursors();
    updatePreview();
    syncChips();
    renderAll();

    if (state.demo) {
      setConn("live", "데모");
      merge(demoComments());
      analyse();
      renderAll();
      el.notice.classList.add("hidden");
    } else if (state.cfg.token) {
      pull(true);
    } else {
      setConn("wait", "토큰 없음");
      showNotice("none");
    }

    setInterval(tick, 1000);

    if (/command/.test(location.hash) || /[?&]tab=command\b/.test(location.search)) {
      setTab("command");
    }

    if ("serviceWorker" in navigator && location.protocol === "https:") {
      // 이전 버전 서비스워커가 돌고 있었으면, 새 버전이 화면을 넘겨받는 순간 한 번만
      // 새로 불러 와서 배포된 관제탑(5번 자리 포함)을 바로 보여 준다.
      var hadSW = !!navigator.serviceWorker.controller;
      var swReloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", function () {
        if (!hadSW || swReloading) return;
        swReloading = true;
        location.reload();
      });
      navigator.serviceWorker.register("./sw.js").catch(function () {});
    }
  }

  /* 화면 오류 수집(검증·문의용, 눈에 띄지 않게) */
  window.__ctrlErrors = [];
  window.addEventListener("error", function (e) {
    window.__ctrlErrors.push(String(e.message || e.error));
  });
  window.addEventListener("unhandledrejection", function (e) {
    window.__ctrlErrors.push("unhandled: " + String(e.reason));
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
