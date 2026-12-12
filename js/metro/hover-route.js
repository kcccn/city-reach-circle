import { MS, S, TAU, toScreen } from "./state.js";
import { nearestStopDotGcj } from "./router.js";

export function routeLines(sid) {
  if (!S.iso || !S.iso.best) return [];
  let cur = S.iso.best[sid];
  if (cur < 0) return [];
  const lines = [];
  let guard = 0;
  while (cur >= 0 && guard++ < 4000) {
    const ln = S.states[cur].line;
    if (!lines.length || lines[lines.length - 1] !== ln) lines.push(ln);
    cur = S.iso.prev[cur];
  }
  lines.reverse();
  return lines;
}

/* ====== 乘车段几何：chunk 链 + 段内投影，完全复用底图轨道 ====== */
export function projChunk(pts, g) {
  const kx = S.PCOS * 111320, ky = 111320;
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

export function chunksNear(ln, sid) {
  let arr = ln._near.get(sid);
  if (arr) return arr;
  arr = [];
  if (!ln._chunks) return arr;
  const g = S.graph.stations[sid].gcj;
  for (let i = 0; i < ln._chunks.length; i++) {
    const pr = projChunk(ln._chunks[i].pts, g);
    if (pr.dist <= 300) arr.push({ ci: i, pos: pr.pos, dist: pr.dist });
  }
  ln._near.set(sid, arr);
  return arr;
}

export function sharedEnd(c1, c2) {
  if (c1.e1 === c2.e0) return { a: 1, b: 0 };
  if (c1.e0 === c2.e0) return { a: 0, b: 0 };
  if (c1.e1 === c2.e1) return { a: 1, b: 1 };
  if (c1.e0 === c2.e1) return { a: 0, b: 1 };
  return null;
}

export function chunkChain(ln, a, b) {
  const na = chunksNear(ln, a), nb = chunksNear(ln, b);
  if (!na.length || !nb.length) return null;
  const goal = new Set(nb.map(o => o.ci));
  let best = null;
  for (let si = 0; si < na.length; si++) {
    const start = na[si].ci;
    const prev = new Map([[start, -1]]);
    const q = [start];
    for (let head = 0; head < q.length; head++) {
      const ci = q[head];
      if (goal.has(ci)) {
        const chain = [];
        let c = ci;
        while (c >= 0) { chain.push(c); c = prev.get(c); }
        chain.reverse();
        if (!best || chain.length < best.length) best = chain;
        break;
      }
      const ch = ln._chunks[ci];
      for (let j = 0; j < ln._chunks.length; j++) {
        if (prev.has(j)) continue;
        if (sharedEnd(ch, ln._chunks[j])) { prev.set(j, ci); q.push(j); }
      }
    }
    if (best && best.length === 1) break;
  }
  return best;
}

export function coordAt(pts, p) {
  const n = pts.length;
  p = Math.max(0, Math.min(n - 1, p));
  const i = Math.floor(p), f = p - i;
  if (i >= n - 1) return [pts[n - 1][0], pts[n - 1][1]];
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f,
          pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f];
}

// dir = 1: increasing vertex index; dir = -1: decreasing. No wrap-around.
export function walkFrac(pts, pa, pb, dir) {
  const out = [coordAt(pts, pa)];
  if (dir > 0) {
    for (let i = Math.floor(pa) + 1; i < pts.length && i <= Math.floor(pb); i++) out.push(pts[i]);
  } else {
    for (let i = Math.ceil(pa) - 1; i >= 0 && i > Math.floor(pb); i--) out.push(pts[i]);
  }
  out.push(coordAt(pts, pb));
  return out;
}

