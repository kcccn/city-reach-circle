import {
  MS, S, TAU, PI,
  $, bridge, wgsToGcj, metroCrowdAt, merc, toScreen
} from "./state.js";
import { prepareRenderCache } from "./data.js";
import { nearestStopDotScreen } from "./router.js";
import { drawHoverRoute } from "./hover-route.js";
import { isMapInteracting } from "./ui.js";

/* ================= 网格图像 ================= */
export function rebuildGridImage() {
  const maxMin = MS.maxMin;
  let p, t;
  const glRenderer = bridge().glRenderer;

  if (MS.view === "iso") {
    if (!S.iso) {
      if (glRenderer) glRenderer.clear();
      return;
    }
    const T = S.iso.T;
    const LIM = 120;              // global compose limit (slider max); slider only changes the GPU uniform
    S.timeGrid.fill(Infinity);
    S.glTexBuf.fill(255);
    const PS2 = S.PS * S.PS;
    for (let s = 0; s < T.length; s++) {
      const Ts = T[s];
      if (!(Ts < LIM)) continue;
      const base = s * PS2, gx0 = S.stGX[s] - S.PHALF, gy0 = S.stGY[s] - S.PHALF;
      for (let j = 0; j < S.PS; j++) {
        const gy = gy0 + j;
        if (gy < 0 || gy >= S.GRID_H) continue;
        const rowBase = gy * S.GRID_W, pb = base + j * S.PS;
        for (let ii = 0; ii < S.PS; ii++) {
          const v = S.PATCH[pb + ii];
          if (v === 255) continue;
          const gx = gx0 + ii;
          if (gx < 0 || gx >= S.GRID_W) continue;
          const tt = Ts + v * S.PSTEP;
          if (tt > LIM) continue;
          const idx = rowBase + gx;
          if (tt < S.timeGrid[idx]) S.timeGrid[idx] = tt;
        }
      }
    }
    for (p = 0; p < S.N_PIX; p++) {
      t = S.timeGrid[p];
      if (t === Infinity) continue;
      const q = Math.round((t * 60.0) / 30.0);
      S.glTexBuf[p] = q > 250 ? 255 : q;
    }
    if (glRenderer && S.graph) {
      const crowd = metroCrowdAt(MS.timeMin);
      glRenderer.uploadRawField(S.gridEdgeBB, S.GRID_W, S.GRID_H, S.glTexBuf, 30.0, 1.0, maxMin * 60.0, crowd.rushVisual);
    }
    return;
  }

  // ---------- 全网站点真实步行圈（3–30 分钟） ----------
  if (glRenderer && S.graph) {
    glRenderer.uploadRawField(S.gridEdgeBB, S.GRID_W, S.GRID_H, S.walkTexBuf, S.PSTEP * 60.0, 2.0, MS.walkMaxMin * 60.0, 0.0);
  }
}

export function smoothTimeField() {
  if (!S.smoothTmp) S.smoothTmp = new Float32Array(S.N_PIX);
  let row, col, p, t0, t1, t2, sum, w;
  for (row = 0; row < S.GRID_H; row++) {
    for (col = 0; col < S.GRID_W; col++) {
      p = row * S.GRID_W + col;
      t0 = S.timeGrid[p];
      if (!isFinite(t0)) { S.smoothTmp[p] = t0; continue; }
      sum = t0 * 2; w = 2;
      if (col > 0) { t1 = S.timeGrid[p - 1]; if (t1 < Infinity) { sum += t1; w++; } }
      if (col < S.GRID_W - 1) { t2 = S.timeGrid[p + 1]; if (t2 < Infinity) { sum += t2; w++; } }
      S.smoothTmp[p] = sum / w;
    }
  }
  for (row = 0; row < S.GRID_H; row++) {
    for (col = 0; col < S.GRID_W; col++) {
      p = row * S.GRID_W + col;
      t0 = S.smoothTmp[p];
      if (!isFinite(t0)) { S.timeGrid[p] = t0; continue; }
      sum = t0 * 2; w = 2;
      if (row > 0) { t1 = S.smoothTmp[p - S.GRID_W]; if (t1 < Infinity) { sum += t1; w++; } }
      if (row < S.GRID_H - 1) { t2 = S.smoothTmp[p + S.GRID_W]; if (t2 < Infinity) { sum += t2; w++; } }
      S.timeGrid[p] = sum / w;
    }
  }
}

