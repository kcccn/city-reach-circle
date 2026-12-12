import {
  MS, S, LANDMARK_STATION_MAP, $, bridge, fmt1, showToast,
  gcj02ToWgs84, lineStatusAt, metroCrowdAt
} from "./state.js";
import { hideTooltip } from "./ui.js";

/* ================= Dijkstra (24h Timetable-Aware) ================= */
export function dijkstra(entries, tMin) {
  const useT = typeof tMin === "number" ? tMin : MS.timeMin;
  const crowd = metroCrowdAt(useT);
  const n = S.states.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const hD = [], hS = [];

  // Precompute line open status & headway wait at tMin
  const lineCache = new Map();
  function getLS(ln) {
    let v = lineCache.get(ln);
    if (!v) { v = lineStatusAt(ln, useT); lineCache.set(ln, v); }
    return v;
  }

  function push(s, d) {
    hD.push(d); hS.push(s);
    let i = hD.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hD[p] <= hD[i]) break;
      const td = hD[p]; hD[p] = hD[i]; hD[i] = td;
      const ts = hS[p]; hS[p] = hS[i]; hS[i] = ts;
      i = p;
    }
  }
  function pop() {
    const topD = hD[0], topS = hS[0];
    const lastD = hD.pop(), lastS = hS.pop();
    if (hD.length) {
      hD[0] = lastD; hS[0] = lastS;
      let i = 0;
      const len = hD.length;
      for (;;) {
        let l = i * 2 + 1, r = l + 1, small = i;
        if (l < len && hD[l] < hD[small]) small = l;
        if (r < len && hD[r] < hD[small]) small = r;
        if (small === i) break;
        const td = hD[i]; hD[i] = hD[small]; hD[small] = td;
        const ts = hS[i]; hS[i] = hS[small]; hS[small] = ts;
        i = small;
      }
    }
    return [topD, topS];
  }

  const baseBoarding = S.graph.params.boarding_sec || 210;
  let openLines = 0;
  for (let i = 0; i < entries.length; i++) {
    const en = entries[i];
    if (!isFinite(en.distSec)) continue;
    const ls = getLS(S.states[en.state].line);
    if (!ls.open) continue;
    openLines++;
    // Replace static boarding with time-aware boarding + real headway wait
    const dSec = (en.distSec - baseBoarding) + crowd.boardingSec + ls.waitSec;
    if (dSec < dist[en.state]) {
      dist[en.state] = dSec;
      prev[en.state] = -1;
      push(en.state, dSec);
    }
  }

  while (hD.length) {
    const cur = pop();
    const curD = cur[0], curS = cur[1];
    if (curD > dist[curS]) continue;
    const curLine = S.states[curS].line;
    const list = S.adj[curS];
    for (let i = 0; i < list.length; i++) {
      const to = list[i][0];
      let w = list[i][1];
      const toLine = S.states[to].line;
      if (toLine !== curLine) {
        const lsTo = getLS(toLine);
        if (!lsTo.open) continue;
        // Base transfer includes ~120s avg wait; adjust by real headway wait & peak crowd walk
        const walkPart = Math.max(75, w - 120) * crowd.transferWalkMult;
        w = walkPart + lsTo.waitSec;
      }
      const nd = curD + w;
      if (nd < dist[to]) {
        dist[to] = nd;
        prev[to] = curS;
        push(to, nd);
      }
    }
  }

  // Zero-transfer-penalty visual wave clock (true rail speeds, instant transfer branching)
  const waveDist = new Float64Array(n).fill(Infinity);
  hD.length = 0; hS.length = 0;
  for (let i = 0; i < entries.length; i++) {
    const en = entries[i];
    if (!isFinite(en.distSec)) continue;
    const ls = getLS(S.states[en.state].line);
    if (!ls.open) continue;
    const wSec = Math.max(0, en.distSec - baseBoarding);
    if (wSec < waveDist[en.state]) {
      waveDist[en.state] = wSec;
      push(en.state, wSec);
    }
  }
  while (hD.length) {
    const cur = pop();
    const curD = cur[0], curS = cur[1];
    if (curD > waveDist[curS]) continue;
    const curLine = S.states[curS].line;
    const list = S.adj[curS];
    for (let i = 0; i < list.length; i++) {
      const to = list[i][0];
      let w = list[i][1];
      const toLine = S.states[to].line;
      if (toLine !== curLine) {
        if (!getLS(toLine).open) continue;
        w = 0;
      }
      const nd = curD + w;
      if (nd < waveDist[to]) {
        waveDist[to] = nd;
        push(to, nd);
      }
    }
  }

  const params = S.graph.params;
  const T = new Float32Array(S.graph.stations.length).fill(Infinity);
  const waveT = new Float32Array(S.graph.stations.length).fill(Infinity);
  const best = new Int32Array(S.graph.stations.length).fill(-1);
  for (let s = 0; s < S.stationStates.length; s++) {
    const arr = S.stationStates[s];
    let bd = Infinity, bs = -1, bw = Infinity;
    for (let i = 0; i < arr.length; i++) {
      const st = arr[i];
      if (dist[st] < bd) { bd = dist[st]; bs = st; }
      if (waveDist[st] < bw) bw = waveDist[st];
    }
    if (bs >= 0 && isFinite(bd)) {
      T[s] = (bd + params.egress_sec) / 60;
      best[s] = bs;
    }
    if (isFinite(bw)) waveT[s] = bw / 60;
  }
  return { T, dist, waveT, prev, best, entries, openLines };
}