export function pushDedup(out, arr) {
  for (let i = 0; i < arr.length; i++) {
    const p = arr[i], last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
}

export function routeTrackPoints(ln, a, b) {
  if (!ln || !ln._chunks || !ln._chunks.length) return null;
  const chain = chunkChain(ln, a, b);
  if (!chain) return null;
  const na = chunksNear(ln, a), nb = chunksNear(ln, b);
  const nearPos = (list, ci) => {
    let best = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].ci === ci && (!best || list[i].dist < best.dist)) best = list[i];
    }
    return best;
  };
  const out = [];
  if (chain.length === 1) {
    const pts = ln._chunks[chain[0]].pts, n = pts.length;
    const pa = nearPos(na, chain[0]), pb = nearPos(nb, chain[0]);
    if (!pa || !pb) return null;
    const fwd = (pb.pos - pa.pos + n) % n, back = (pa.pos - pb.pos + n) % n;
    const piece = fwd <= back ? walkFrac(pts, pa.pos, pb.pos, 1)
                              : walkFrac(pts, pa.pos, pb.pos, -1);
    const ga = S.graph.stations[a].gcj;
    const d0 = (piece[0][0] - ga[0]) * (piece[0][0] - ga[0]) + (piece[0][1] - ga[1]) * (piece[0][1] - ga[1]);
    const d1 = (piece[piece.length - 1][0] - ga[0]) * (piece[piece.length - 1][0] - ga[0]) +
               (piece[piece.length - 1][1] - ga[1]) * (piece[piece.length - 1][1] - ga[1]);
    if (d1 < d0) piece.reverse();
    pushDedup(out, piece);
    return out;
  }
  for (let k = 0; k < chain.length; k++) {
    const ch = ln._chunks[chain[k]], pts = ch.pts, n = pts.length;
    let piece;
    if (k === 0) {
      const sh = sharedEnd(ch, ln._chunks[chain[1]]);
      const pa = nearPos(na, chain[0]);
      if (!sh || !pa) return null;
      piece = sh.a === 1 ? walkFrac(pts, pa.pos, n - 1, 1) : walkFrac(pts, pa.pos, 0, -1);
    } else if (k === chain.length - 1) {
      const sh = sharedEnd(ln._chunks[chain[k - 1]], ch);
      const pb = nearPos(nb, chain[k]);
      if (!sh || !pb) return null;
      piece = sh.b === 0 ? walkFrac(pts, 0, pb.pos, 1) : walkFrac(pts, n - 1, pb.pos, -1);
    } else {
      const shIn = sharedEnd(ln._chunks[chain[k - 1]], ch);
      const shOut = sharedEnd(ch, ln._chunks[chain[k + 1]]);
      if (!shIn || !shOut) return null;
      piece = (ch.e0 === ch.e1 || (shIn.b === 0 && shOut.a === 1)) ? pts : pts.slice().reverse();
    }
    pushDedup(out, piece);
  }
  return out;
}

/* ====== 悬停路径：进站步行 → 地铁线路 → 出站步行 ====== */
export function buildHoverRoute(sid, hoverGcj) {
  S.hoverRoute = null;
  if (!S.iso || !S.iso.best || !S.states || !S.graph) return;
  let cur = S.iso.best[sid];
  if (cur < 0) return;
  const chain = [];
  let guard = 0;
  while (cur >= 0 && guard++ < 6000) {
    chain.push(cur);
    cur = S.iso.prev[cur];
  }
  if (!chain.length) return;
  chain.reverse();
  const entrySid = S.states[chain[0]].sid;
  const segments = [];
  let seg = null;
  for (let i = 1; i < chain.length; i++) {
    const a = S.states[chain[i - 1]], b = S.states[chain[i]];
    if (a.line !== b.line) { seg = null; continue; }   // 换乘：下一条线另起一段
    if (a.sid === b.sid) continue;
    const ln = S.lineByName ? S.lineByName.get(a.line) : null;
    let pts = ln ? routeTrackPoints(ln, a.sid, b.sid) : null;
    if (!pts || pts.length < 2) pts = [S.graph.stations[a.sid].gcj, S.graph.stations[b.sid].gcj];
    if (!seg || seg.line !== a.line) {
      seg = { line: a.line, lidx: ln ? S.graph.lines.indexOf(ln) : -1, pts: [] };
      segments.push(seg);
    }
    for (let q = 0; q < pts.length; q++) seg.pts.push(pts[q]);
  }
  let entryGcj, exitGcj;
  if (segments.length > 0) {
    const firstSeg = segments[0], lastSeg = segments[segments.length - 1];
    entryGcj = nearestStopDotGcj(entrySid, firstSeg.pts[0], firstSeg.lidx);
    exitGcj = nearestStopDotGcj(sid, lastSeg.pts[lastSeg.pts.length - 1], lastSeg.lidx);
  } else {
    entryGcj = (MS.origin && MS.origin.type === "station" && MS.origin.sid === entrySid)
      ? MS.origin.gcj.slice()
      : nearestStopDotGcj(entrySid, hoverGcj, -1);
    exitGcj = entryGcj;
  }
  S.hoverRoute = { entrySid, exitSid: sid, entryGcj, exitGcj, segments, hoverGcj: [hoverGcj[0], hoverGcj[1]], bornAt: performance.now() };
}