/* ================= 投影与绘制 ================= */
export function computeProjOnly() {
  const map = bridge().map;
  if (!map || !MS.mapReady) return null;
  try {
    const c = map.getCenter();
    const p0 = map.lngLatToContainer([c.lng, c.lat]);
    const p1 = map.lngLatToContainer([c.lng + 0.05, c.lat]);
    const p2 = map.lngLatToContainer([c.lng, c.lat + 0.05]);
    if (!p0 || !p1 || !p2) return null;
    const m0 = merc(c.lng, c.lat);
    const m1 = merc(c.lng + 0.05, c.lat);
    const m2 = merc(c.lng, c.lat + 0.05);
    const kx = (p1.x - p0.x) / (m1[0] - m0[0]);
    const ky = (p2.y - p0.y) / (m2[1] - m0[1]);
    if (!isFinite(kx) || !isFinite(ky) || Math.abs(kx) < 1e-6 || Math.abs(ky) < 1e-6) return null;
    S.proj = { ox: p0.x - m0[0] * kx, oy: p0.y - m0[1] * ky, kx, ky };
    return c;
  } catch (e) { /* 地图尚未就绪 */ }
  return null;
}

export function updateProj() {
  const c = computeProjOnly();
  if (c) projectGeometry(c);
}

export function projectGeometry(center) {
  if (!S.graph || !S.proj) return;
  if (!S.graph._stationsMerc) prepareRenderCache();
  const ox = S.proj.ox, oy = S.proj.oy, kx = S.proj.kx, ky = S.proj.ky;
  let i, j, k;
  for (i = 0; i < S.graph.lines.length; i++) {
    const ln = S.graph.lines[i];
    const mc = ln._coordsMerc, sl = S.screenLines[i];
    for (j = 0; j < mc.length; j++) {
      const m = mc[j], p = sl[j];
      p[0] = ox + m[0] * kx;
      p[1] = oy + m[1] * ky;
    }
    if (ln.tracks && ln.tracks.length) {
      const trs = S.screenTracks[i];
      for (j = 0; j < ln.tracks.length; j++) {
        const tm = ln.tracks[j]._merc, tarr = trs[j].pts;
        for (k = 0; k < tm.length; k++) {
          const m = tm[k], p = tarr[k];
          p[0] = ox + m[0] * kx;
          p[1] = oy + m[1] * ky;
        }
      }
    }
    const spans = S.screenSpans && S.screenSpans[i];
    if (spans && spans.length) {
      for (j = 0; j < spans.length; j++) {
        const sm = spans[j].merc, spts = spans[j].pts;
        for (k = 0; k < sm.length; k++) {
          const m = sm[k], p = spts[k];
          p[0] = ox + m[0] * kx;
          p[1] = oy + m[1] * ky;
        }
      }
    }
  }
  const stm = S.graph._stationsMerc;
  for (i = 0; i < stm.length; i++) {
    const m = stm[i];
    if (!m) continue;
    const p = S.screenStations[i];
    p[0] = ox + m[0] * kx;
    p[1] = oy + m[1] * ky;
  }
  if (S.screenStopDots && S.graph._stopDotsMerc) {
    const sdm = S.graph._stopDotsMerc;
    for (i = 0; i < sdm.length; i++) {
      const m = sdm[i], p = S.screenStopDots[i];
      p[0] = ox + m[0] * kx;
      p[1] = oy + m[1] * ky;
    }
  }
  if (S.screenPlatLabels && S.graph._platLabelsMerc) {
    const plm = S.graph._platLabelsMerc;
    for (i = 0; i < plm.length; i++) {
      const m = plm[i], p = S.screenPlatLabels[i];
      p[0] = ox + m[0] * kx;
      p[1] = oy + m[1] * ky;
    }
  }
  const bb = S.gridEdgeBB;
  const nwG = wgsToGcj(bb[0], bb[3]);
  const seG = wgsToGcj(bb[2], bb[1]);
  const nw = toScreen(nwG[0], nwG[1]);
  const se = toScreen(seG[0], seG[1]);
  S.gridRect = [nw[0], nw[1], se[0] - nw[0], se[1] - nw[1]];

  const dLon = 800 / (111320 * Math.cos(center.lat * PI / 180));
  const rp = toScreen(center.lng + dLon, center.lat);
  const rp0 = toScreen(center.lng, center.lat);
  S.circleRadius = Math.abs(rp[0] - rp0[0]);
  S.staticDirty = true;
}

