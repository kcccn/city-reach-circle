import { METRO_CITIES, MS, S, $, bridge, fmtInt, showToast, merc } from "./state.js";
import { setOriginLandmark } from "./router.js";
import { focusMetroCity } from "./ui.js";

/* ================= 数据加载与索引 ================= */
export function ensureData(cityId) {
  const cid = METRO_CITIES[cityId] ? cityId : (MS.cityId || "bj");
  if (S.cityCache.has(cid)) {
    const cached = S.cityCache.get(cid);
    if (S.loadedCityId === cid && S.graph) return Promise.resolve();
    S.loadedCityId = cid;
    S.graph = cached.graph;
    buildIndex(cached.patchBuf);
    return Promise.resolve();
  }
  const base = METRO_CITIES[cid].dataBase;
  const ver = "20261212a";
  const p = Promise.all([
    fetch(base + "metro_graph.json?v=" + ver, { cache: "no-cache" }).then(r => {
      if (!r.ok) throw new Error("metro_graph.json " + r.status);
      return r.json();
    }),
    fetch(base + "station_patches.bin.gz?v=" + ver).then(async r => {
      if (!r.ok) throw new Error("station_patches.bin.gz " + r.status);
      if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream unsupported");
      const ds = r.body.pipeThrough(new DecompressionStream("gzip"));
      return new Response(ds).arrayBuffer();
    })
  ]).then(res => {
    const patchBuf = new Uint8Array(res[1]);
    S.cityCache.set(cid, { graph: res[0], patchBuf });
    if (MS.cityId !== cid) return;
    S.loadedCityId = cid;
    S.graph = res[0];
    buildIndex(patchBuf);
  }).catch(err => {
    console.error("[metro] data load failed", cid, err);
    if (S.loadPromise === p) S.loadPromise = null;
    showToast("地铁数据加载失败，请通过本地静态服务器打开页面");
    throw err;
  });
  S.loadPromise = p;
  return p;
}