export function drawHoverRoute() {
  if (MS.view !== "iso" || !MS.showHover || !S.hoverRoute || !S.proj) return;
  const hr = S.hoverRoute, o = MS.origin;
  if (!o || (!S.screenStopDots && !S.screenStations)) return;
  const fade = Math.max(0, Math.min(1, (performance.now() - (hr.bornAt || 0)) / 140));
  const hp = toScreen(hr.hoverGcj[0], hr.hoverGcj[1]);
  const exitGcj = hr.exitGcj;
  const entryGcj = hr.entryGcj;

  function walkLeg(a, b) {
    const pa = toScreen(a[0], a[1]), pb = toScreen(b[0], b[1]);
    S.ctx.beginPath();
    S.ctx.moveTo(pa[0], pa[1]);
    S.ctx.lineTo(pb[0], pb[1]);
    S.ctx.setLineDash([4, 4]);
    S.ctx.strokeStyle = "rgba(216, 246, 255, " + (0.55 * fade).toFixed(3) + ")";
    S.ctx.lineWidth = 1.25;
    S.ctx.stroke();
    S.ctx.setLineDash([]);
  }

  S.ctx.save();
  S.ctx.lineCap = "round";
  S.ctx.lineJoin = "round";
  // 出站步行：出站站台 → 悬停点
  walkLeg(exitGcj, hr.hoverGcj);
  // 进站步行：起点 → 进站站台
  if (o.type !== "station") walkLeg(o.gcj, entryGcj);
  // 地铁段：沿真实轨道、用线路自身颜色高亮
  for (let i = 0; i < hr.segments.length; i++) {
    const sg = hr.segments[i];
    const ln = S.lineByName ? S.lineByName.get(sg.line) : null;
    const col = (ln && ln.color) || "#7dd3fc";
    const pts = new Array(sg.pts.length);
    for (let q = 0; q < sg.pts.length; q++) pts[q] = toScreen(sg.pts[q][0], sg.pts[q][1]);
    if (pts.length < 2) continue;
    const trace = () => {
      S.ctx.beginPath();
      S.ctx.moveTo(pts[0][0], pts[0][1]);
      for (let q = 1; q < pts.length; q++) S.ctx.lineTo(pts[q][0], pts[q][1]);
    };
    S.ctx.globalAlpha = 0.16 * fade;
    trace();
    S.ctx.strokeStyle = col;
    S.ctx.lineWidth = 5.5;
    S.ctx.stroke();
    S.ctx.globalAlpha = 0.92 * fade;
    trace();
    S.ctx.strokeStyle = col;
    S.ctx.lineWidth = 2.4;
    S.ctx.stroke();
    S.ctx.globalAlpha = 0.55 * fade;
    trace();
    S.ctx.strokeStyle = "#ffffff";
    S.ctx.lineWidth = 0.8;
    S.ctx.stroke();
  }
  S.ctx.globalAlpha = 1;
  // 进站 / 出站空心圆环（贴合站台点，不画实心黑点）
  const drew = new Set();
  [[hr.exitSid, exitGcj, true], [hr.entrySid, entryGcj, false]].forEach(([sid, gcj, isExit]) => {
    if (drew.has(sid)) return;
    drew.add(sid);
    const sp = toScreen(gcj[0], gcj[1]);
    if (!sp) return;
    S.ctx.beginPath();
    S.ctx.arc(sp[0], sp[1], 3.8, 0, TAU);
    S.ctx.strokeStyle = isExit
      ? "rgba(255,255,255," + (0.95 * fade).toFixed(3) + ")"
      : "rgba(125,211,252," + (0.95 * fade).toFixed(3) + ")";
    S.ctx.lineWidth = 1.4;
    S.ctx.stroke();
  });
  // 悬停点
  S.ctx.beginPath();
  S.ctx.arc(hp[0], hp[1], 2.4, 0, TAU);
  S.ctx.fillStyle = "rgba(255,255,255," + (0.95 * fade).toFixed(3) + ")";
  S.ctx.fill();
  S.ctx.restore();
}