/* ================= 起点（逐站 30 分钟局部步行场反查） ================= */
// Returns walk entries [{sid, w(min)}] sorted by w for ALL stations whose patch covers (lon,lat)
export function patchLookup(lngWgs, latWgs) {
  const out = [];
  if (!S.PATCH || !S.stMX) return out;
  const mx = lngWgs * S.PCOS * 111320, my = latWgs * 111320;
  const half = S.PHALF * S.PCELL, PS2 = S.PS * S.PS;
  for (let s = 0; s < S.stMX.length; s++) {
    const dx = mx - S.stMX[s], dy = my - S.stMY[s];
    if (dx <= -half || dx >= half || dy <= -half || dy >= half) continue;
    const i = Math.floor((dx + half) / S.PCELL);
    const j = Math.floor((half - dy) / S.PCELL);
    const v = S.PATCH[s * PS2 + j * S.PS + i];
    if (v === 255) continue;
    out.push({ sid: s, w: v * S.PSTEP, i, j });
  }
  out.sort((a, b) => a.w - b.w);
  return out;
}

export function entriesFromGrid(list) {
  const boarding = S.graph.params.boarding_sec;
  const out = [];
  if (!list) return out;
  // C 集合：30 分钟步行可达的全部车站都作为备选起点；
  // 各站初始时间 = 步行到该站的时间 + 进站候车，之后按并集取最小到达时间。
  for (let k = 0; k < list.length; k++) {
    if (list[k].w > 30) continue;
    const ss = S.stationStates[list[k].sid];
    for (let i = 0; i < ss.length; i++) out.push({ state: ss[i], distSec: list[k].w * 60 + boarding });
  }
  return out;
}

export function entriesFromStation(sid) {
  const boarding = S.graph.params.boarding_sec;
  return S.stationStates[sid].map(st => ({ state: st, distSec: boarding }));
}

/* ====== 选点 -> 30 分钟步行可达的地铁站（直线连接） ====== */
export function buildReachStations() {
  S.reachStations = null;
  const o = MS.origin;
  if (!o || o.type !== "point" || !S.PATCH || !S.graph) return;
  const out = [];
  const list = patchLookup(o.wgs[0], o.wgs[1]);
  for (let k = 0; k < list.length; k++) {
    if (list[k].w <= 30) out.push(list[k]);
  }
  out.sort((a, b) => a.w - b.w);
  S.reachStations = out;
}

export function computeIsochrone() {
  if (!MS.origin) { S.iso = null; return; }
  let entries;
  if (MS.origin.type === "station" && MS.origin.sid >= 0) entries = entriesFromStation(MS.origin.sid);
  else entries = entriesFromGrid(patchLookup(MS.origin.wgs[0], MS.origin.wgs[1]));
  if (!entries.length) { S.iso = null; return false; }
  S.iso = dijkstra(entries);
  // Walking out directly from the origin station shouldn't pay boarding+headway+egress penalty
  if (MS.origin.type === "station" && MS.origin.sid >= 0) {
    S.iso.T[MS.origin.sid] = 0;
  }
  return true;
}

export function setPillName(name) {
  const c = $("#cityNameText"), o = $("#originNameText");
  const manifest = bridge().manifest;
  const cityLabel = (S.graph && S.graph.city_name) || (manifest && manifest.city_name) || "北京";
  if (c) c.textContent = cityLabel;
  if (o) o.textContent = name;
}

export function firstStopDotGcj(sid) {
  if (S.graph && S.graph.stop_dots) {
    for (let i = 0; i < S.graph.stop_dots.length; i++) {
      const sd = S.graph.stop_dots[i];
      if (sd[2] === sid) return [sd[0], sd[1]];
    }
  }
  return S.graph.stations[sid].gcj.slice();
}