export function buildIndex(patchBuf) {
  let i, s, ln, k;

  // ---- Per-station 30-min walk patches @ 31.25 m -> global metric grid ----
  const pc = S.graph.patch;
  S.PS = pc.size; S.PHALF = S.PS / 2; S.PSTEP = pc.step_min; S.PCOS = pc.cos_lat;
  S.PCELL = (2 * pc.half_m) / S.PS;
  S.PATCH = patchBuf;
  S.GRID_DLON = S.PCELL / (S.PCOS * 111320);
  S.GRID_DLAT = S.PCELL / 111320;
  // Global extent = union of every station's 30-min patch, not the legacy
  // 512x448 urban bbox — otherwise outlying stations (大兴机场/燕山/房山) get clipped.
  const halfLon = pc.half_m / (S.PCOS * 111320);
  const halfLat = pc.half_m / 111320;
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (s = 0; s < S.graph.stations.length; s++) {
    const w = S.graph.stations[s].wgs;
    if (w[0] < minLon) minLon = w[0];
    if (w[0] > maxLon) maxLon = w[0];
    if (w[1] < minLat) minLat = w[1];
    if (w[1] > maxLat) maxLat = w[1];
  }
  S.GRID_LON0 = minLon - halfLon;
  S.GRID_LAT1 = maxLat + halfLat;
  S.GRID_W = Math.round((maxLon + halfLon - S.GRID_LON0) / S.GRID_DLON) + 1;
  S.GRID_H = Math.round((S.GRID_LAT1 - (minLat - halfLat)) / S.GRID_DLAT) + 1;
  S.N_PIX = S.GRID_W * S.GRID_H;
  S.gridEdgeBB = [
    S.GRID_LON0 - S.GRID_DLON / 2,
    S.GRID_LAT1 - (S.GRID_H - 1) * S.GRID_DLAT - S.GRID_DLAT / 2,
    S.GRID_LON0 + (S.GRID_W - 1) * S.GRID_DLON + S.GRID_DLON / 2,
    S.GRID_LAT1 + S.GRID_DLAT / 2
  ];
  S.glTexBuf = new Uint8Array(S.N_PIX);
  S.walkTexBuf = new Uint8Array(S.N_PIX);
  S.walkMin = new Uint8Array(S.N_PIX);
  S.timeGrid = new Float32Array(S.N_PIX);
  S.pixelAreaKm2 = (S.PCELL / 1000) * (S.PCELL / 1000);

  // Keep each line's OSM track chunks exactly as the base map draws them.
  // Hover routes chain chunks between boarding/alighting stops and slice their real geometry.
  S.lineByName = new Map();
  for (s = 0; s < S.graph.lines.length; s++) {
    const lnObj = S.graph.lines[s];
    S.lineByName.set(lnObj.name, lnObj);
    lnObj._chunks = (lnObj.tracks || []).map(tr => ({ pts: tr.c, e0: tr.s[0], e1: tr.s[1] }));
    lnObj._near = new Map();
  }

  const nSt = S.graph.stations.length;
  S.stMX = new Float64Array(nSt); S.stMY = new Float64Array(nSt);
  S.stGX = new Int32Array(nSt); S.stGY = new Int32Array(nSt);
  for (s = 0; s < nSt; s++) {
    const w = S.graph.stations[s].wgs;
    S.stMX[s] = w[0] * S.PCOS * 111320;
    S.stMY[s] = w[1] * 111320;
    S.stGX[s] = Math.round((w[0] - S.GRID_LON0) / S.GRID_DLON);
    S.stGY[s] = Math.round((S.GRID_LAT1 - w[1]) / S.GRID_DLAT);
  }

  // Static per-station-patch walkshed (0..30 min at S.PSTEP = 0.125 min = 7.5s per step), computed once
  S.walkMin.fill(255);
  const PS2 = S.PS * S.PS;
  for (s = 0; s < nSt; s++) {
    const base = s * PS2, gx0 = S.stGX[s] - S.PHALF, gy0 = S.stGY[s] - S.PHALF;
    for (let j = 0; j < S.PS; j++) {
      const gy = gy0 + j;
      if (gy < 0 || gy >= S.GRID_H) continue;
      const rowBase = gy * S.GRID_W;
      for (let ii = 0; ii < S.PS; ii++) {
        const gx = gx0 + ii;
        if (gx < 0 || gx >= S.GRID_W) continue;
        const v = S.PATCH[base + j * S.PS + ii];
        if (v === 255) continue;
        const idx = rowBase + gx;
        if (v < S.walkMin[idx]) S.walkMin[idx] = v;
      }
    }
  }
  for (i = 0; i < S.N_PIX; i++) {
    const v = S.walkMin[i];
    S.walkTexBuf[i] = (v === 255 || v > 240) ? 255 : v;
  }

  S.states = [];
  S.stationStates = [];
  S.stateKey = new Map();
  for (s = 0; s < S.graph.stations.length; s++) {
    const arr = [];
    const station = S.graph.stations[s];
    for (i = 0; i < station.lines.length; i++) {
      ln = station.lines[i];
      k = s + "|" + ln;
      if (S.stateKey.has(k)) { arr.push(S.stateKey.get(k)); continue; }
      S.stateKey.set(k, S.states.length);
      arr.push(S.states.length);
      S.states.push({ sid: s, line: ln });
    }
    S.stationStates.push(arr);
  }
  S.adj = new Array(S.states.length);
  for (i = 0; i < S.adj.length; i++) S.adj[i] = [];

  for (i = 0; i < S.graph.edges.length; i++) {
    const e = S.graph.edges[i];
    const a = S.stateKey.get(e[0] + "|" + e[2]);
    const b = S.stateKey.get(e[1] + "|" + e[2]);
    if (a === undefined || b === undefined) continue;
    S.adj[a].push([b, e[3]]);
  }
  for (i = 0; i < S.graph.transfers.length; i++) {
    const e = S.graph.transfers[i];
    const a = S.stateKey.get(e[0] + "|" + e[1]);
    const b = S.stateKey.get(e[0] + "|" + e[2]);
    if (a === undefined || b === undefined) continue;
    S.adj[a].push([b, e[3]]);
  }

  S.offCanvas = document.createElement("canvas");
  S.offCanvas.width = S.GRID_W;
  S.offCanvas.height = S.GRID_H;
  S.offCtx = S.offCanvas.getContext("2d", { willReadFrequently: true });
  S.offImage = S.offCtx.createImageData(S.GRID_W, S.GRID_H);
  prepareRenderCache();

  S.iso = null;
  S.hoverRoute = null;
  S.reachStations = null;
  S.staticProj = null;
  S.lastStaticKey = "";
  S.staticDirty = true;
  S.smoothTmp = null;

  updateAboutText();

  // 起点：优先沿用驾车模式当前地标（北京），其余城市取该城默认地标
  const cityCfg = METRO_CITIES[MS.cityId] || METRO_CITIES.bj;
  let lm = S.graph.landmarks[0];
  const wantId = MS.pendingDriveId || (MS.cityId === "bj" ? bridge().state.originId : cityCfg.defaultOriginId);
  for (i = 0; i < S.graph.landmarks.length; i++) {
    if (S.graph.landmarks[i].id === wantId) { lm = S.graph.landmarks[i]; break; }
    if (!MS.pendingDriveId && S.graph.landmarks[i].id === cityCfg.defaultOriginId) lm = S.graph.landmarks[i];
  }
  MS.pendingDriveId = null;
  setOriginLandmark(lm, true);

  MS.rebuildPending = true;
  MS.projDirty = true;
  if (MS.active && MS.mapReady) focusMetroCity(MS.cityId);
}