export function resizeCanvas() {
  const w = window.innerWidth, h = window.innerHeight;
  S.dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (w === S.cssW && h === S.cssH && S.canvas.width === Math.round(w * S.dpr)) return;
  S.cssW = w; S.cssH = h;
  S.canvas.width = Math.round(w * S.dpr);
  S.canvas.height = Math.round(h * S.dpr);
  S.canvas.style.width = w + "px";
  S.canvas.style.height = h + "px";
  if (!S.staticCanvas) {
    S.staticCanvas = document.createElement("canvas");
    S.staticCtx = S.staticCanvas.getContext("2d");
  }
  S.staticCanvas.width = S.canvas.width;
  S.staticCanvas.height = S.canvas.height;
  S.staticProj = null;
  S.staticDirty = true;
  MS.projDirty = true;
}

export function draw(ts) {
  if (!S.ctx) return;
  S.ctx.setTransform(1, 0, 0, 1, 0, 0);
  S.ctx.clearRect(0, 0, S.canvas.width, S.canvas.height);

  const key = MS.view + "|" + MS.maxMin + "|" + (MS.showMetro ? 1 : 0) + "|" +
              (S.iso ? 1 : 0) + "|" + (MS.origin ? MS.origin.gcj[0] + "," + MS.origin.gcj[1] : "");
  const needRebuild = S.staticDirty || key !== S.lastStaticKey || !S.staticProj;
  if (S.staticCtx && needRebuild && (!isMapInteracting() || !S.staticProj)) {
    S.staticCtx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    S.staticCtx.clearRect(0, 0, S.cssW, S.cssH);
    if (MS.showMetro) drawMetro(S.staticCtx);
    S.staticDirty = false;
    S.lastStaticKey = key;
    S.staticProj = S.proj ? { ox: S.proj.ox, oy: S.proj.oy, kx: S.proj.kx, ky: S.proj.ky } : null;
  }
  if (S.staticCanvas) {
    const p = S.proj, sp = S.staticProj;
    if (p && sp && (p.ox !== sp.ox || p.oy !== sp.oy || p.kx !== sp.kx || p.ky !== sp.ky)) {
      const sx = p.kx / sp.kx, sy = p.ky / sp.ky;
      const tx = p.ox - sp.ox * sx, ty = p.oy - sp.oy * sy;
      S.ctx.setTransform(sx * S.dpr, 0, 0, sy * S.dpr, tx * S.dpr, ty * S.dpr);
      S.ctx.drawImage(S.staticCanvas, 0, 0, S.cssW, S.cssH);
    } else {
      S.ctx.setTransform(1, 0, 0, 1, 0, 0);
      S.ctx.drawImage(S.staticCanvas, 0, 0);
    }
  }

  S.ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  drawPulseRibbon(ts);
  drawHoverRoute();
  if (MS.view === "iso" && MS.origin && S.proj) drawPin(ts);
}

export function drawWalkStations(c) {
  c = c || S.ctx;
  if (MS.view !== "iso" || !S.reachStations || !S.reachStations.length || !S.proj || !MS.showMetro) return;
  const o = MS.origin;
  if (!o || (!S.screenStopDots && !S.screenStations)) return;
  const p0 = toScreen(o.gcj[0], o.gcj[1]);
  const n = S.reachStations.length;
  const aid = S.reachStations[0].sid;           // A：最近的一站
  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";
  // B 集合：最近的站之外、15 分钟内可达的站 —— 连线（吸附到最近站台点）
  for (let k = 1; k < n; k++) {
    const it = S.reachStations[k];
    if (it.w > 15 || it.sid === aid) continue;
    const sp = nearestStopDotScreen(it.sid, p0);
    if (!sp) continue;
    const alpha = 0.16 + 0.16 * (1 - it.w / 15);
    c.beginPath();
    c.moveTo(p0[0], p0[1]);
    c.lineTo(sp[0], sp[1]);
    c.strokeStyle = "rgba(125, 211, 252, " + alpha.toFixed(3) + ")";
    c.lineWidth = 1.2;
    c.stroke();
  }
  // A 集合：最近的一站 —— 主连线（吸附到最近站台点）
  const asp = nearestStopDotScreen(aid, p0);
  if (asp) {
    c.beginPath();
    c.moveTo(p0[0], p0[1]);
    c.lineTo(asp[0], asp[1]);
    c.strokeStyle = "rgba(125, 211, 252, 0.22)";
    c.lineWidth = 6;
    c.stroke();
    c.beginPath();
    c.moveTo(p0[0], p0[1]);
    c.lineTo(asp[0], asp[1]);
    c.strokeStyle = "rgba(165, 233, 255, 0.72)";
    c.lineWidth = 1.8;
    c.stroke();
  }
  // 站台高亮外环（纯空心描边，不盖实心黑点）：A 最大，B 次之
  for (let k = 0; k < n; k++) {
    const it = S.reachStations[k];
    if (it.sid !== aid && it.w > 15) continue;
    const sp = nearestStopDotScreen(it.sid, p0);
    if (!sp) continue;
    const isA = it.sid === aid;
    c.beginPath();
    c.arc(sp[0], sp[1], isA ? 5.6 : 4.2, 0, TAU);
    c.strokeStyle = isA ? "rgba(165, 233, 255, 0.96)" : "rgba(125, 211, 252, 0.66)";
    c.lineWidth = isA ? 1.8 : 1.3;
    c.stroke();
  }
  c.restore();
}