export function nearestStopDotGcj(sid, refGcj, lidx) {
  if (S.graph && S.graph.stop_dots) {
    const dist2 = (sd) => {
      if (!refGcj) return 0;
      const dx = (sd[0] - refGcj[0]) * (S.PCOS || 0.766), dy = sd[1] - refGcj[1];
      return dx * dx + dy * dy;
    };
    if (lidx >= 0) {
      let best = null, bd = Infinity;
      for (let i = 0; i < S.graph.stop_dots.length; i++) {
        const sd = S.graph.stop_dots[i];
        if (sd[2] !== sid || sd[3] !== lidx) continue;
        const dd = dist2(sd);
        if (dd < bd) { bd = dd; best = [sd[0], sd[1]]; }
      }
      if (best) return best;
    }
    let best = null, bd = Infinity;
    for (let i = 0; i < S.graph.stop_dots.length; i++) {
      const sd = S.graph.stop_dots[i];
      if (sd[2] !== sid) continue;
      if (!refGcj) return [sd[0], sd[1]];
      const dd = dist2(sd);
      if (dd < bd) { bd = dd; best = [sd[0], sd[1]]; }
    }
    if (best) return best;
  }
  return S.graph.stations[sid].gcj.slice();
}

export function nearestStopDotScreen(sid, refPx) {
  if (S.screenStopDots) {
    let best = null, bd = Infinity;
    for (let i = 0; i < S.screenStopDots.length; i++) {
      const sd = S.screenStopDots[i];
      if (sd[2] !== sid) continue;
      if (!refPx) return [sd[0], sd[1]];
      const dx = sd[0] - refPx[0], dy = sd[1] - refPx[1];
      const dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; best = [sd[0], sd[1]]; }
    }
    if (best) return best;
  }
  return S.screenStations ? S.screenStations[sid] : null;
}

export function setOriginLandmark(lm, silent) {
  const stName = LANDMARK_STATION_MAP[lm.id];
  const matched = stName ? S.graph.stations.find(s => s.name === stName) : null;
  if (matched) {
    const g = firstStopDotGcj(matched.id);
    MS.origin = {
      type: "station",
      name: lm.name,
      gcj: g,
      wgs: gcj02ToWgs84(g[0], g[1]),
      sid: matched.id
    };
  } else {
    MS.origin = {
      type: "landmark",
      name: lm.name,
      gcj: lm.gcj.slice(),
      wgs: lm.wgs.slice(),
      sid: -1
    };
  }
  setPillName(lm.name);
  afterOriginChange(silent);
}

export function setOriginStation(sid, snapGcj) {
  const s = S.graph.stations[sid];
  const g = snapGcj ? [snapGcj[0], snapGcj[1]] : firstStopDotGcj(sid);
  MS.origin = {
    type: "station",
    name: s.name + "站",
    gcj: g,
    wgs: gcj02ToWgs84(g[0], g[1]),
    sid
  };
  setPillName(MS.origin.name);
  afterOriginChange(false);
}

export function setOriginPoint(lngWgs, latWgs, gcjLng, gcjLat) {
  const list = patchLookup(lngWgs, latWgs);
  const entries = entriesFromGrid(list);
  if (!entries.length) {
    showToast("这里附近没有可步行到达的地铁站，换个位置试试");
    return;
  }
  let nearSid = list[0].sid, nearW = list[0].w;
  MS.origin = {
    type: "point",
    name: "地图位置",
    gcj: [gcjLng, gcjLat],
    wgs: [lngWgs, latWgs],
    sid: -1,
    nearSid,
    nearW
  };
  setPillName("地图选点");
  afterOriginChange(false);
}

export function afterOriginChange(silent) {
  S.hoverRoute = null;
  computeIsochrone();
  buildReachStations();
  updateOriginMeta();
  MS.rebuildPending = true;
  S.staticDirty = true;
  if (!silent) hideTooltip();
}

export function updateOriginMeta() {
  const el = $("#originMeta");
  const o = MS.origin;
  if (!el) return;
  if (!o) { el.textContent = "请选择起点"; el.hidden = false; return; }
  let html = "";
  const list = patchLookup(o.wgs[0], o.wgs[1]);
  const near = list.length ? { sid: list[0].sid, w: list[0].w } : { sid: -1, w: Infinity };
  let n15 = 0, n30 = 0;
  for (let k = 0; k < list.length; k++) {
    if (list[k].w <= 15) n15++;
    if (list[k].w <= 30) n30++;
  }
  if (o.type === "station") {
    html = "起点：<b>" + o.name + "</b> · 直接进站";
  } else if (near.sid >= 0 && isFinite(near.w)) {
    html = "起点：<b>" + o.name + "</b> · 最近 " + S.graph.stations[near.sid].name + "站 " +
      fmt1(near.w) + " 分钟 · 15 分钟内 <b>" + n15 + "</b> 站 · 30 分钟内 <b>" + n30 + "</b> 站";
  } else {
    html = "起点：<b>" + o.name + "</b> · 附近无可达地铁站";
  }
  el.innerHTML = html;
  el.hidden = false;
}