export function updateAboutText() {
  const p = $("#aboutMetroP");
  if (!p || !S.graph) return;
  let ent = 0;
  S.graph.stations.forEach(st => { ent += st.n_ent || 0; });
  const cityLabel = S.graph.city_name || "北京";
  p.innerHTML = "「" + cityLabel + "地铁等时」基于 OpenStreetMap 真实步行路网与运营轨交数据（覆盖 <b>" +
    S.graph.lines.length + "</b> 条运营轨交线路与 <b>" + fmtInt(ent) + "</b> 个真实出入口）。" +
    "「等时圈」按门到门计算：步行到站 + 候车 + 乘车 + 换乘 + 出站步行；「步行圈」展示全网各站沿真实路网 3–30 分钟的可达覆盖。" +
    "地图选点后以 30 分钟内步行可达的全部车站为备选起点、可达范围取并集；" +
    "开启「查路线」后悬停可达区域会高亮完整路径：进站步行 → 乘车线路 → 出站步行。" +
    "数据：© OpenStreetMap contributors (ODbL)。";
  p.hidden = false;
}

function ptKey(pt) {
  return Math.round(pt[0] * 1e5) + "," + Math.round(pt[1] * 1e5);
}

function stitchTracks(tracks) {
  const unused = [];
  for (let i = 0; i < tracks.length; i++) {
    const c = tracks[i].c;
    if (c && c.length >= 2) unused.push(c.slice());
  }
  const chains = [];
  while (unused.length) {
    let cur = unused.shift();
    let changed = true;
    while (changed) {
      changed = false;
      const k0 = ptKey(cur[0]), k1 = ptKey(cur[cur.length - 1]);
      for (let idx = 0; idx < unused.length; idx++) {
        const seg = unused[idx];
        const s0 = ptKey(seg[0]), s1 = ptKey(seg[seg.length - 1]);
        if (s0 === k1) {
          for (let q = 1; q < seg.length; q++) cur.push(seg[q]);
          unused.splice(idx, 1); changed = true; break;
        } else if (s1 === k1) {
          for (let q = seg.length - 2; q >= 0; q--) cur.push(seg[q]);
          unused.splice(idx, 1); changed = true; break;
        } else if (s1 === k0) {
          cur = seg.slice(0, -1).concat(cur);
          unused.splice(idx, 1); changed = true; break;
        } else if (s0 === k0) {
          const rev = [];
          for (let q = seg.length - 1; q >= 1; q--) rev.push(seg[q]);
          cur = rev.concat(cur);
          unused.splice(idx, 1); changed = true; break;
        }
      }
    }
    chains.push(cur);
  }
  return chains;
}

function projChain(pts, g, kx, ky) {
  const gx = g[0] * kx, gy = g[1] * ky;
  let bd = Infinity, bp = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0] * kx, ay = pts[i][1] * ky;
    const bx = pts[i + 1][0] * kx, by = pts[i + 1][1] * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = 0;
    if (L2 > 0) t = Math.max(0, Math.min(1, ((gx - ax) * dx + (gy - ay) * dy) / L2));
    const qx = ax + t * dx, qy = ay + t * dy;
    const dd = (gx - qx) * (gx - qx) + (gy - qy) * (gy - qy);
    if (dd < bd) { bd = dd; bp = i + t; }
  }
  return { pos: bp, dist: Math.sqrt(bd) };
}