export function drawMetro(c) {
  c = c || S.ctx;
  if (!S.screenLines) return;
  let i, j, k;
  let zoom = 12;
  const map = bridge().map;
  try { zoom = map.getZoom(); } catch (e) { zoom = 12; }
  const zT = Math.max(0, Math.min(1, (zoom - 10.5) / 6.5));
  const detailT = Math.max(0, Math.min(1, (zoom - 14.6) / 1.0));
  const coreW = 1.3 + zT * 1.4;
  const caseW = coreW + 1.0 + detailT * 0.5;
  const monoCoreW = 1.05 + zT * 0.65;

  c.lineCap = "round";
  c.lineJoin = "round";

  function tracePoly(pts) {
    if (!pts || pts.length < 2) return false;
    let added = false, inRun = false;
    for (let q = 0; q < pts.length - 1; q++) {
      const p0 = pts[q], p1 = pts[q + 1];
      if ((p0[0] < -20 && p1[0] < -20) || (p0[0] > S.cssW + 20 && p1[0] > S.cssW + 20) ||
          (p0[1] < -20 && p1[1] < -20) || (p0[1] > S.cssH + 20 && p1[1] > S.cssH + 20)) {
        inRun = false;
        continue;
      }
      if (!inRun) { c.moveTo(p0[0], p0[1]); inRun = true; }
      c.lineTo(p1[0], p1[1]);
      added = true;
    }
    return added;
  }

  function strokeRail(color, alpha) {
    if (detailT < 0.05) {
      c.strokeStyle = "rgba(6, 11, 22, 0.42)";
    } else {
      c.strokeStyle = "rgba(255, 255, 255, " + (0.85 * detailT * alpha).toFixed(3) + ")";
    }
    c.lineWidth = caseW;
    c.globalAlpha = 1;
    c.stroke();

    c.strokeStyle = color;
    c.lineWidth = coreW;
    c.globalAlpha = alpha;
    c.stroke();
  }

  function traceReachLine(iLine, T, maxMin) {
    const ln = S.graph.lines[iLine];
    const spans = S.screenSpans && S.screenSpans[iLine];
    let hasSeg = false;
    if (spans && spans.length) {
      for (j = 0; j < spans.length; j++) {
        const sp = spans[j];
        if (T[sp.s0] <= maxMin && T[sp.s1] <= maxMin) {
          if (tracePoly(sp.pts)) hasSeg = true;
        }
      }
    } else {
      const arr = S.screenLines[iLine];
      const stops = ln.stops || [];
      if (arr && arr.length >= 2) {
        let inRun = false;
        for (j = 0; j < arr.length - 1; j++) {
          const p0 = arr[j], p1 = arr[j + 1];
          if ((p0[0] < -20 && p1[0] < -20) || (p0[0] > S.cssW + 20 && p1[0] > S.cssW + 20) ||
              (p0[1] < -20 && p1[1] < -20) || (p0[1] > S.cssH + 20 && p1[1] > S.cssH + 20)) {
            inRun = false;
            continue;
          }
          const s0 = stops[j], s1 = stops[j + 1];
          if (s0 !== undefined && s1 !== undefined && T[s0] <= maxMin && T[s1] <= maxMin) {
            if (!inRun) { c.moveTo(p0[0], p0[1]); inRun = true; }
            c.lineTo(p1[0], p1[1]);
            hasSeg = true;
          } else {
            inRun = false;
          }
        }
      }
    }
    return hasSeg;
  }

  if (MS.view === "iso" && S.iso) {
    const T = S.iso.T, maxMin = MS.maxMin;

    // 1) Ultra-subtle muted skeleton for full network (viewport-culled)
    c.strokeStyle = "rgba(148, 163, 184, 0.09)";
    c.lineWidth = 0.7 + zT * 0.55;
    c.globalAlpha = 1;
    c.beginPath();
    for (i = 0; i < S.screenLines.length; i++) {
      const trs = S.screenTracks && S.screenTracks[i];
      if (trs && trs.length) {
        for (j = 0; j < trs.length; j++) tracePoly(trs[j].pts);
      } else {
        tracePoly(S.screenLines[i]);
      }
    }
    c.stroke();

    // 2a) Macro zoom (< 13.55, cross-fading up to 14.5): restrained monochrome reachable fine lines
    if (detailT < 0.98) {
      const monoFade = 1 - detailT;
      c.beginPath();
      let hasMono = false;
      for (i = 0; i < S.screenLines.length; i++) {
        if (traceReachLine(i, T, maxMin)) hasMono = true;
      }
      if (hasMono) {
        c.strokeStyle = "rgba(6, 11, 22, " + (0.30 * monoFade).toFixed(3) + ")";
        c.lineWidth = monoCoreW + 1.0;
        c.globalAlpha = 1;
        c.stroke();

        c.strokeStyle = "rgba(175, 232, 255, " + (0.36 * monoFade).toFixed(3) + ")";
        c.lineWidth = monoCoreW;
        c.stroke();
      }
    }

    // 2b) Street zoom (>= 14.6): official line colors + crisp white casing emerge smoothly
    if (detailT >= 0.05) {
      for (i = 0; i < S.screenLines.length; i++) {
        const ln = S.graph.lines[i];
        c.beginPath();
        if (traceReachLine(i, T, maxMin)) {
          strokeRail(ln.color || "#7dd3fc", 0.78 * detailT);
        }
      }
    }
    c.globalAlpha = 1;
  } else {
    // Walk mode: restrained thin official colored metro lines at macro zoom, cross-fading to street detail
    const walkCoreW = 1.05 + zT * 0.65;
    if (detailT < 0.98) {
      const macroFade = 1 - detailT;
      c.lineWidth = walkCoreW;
      c.globalAlpha = 0.26 * macroFade;
      for (i = 0; i < S.screenLines.length; i++) {
        const trs = S.screenTracks && S.screenTracks[i];
        c.beginPath();
        let hasSeg = false;
        if (trs && trs.length) {
          for (j = 0; j < trs.length; j++) {
            if (tracePoly(trs[j].pts)) hasSeg = true;
          }
        } else {
          hasSeg = tracePoly(S.screenLines[i]);
        }
        if (hasSeg) {
          c.strokeStyle = S.graph.lines[i].color || "#7dd3fc";
          c.stroke();
        }
      }
    }
    if (detailT >= 0.05) {
      for (i = 0; i < S.screenLines.length; i++) {
        const trs = S.screenTracks && S.screenTracks[i];
        c.beginPath();
        let hasSeg = false;
        if (trs && trs.length) {
          for (j = 0; j < trs.length; j++) {
            if (tracePoly(trs[j].pts)) hasSeg = true;
          }
        } else {
          hasSeg = tracePoly(S.screenLines[i]);
        }
        if (hasSeg) strokeRail(S.graph.lines[i].color || "#7dd3fc", 0.78 * detailT);
      }
    }
    c.globalAlpha = 1;
  }

  const dotAlpha = Math.max(0, Math.min(1, (zoom - 14.9) / 0.7));
  if (S.screenStopDots && dotAlpha > 0.02) {
    const dotT = Math.max(0, Math.min(1, (zoom - 10.5) / 7.0));
    const rPlat = 1.35 + dotT * 2.05;
    const rUnreach = 1.1 + dotT * 0.7;
    const isIso = (MS.view === "iso" && S.iso);
    const T = isIso ? S.iso.T : null;
    const maxMin = MS.maxMin;

    c.save();
    c.globalAlpha = dotAlpha;

    // Batched Pass 1: unreachable dots (1 path + 1 fill)
    if (isIso) {
      c.beginPath();
      let hasUn = false;
      for (i = 0; i < S.screenStopDots.length; i++) {
        const sd = S.screenStopDots[i];
        if (sd[0] < -20 || sd[0] > S.cssW + 20 || sd[1] < -20 || sd[1] > S.cssH + 20) continue;
        if (T[sd[2]] <= maxMin) continue;
        c.moveTo(sd[0] + rUnreach, sd[1]);
        c.arc(sd[0], sd[1], rUnreach, 0, TAU);
        hasUn = true;
      }
      if (hasUn) {
        c.fillStyle = "rgba(150, 190, 225, 0.32)";
        c.fill();
      }
    }

    // Batched Pass 2: all reachable dots white interior (1 path + 1 fill)
    c.beginPath();
    let hasReach = false;
    for (i = 0; i < S.screenStopDots.length; i++) {
      const sd = S.screenStopDots[i];
      if (sd[0] < -20 || sd[0] > S.cssW + 20 || sd[1] < -20 || sd[1] > S.cssH + 20) continue;
      if (isIso && !(T[sd[2]] <= maxMin)) continue;
      c.moveTo(sd[0] + rPlat, sd[1]);
      c.arc(sd[0], sd[1], rPlat, 0, TAU);
      hasReach = true;
    }
    if (hasReach) {
      c.fillStyle = "#ffffff";
      c.fill();
    }

    // Batched Pass 3: reachable dot colored ring grouped by line (<= 28 strokes total)
    if (hasReach && S.stopDotsByLine) {
      c.lineWidth = 0.85 + dotT * 0.75;
      for (let li = 0; li < S.stopDotsByLine.length; li++) {
        const list = S.stopDotsByLine[li];
        if (!list || !list.length) continue;
        c.beginPath();
        let hasLineDot = false;
        for (j = 0; j < list.length; j++) {
          const sd = S.screenStopDots[list[j]];
          if (sd[0] < -20 || sd[0] > S.cssW + 20 || sd[1] < -20 || sd[1] > S.cssH + 20) continue;
          if (isIso && !(T[sd[2]] <= maxMin)) continue;
          c.moveTo(sd[0] + rPlat, sd[1]);
          c.arc(sd[0], sd[1], rPlat, 0, TAU);
          hasLineDot = true;
        }
        if (hasLineDot) {
          c.strokeStyle = (S.graph.lines[li] && S.graph.lines[li].color) || "#38bdf8";
          c.stroke();
        }
      }
    }
    c.restore();
  }

  if (zoom >= 15.0 && S.screenPlatLabels && S.graph) {
    c.font = '600 11.5px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    c.textAlign = "center";
    c.textBaseline = "top";
    c.strokeStyle = "rgba(6, 11, 22, 0.90)";
    c.lineWidth = 3;
    c.fillStyle = "#f8fafc";
    for (i = 0; i < S.screenPlatLabels.length; i++) {
      const pl = S.screenPlatLabels[i];
      if (pl[0] < -60 || pl[0] > S.cssW + 60 || pl[1] < -30 || pl[1] > S.cssH + 30) continue;
      const sname = S.graph.stations[pl[2]] && S.graph.stations[pl[2]].name;
      if (!sname) continue;
      c.strokeText(sname, pl[0], pl[1] + 8);
      c.fillText(sname, pl[0], pl[1] + 8);
    }
  } else if (zoom >= 13.2 && S.graph) {
    c.font = '11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    c.textAlign = "left";
    c.textBaseline = "middle";
    c.fillStyle = "rgba(205, 228, 250, 0.72)";
    for (i = 0; i < S.screenStations.length; i++) {
      const st = S.screenStations[i];
      if (st[0] < -60 || st[0] > S.cssW + 60 || st[1] < -30 || st[1] > S.cssH + 30) continue;
      c.fillText(S.graph.stations[i].name, st[0] + 5, st[1] - 6);
    }
  }
}

