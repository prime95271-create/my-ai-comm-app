/* AI 공동 소통창 · 관제탑 데이터 해석기
 * Issue #1 댓글 배열을 읽어 피클별 상태·진행률을 계산한다.
 * 브라우저에서는 window.PickleParse, Node에서는 module.exports 로 쓴다.
 * (같은 코드를 테스트에서 그대로 불러 검증하기 위한 분리)
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PickleParse = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var AGENTS = [
    { id: "1", name: "무삥", role: "대장 · 총괄 지휘", color: "#ffc857" },
    { id: "2", name: "무뎅", role: "집필 · 카피", color: "#35d6c0" },
    { id: "3", name: "무뚠", role: "검증 · 비평", color: "#a78bfa" },
    { id: "4", name: "쏨땀", role: "구간 점검", color: "#ff7a8a" },
    { id: "5", name: "뮤즈", role: "영감 · 아이디어", color: "#5b8cff" },
    { id: "6", name: "지티", role: "원고 검토 · 편집", color: "#61e5ff" }
  ];

  var LEAD_RE = /^\s*\[(방\s*:\s*\d+|PC|나|\d+\s*번)\]\s*/;

  function stripLeads(body) {
    var s = String(body || "").replace(/\r\n/g, "\n");
    var tags = [], m;
    for (var i = 0; i <= AGENTS.length; i++) {
      m = LEAD_RE.exec(s);
      if (!m) break;
      tags.push(m[1]);
      s = s.slice(m[0].length);
    }
    return { tags: tags, rest: s.replace(/^\s+/, "") };
  }

  function kindOf(tags) {
    var agent = null, human = false;
    tags.forEach(function (t) {
      if (/^(PC|나)$/.test(t)) human = true;
      var a = /^(\d+)\s*번$/.exec(t);
      if (a) agent = a[1];
    });
    if (agent) return { kind: "agent", agent: agent };
    if (human) return { kind: "human", agent: null };
    return { kind: "etc", agent: null };
  }

  function ts(c) {
    var t = Date.parse(c && (c.created_at || c.updated_at) || "");
    return isNaN(t) ? 0 : t;
  }

  function headOf(text, n) {
    return String(text || "").replace(/\s+/g, " ").slice(0, n || 220);
  }

  /* ── 한 보고의 단계 판정 ──────────────────────────────────── */
  function stageOf(text) {
    var s = headOf(text, 260);
    var raw = String(text || "");
    // 표·소제목·굵은 글씨로 짜인 긴 글은 그 자체가 보고서다.
    var structured = raw.length >= 280 &&
      (/^\s*#{1,4}\s/m.test(raw) || /^\s*\|/m.test(raw) || (raw.match(/\*\*/g) || []).length >= 4);

    // 명시적 진행률: "진행률 60%", "60% 완료" 같은 형태만 인정한다.
    var pct = null;
    var pm = /진행\s*(?:률)?\s*[:：]?\s*(\d{1,3})\s*%/.exec(s) ||
             /(\d{1,3})\s*%\s*(?:완료|진행|달성)/.exec(s);
    if (pm) {
      var v = parseInt(pm[1], 10);
      if (v >= 0 && v <= 100) pct = v;
    }

    if (/✅/.test(s) || /(^|\s|\[)완료\s*[:：]/.test(s) || /모두\s*완료|전부\s*완료/.test(s)) {
      return { stage: "done", label: "완료", pct: 100, base: 100 };
    }
    if (/중간\s*보고/.test(s)) {
      return { stage: "mid", label: "중간 보고", pct: pct, base: 62 };
    }
    if (structured) {
      return { stage: "report", label: "보고 제출", pct: pct, base: 78 };
    }
    if (/1차|2차|목록|제출|검수\s*결과|보고\s*$|보고합니다|보고드립니다|업로드/.test(s)) {
      return { stage: "report", label: "보고 제출", pct: pct, base: 78 };
    }
    if (/착수|시작|이어받|바로\s*.{0,8}(하|진행)|확인했습니다|확인\s*—|맞추겠|반영하겠/.test(s)) {
      return { stage: "working", label: "작업 착수", pct: pct, base: 35 };
    }
    if (/대기|보류|기다리|확정되시면|방향.{0,6}정해\s*주시/.test(s)) {
      return { stage: "waiting", label: "대기", pct: pct, base: 12 };
    }
    return { stage: "working", label: "작업 중", pct: pct, base: 40 };
  }

  function statusLabel(stage) {
    if (stage === "done") return "완료";
    if (stage === "waiting") return "대기";
    return "작업중";
  }

  function dayKey(ms) {
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  /* ── 전체 해석 ────────────────────────────────────────────── */
  function analyze(comments, nowMs) {
    var now = nowMs || Date.now();
    var list = (comments || []).slice().sort(function (a, b) { return (ts(a) - ts(b)) || (a.id - b.id); });

    var humanLast = 0, humanLastBody = "", humanLastAt = 0;
    var today = dayKey(now);
    // 지시가 누구에게 간 것인지: [방:N] 이 있으면 그 번호만, 없으면 전체
    var orderFor = {};
    AGENTS.forEach(function (a) { orderFor[a.id] = 0; });

    list.forEach(function (c) {
      var p = stripLeads(c.body);
      var k = kindOf(p.tags);
      c._kind = k.kind;
      c._agent = k.agent;
      c._rest = p.rest;
      c._ts = ts(c);
      if (k.kind === "human") {
        var rooms = [];
        p.tags.forEach(function (t) {
          var m = /^방\s*:\s*(\d+)$/.exec(t);
          if (m) rooms.push(m[1]);
        });
        if (!rooms.length) rooms = AGENTS.map(function (a) { return a.id; });
        rooms.forEach(function (id) {
          if (orderFor[id] != null && c._ts > orderFor[id]) orderFor[id] = c._ts;
        });
        if (c._ts >= humanLast) {
          humanLast = c._ts;
          humanLastBody = p.rest;
          humanLastAt = c._ts;
        }
      }
    });

    var agents = AGENTS.map(function (a) {
      var mine = list.filter(function (c) { return c._kind === "agent" && c._agent === a.id; });
      var last = mine.length ? mine[mine.length - 1] : null;
      var todayCount = mine.filter(function (c) { return dayKey(c._ts) === today; }).length;
      var out = {
        id: a.id, name: a.name, role: a.role, color: a.color,
        status: "대기", stage: "none", stageLabel: "보고 없음",
        pct: 0, lastAt: 0, lastBody: "", countToday: todayCount,
        waitingForOrder: false, recent: []
      };

      out.recent = mine.slice(-3).reverse().map(function (c) {
        return { id: c.id, at: c._ts, body: c._rest, html_url: c.html_url || "" };
      });

      if (!last) {
        out.stageLabel = "보고 없음";
        return out;
      }

      out.lastAt = last._ts;
      out.lastBody = last._rest;

      if (orderFor[a.id] && last._ts < orderFor[a.id]) {
        // 이 피클에게 온 마지막 지시 이후 아직 회신이 없다 → 새 지시 대기
        out.status = "대기";
        out.stage = "waiting";
        out.stageLabel = "새 지시 대기";
        out.pct = 8;
        out.waitingForOrder = true;
        return out;
      }

      var st = stageOf(last._rest);
      out.stage = st.stage;
      out.stageLabel = st.label;
      out.status = statusLabel(st.stage);
      out.pct = (st.pct != null) ? st.pct : st.base;
      return out;
    });

    var total = Math.round(agents.reduce(function (s, a) { return s + a.pct; }, 0) / agents.length);
    var replied = agents.filter(function (a) { return !a.waitingForOrder && a.lastAt; }).length;

    return {
      agents: agents,
      total: total,
      replied: replied,
      totalAgents: agents.length,
      lastHuman: humanLastAt ? { at: humanLastAt, body: humanLastBody } : null,
      orders: orderFor,
      count: list.length,
      updatedAt: now
    };
  }

  return {
    AGENTS: AGENTS,
    analyze: analyze,
    stageOf: stageOf,
    stripLeads: stripLeads,
    kindOf: kindOf,
    ts: ts
  };
});