function interpAt(pts, p) {
  const n = pts.length;
  p = Math.max(0, Math.min(n - 1, p));
  const i = Math.floor(p), f = p - i;
  if (i >= n - 1) return [pts[n - 1][0], pts[n - 1][1]];
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f];
}

function sliceChain(pts, pa, pb) {
  const out = [interpAt(pts, pa)];
  const start = Math.floor(pa) + 1;
  const end = Math.floor(pb);
  for (let i = start; i <= end && i < pts.length; i++) {
    const p = pts[i], last = out[out.length - 1];
    if (p[0] !== last[0] || p[1] !== last[1]) out.push([p[0], p[1]]);
  }
  const tail = interpAt(pts, pb);
  const last = out[out.length - 1];
  if (tail[0] !== last[0] || tail[1] !== last[1]) out.push(tail);
  if (out.length < 2) out.push([tail[0], tail[1]]);
  return out;
}

export function prepareRenderCache() {
  if (!S.graph) return;
  let i, j, k;
  const dotsByLineSid = new Array(S.graph.lines.length);
  for (i = 0; i < S.graph.lines.length; i++) dotsByLineSid[i] = new Map();
  if (S.graph.stop_dots) {
    for (i = 0; i < S.graph.stop_dots.length; i++) {
      const sd = S.graph.stop_dots[i];
      if (sd[3] >= 0 && sd[3] < dotsByLineSid.length) {
        let arr = dotsByLineSid[sd[3]].get(sd[2]);
        if (!arr) { arr = []; dotsByLineSid[sd[3]].set(sd[2], arr); }
        arr.push([sd[0], sd[1]]);
      }
    }
  }
  const kx = S.PCOS * 111320, ky = 111320;

  S.screenLines = new Array(S.graph.lines.length);
  S.screenTracks = new Array(S.graph.lines.length);
  S.screenSpans = new Array(S.graph.lines.length);
  for (i = 0; i < S.graph.lines.length; i++) {
    const ln = S.graph.lines[i];
    const pts = ln.coords_gcj || [];
    ln._coordsMerc = new Array(pts.length);
    S.screenLines[i] = new Array(pts.length);
    for (j = 0; j < pts.length; j++) {
      ln._coordsMerc[j] = merc(pts[j][0], pts[j][1]);
      S.screenLines[i][j] = [0, 0];
    }
    if (ln.tracks && ln.tracks.length) {
      const trs = new Array(ln.tracks.length);
      for (j = 0; j < ln.tracks.length; j++) {
        const tr = ln.tracks[j], tpts = tr.c;
        tr._merc = new Array(tpts.length);
        const tarr = new Array(tpts.length);
        for (k = 0; k < tpts.length; k++) {
          tr._merc[k] = merc(tpts[k][0], tpts[k][1]);
          tarr[k] = [0, 0];
        }
        trs[j] = { s: tr.s, pts: tarr };
      }
      S.screenTracks[i] = trs;

      const lineSids = new Set(ln.stops || []);
      for (j = 0; j < S.graph.stations.length; j++) {
        const st = S.graph.stations[j];
        if (st.lines && st.lines.indexOf(ln.name) >= 0) lineSids.add(st.id);
      }
      const lineDotMap = dotsByLineSid[i];
      const chains = stitchTracks(ln.tracks);
      const lineSpans = [];
      for (j = 0; j < chains.length; j++) {
        const ch = chains[j];
        const hits = [];
        lineSids.forEach(sid => {
          const cands = lineDotMap.get(sid) || [S.graph.stations[sid].gcj];
          let bp = 0, bd = Infinity;
          for (let ci = 0; ci < cands.length; ci++) {
            const pr = projChain(ch, cands[ci], kx, ky);
            if (pr.dist < bd) { bd = pr.dist; bp = pr.pos; }
          }
          if (bd <= 220) hits.push({ pos: bp, sid });
        });
        hits.sort((a, b) => a.pos - b.pos);
        const dedup = [];
        for (k = 0; k < hits.length; k++) {
          if (!dedup.length || dedup[dedup.length - 1].sid !== hits[k].sid) dedup.push(hits[k]);
        }
        if (dedup.length >= 2) {
          for (k = 0; k < dedup.length - 1; k++) {
            const spPts = sliceChain(ch, dedup[k].pos, dedup[k + 1].pos);
            lineSpans.push({ s0: dedup[k].sid, s1: dedup[k + 1].sid, rawPts: spPts });
          }
          const lastPt = ch[ch.length - 1];
          const dClose = Math.hypot((ch[0][0] - lastPt[0]) * kx, (ch[0][1] - lastPt[1]) * ky);
          if (dClose < 100 && dedup.length >= 3) {
            const tail = sliceChain(ch, dedup[dedup.length - 1].pos, ch.length - 1);
            const head = sliceChain(ch, 0, dedup[0].pos);
            const wrapPts = tail.slice(0, -1).concat(head);
            lineSpans.push({ s0: dedup[dedup.length - 1].sid, s1: dedup[0].sid, rawPts: wrapPts });
          }
        }
      }
      S.screenSpans[i] = lineSpans.map(sp => {
        const n = sp.rawPts.length;
        const mArr = new Array(n);
        const pArr = new Array(n);
        const uArr = new Float32Array(n);
        let totalLen = 0;
        for (let q = 0; q < n; q++) {
          mArr[q] = merc(sp.rawPts[q][0], sp.rawPts[q][1]);
          pArr[q] = [0, 0];
          if (q > 0) {
            totalLen += Math.hypot(mArr[q][0] - mArr[q - 1][0], mArr[q][1] - mArr[q - 1][1]);
            uArr[q] = totalLen;
          }
        }
        if (totalLen > 0) {
          for (let q = 1; q < n; q++) uArr[q] /= totalLen;
        } else {
          for (let q = 1; q < n; q++) uArr[q] = q / Math.max(1, n - 1);
        }
        const st0 = S.stateKey.get(sp.s0 + "|" + ln.name);
        const st1 = S.stateKey.get(sp.s1 + "|" + ln.name);
        return {
          s0: sp.s0, s1: sp.s1,
          st0: st0 !== undefined ? st0 : -1,
          st1: st1 !== undefined ? st1 : -1,
          merc: mArr, pts: pArr, u: uArr
        };
      });
    } else {
      S.screenTracks[i] = null;
      S.screenSpans[i] = null;
    }
  }

  S.graph._stationsMerc = new Array(S.graph.stations.length);
  S.screenStations = new Array(S.graph.stations.length);
  for (i = 0; i < S.graph.stations.length; i++) {
    const s = S.graph.stations[i];
    S.graph._stationsMerc[i] = s.closed ? null : merc(s.gcj[0], s.gcj[1]);
    S.screenStations[i] = s.closed ? [-1e6, -1e6] : [0, 0];
  }

  S.screenEntrances = null;

  if (S.graph.stop_dots && S.graph.stop_dots.length) {
    S.graph._stopDotsMerc = new Array(S.graph.stop_dots.length);
    S.screenStopDots = new Array(S.graph.stop_dots.length);
    S.stopDotsByLine = new Array(S.graph.lines.length);
    for (i = 0; i < S.graph.lines.length; i++) S.stopDotsByLine[i] = [];
    for (i = 0; i < S.graph.stop_dots.length; i++) {
      const sd = S.graph.stop_dots[i];
      S.graph._stopDotsMerc[i] = merc(sd[0], sd[1]);
      S.screenStopDots[i] = [0, 0, sd[2], sd[3]];
      if (sd[3] >= 0 && sd[3] < S.stopDotsByLine.length) S.stopDotsByLine[sd[3]].push(i);
    }
  } else {
    S.graph._stopDotsMerc = null;
    S.screenStopDots = null;
    S.stopDotsByLine = null;
  }

  if (S.graph.platform_labels && S.graph.platform_labels.length) {
    S.graph._platLabelsMerc = new Array(S.graph.platform_labels.length);
    S.screenPlatLabels = new Array(S.graph.platform_labels.length);
    for (i = 0; i < S.graph.platform_labels.length; i++) {
      const pl = S.graph.platform_labels[i];
      S.graph._platLabelsMerc[i] = merc(pl[0], pl[1]);
      S.screenPlatLabels[i] = [0, 0, pl[2], pl[3]];
    }
  } else {
    S.graph._platLabelsMerc = null;
    S.screenPlatLabels = null;
  }
  S.staticDirty = true;
}