const _activePulseSpans = [];
let _clipPrevX = NaN;
let _clipPrevY = NaN;

function _clipSpanToWindow(c, pts, uArr, t0, t1, winLo, winHi) {
  if (Math.max(t0, t1) < winLo || Math.min(t0, t1) > winHi) return false;
  const nSeg = pts.length - 1;
  if (nSeg <= 0) return false;
  const dt = t1 - t0;
  let emitted = false;
  for (let k = 0; k < nSeg; k++) {
    const p0 = pts[k], p1 = pts[k + 1];
    if ((p0[0] < -20 && p1[0] < -20) || (p0[0] > S.cssW + 20 && p1[0] > S.cssW + 20) ||
        (p0[1] < -20 && p1[1] < -20) || (p0[1] > S.cssH + 20 && p1[1] > S.cssH + 20)) {
      continue;
    }
    const segT0 = t0 + dt * uArr[k];
    const segT1 = t0 + dt * uArr[k + 1];
    let a, b;
    const dSeg = segT1 - segT0;
    if (Math.abs(dSeg) < 1e-5) {
      if (segT0 < winLo || segT0 > winHi) continue;
      a = 0;
      b = 1;
    } else {
      const f0 = (winLo - segT0) / dSeg;
      const f1 = (winHi - segT0) / dSeg;
      a = Math.max(0, Math.min(f0, f1));
      b = Math.min(1, Math.max(f0, f1));
      if (b <= a) continue;
    }
    const x0 = p0[0] + (p1[0] - p0[0]) * a;
    const y0 = p0[1] + (p1[1] - p0[1]) * a;
    const x1 = p0[0] + (p1[0] - p0[0]) * b;
    const y1 = p0[1] + (p1[1] - p0[1]) * b;
    if (Math.abs(x0 - _clipPrevX) > 0.05 || Math.abs(y0 - _clipPrevY) > 0.05) {
      c.moveTo(x0, y0);
    }
    c.lineTo(x1, y1);
    _clipPrevX = x1;
    _clipPrevY = y1;
    emitted = true;
  }
  return emitted;
}

export function drawPulseRibbon(ts) {
  if (MS.view !== "iso" || !MS.showMetro || !S.iso || !S.screenSpans || !S.graph || !S.proj || isMapInteracting()) return;
  let zoom = 12;
  const map = bridge().map;
  try { zoom = map.getZoom(); } catch (e) { zoom = 12; }
  const zT = Math.max(0, Math.min(1, (zoom - 10.5) / 6.5));
  const detailT = Math.max(0, Math.min(1, (zoom - 14.6) / 1.0));
  const pulseScale = (1 - 0.45 * detailT) * (S.hoverRoute ? 0.35 : 1);

  const cycleMs = 7600;
  const maxMin = MS.maxMin;
  const T = S.iso.T;
  const W = S.iso.waveT;
  if (!W) return;

  let minW = Infinity, maxW = -Infinity;
  for (let i = 0; i < S.screenSpans.length; i++) {
    const spans = S.screenSpans[i];
    if (!spans) continue;
    for (let j = 0; j < spans.length; j++) {
      const sp = spans[j];
      if (!(T[sp.s0] <= maxMin && T[sp.s1] <= maxMin)) continue;
      const w0 = W[sp.s0], w1 = W[sp.s1];
      if (!isFinite(w0) || !isFinite(w1)) continue;
      if (w0 < minW) minW = w0;
      if (w1 < minW) minW = w1;
      if (w0 > maxW) maxW = w0;
      if (w1 > maxW) maxW = w1;
    }
  }
  if (!isFinite(minW) || maxW <= minW) return;

  const effMax = Math.max(2.0, maxW - minW);
  const tailW = Math.max(4.5, effMax * 0.16);
  const waveT = ((ts % cycleMs) / cycleMs) * (effMax + tailW + 2.0) - 1.0;
  const winMin = waveT - tailW;
  const winMax = waveT + 0.6;

  _activePulseSpans.length = 0;
  for (let i = 0; i < S.screenSpans.length; i++) {
    const spans = S.screenSpans[i];
    if (!spans) continue;
    for (let j = 0; j < spans.length; j++) {
      const sp = spans[j];
      if (!(T[sp.s0] <= maxMin && T[sp.s1] <= maxMin)) continue;
      const w0 = W[sp.s0], w1 = W[sp.s1];
      if (!isFinite(w0) || !isFinite(w1)) continue;
      const pt0 = w0 - minW;
      const pt1 = w1 - minW;
      if ((pt0 > pt1 ? pt0 : pt1) < winMin || (pt0 < pt1 ? pt0 : pt1) > winMax) continue;
      _activePulseSpans.push(sp, pt0, pt1);
    }
  }
  if (!_activePulseSpans.length) return;

  const layers = [
    [waveT - tailW,                      waveT + 0.50, 4.5 + zT * 1.60, "rgba(125, 211, 252, " + (0.045 * pulseScale).toFixed(3) + ")"],
    [waveT - tailW * 0.95,               waveT + 0.45, 1.65 + zT * 0.50, "rgba(165, 232, 255, " + (0.080 * pulseScale).toFixed(3) + ")"],
    [waveT - tailW * 0.58,               waveT + 0.40, 1.55 + zT * 0.45, "rgba(195, 240, 255, " + (0.110 * pulseScale).toFixed(3) + ")"],
    [waveT - tailW * 0.28,               waveT + 0.35, 1.45 + zT * 0.40, "rgba(225, 248, 255, " + (0.160 * pulseScale).toFixed(3) + ")"],
    [waveT - Math.min(1.1, tailW * 0.12), waveT + 0.25, 1.25 + zT * 0.35, "rgba(255, 255, 255, " + (0.280 * pulseScale).toFixed(3) + ")"]
  ];

  const c = S.ctx;
  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";

  for (let li = 0; li < layers.length; li++) {
    const ly = layers[li];
    _clipPrevX = NaN;
    _clipPrevY = NaN;
    c.beginPath();
    let hasAny = false;
    for (let idx = 0; idx < _activePulseSpans.length; idx += 3) {
      const sp = _activePulseSpans[idx];
      if (_clipSpanToWindow(c, sp.pts, sp.u, _activePulseSpans[idx + 1], _activePulseSpans[idx + 2], ly[0], ly[1])) {
        hasAny = true;
      }
    }
    if (hasAny) {
      c.lineWidth = ly[2];
      c.strokeStyle = ly[3];
      c.stroke();
    }
  }
  c.restore();
}

export function drawPin(ts) {
  const o = MS.origin;
  if (!o || !o.gcj) return;
  const sp = toScreen(o.gcj[0], o.gcj[1]);
  const x = sp[0], y = sp[1];
  if (x < -40 || x > S.cssW + 40 || y < -40 || y > S.cssH + 40) return;
  const phase = (ts % 2000) / 2000;
  const r = 7 + 24 * phase;
  const alpha = 0.55 * (1 - phase);

  S.ctx.beginPath();
  S.ctx.arc(x, y, r, 0, TAU);
  S.ctx.strokeStyle = "rgba(103, 232, 249, " + alpha.toFixed(3) + ")";
  S.ctx.lineWidth = 2;
  S.ctx.stroke();

  S.ctx.beginPath();
  S.ctx.arc(x, y, r * 0.55, 0, TAU);
  S.ctx.strokeStyle = "rgba(103, 232, 249, " + (alpha * 0.6).toFixed(3) + ")";
  S.ctx.lineWidth = 1.4;
  S.ctx.stroke();

  S.ctx.save();
  S.ctx.shadowColor = "rgba(103, 232, 249, 0.9)";
  S.ctx.shadowBlur = 16;
  S.ctx.beginPath();
  S.ctx.arc(x, y, 5, 0, TAU);
  S.ctx.fillStyle = "#eafcff";
  S.ctx.fill();
  S.ctx.beginPath();
  S.ctx.arc(x, y, 2.4, 0, TAU);
  S.ctx.fillStyle = "#0ea5e9";
  S.ctx.fill();
  S.ctx.restore();
}

export function syncViewImmediate() {
  if (!MS.active || !MS.mapReady || !S.ctx) return;
  if (MS.view === "iso" && !S.graph) return;
  resizeCanvas();
  const gl = bridge().glRenderer;
  if (gl) gl.draw();
  computeProjOnly();
  draw(performance.now());
}

let _lastWalkPulseTs = 0;

export function frame(ts) {
  requestAnimationFrame(frame);
  if (!MS.active || !S.ctx) return;
  resizeCanvas();
  if (!MS.mapReady || MS.view === "iso" && !S.graph) return;
  const gl = bridge().glRenderer;
  if (MS.projDirty) {
    updateProj();
    MS.projDirty = false;
    if (gl) gl.draw();
  }
  if (MS.rebuildPending && S.graph) { rebuildGridImage(); MS.rebuildPending = false; }
  if (MS.view === "walk" && S.graph && !isMapInteracting() && ts - _lastWalkPulseTs >= 33) {
    _lastWalkPulseTs = ts;
    const pulse = 0.5 - 0.5 * Math.cos(ts * 0.00115);
    if (gl && gl.setWalkPulse) gl.setWalkPulse(pulse);
  }
  draw(ts);
}
