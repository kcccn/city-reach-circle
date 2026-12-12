import {
  METRO_CITIES, MS, S, $, bridge, clamp, gcj02ToWgs84, toScreen
} from "./state.js";
import { ensureData } from "./data.js";
import {
  patchLookup, computeIsochrone, setOriginStation, setOriginPoint, setOriginLandmark
} from "./router.js";
import { routeLines, buildHoverRoute } from "./hover-route.js";

/* ================= 交互 ================= */
export function onMapClick(e) {
  if (!MS.active || MS.view !== "iso" || !S.graph) return;
  const lng = e.lnglat.getLng(), lat = e.lnglat.getLat();
  if (S.screenStopDots && S.graph.stop_dots) {
    let bestIdx = -1, bd = 14 * 14;
    for (let i = 0; i < S.screenStopDots.length; i++) {
      const sd = S.screenStopDots[i];
      const dx = sd[0] - e.pixel.x, dy = sd[1] - e.pixel.y;
      const dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; bestIdx = i; }
    }
    if (bestIdx >= 0) {
      const raw = S.graph.stop_dots[bestIdx];
      setOriginStation(raw[2], [raw[0], raw[1]]);
      return;
    }
  }
  const wg = gcj02ToWgs84(lng, lat);
  setOriginPoint(wg[0], wg[1], lng, lat);
}

let hoverTimer = null;
let mapInteracting = false;

export function isMapInteracting() {
  return mapInteracting;
}

export function setMapInteracting(v) {
  mapInteracting = !!v;
  if (mapInteracting) hideTooltip();
}

function shortLineName(name) {
  return (name || "").split("/")[0].replace(/(?:号线|线)$/, "");
}

function badgeTextColor(hex) {
  if (!hex || hex[0] !== "#") return "#ffffff";
  const h = hex.length === 4
    ? hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3]
    : hex.slice(1, 7);
  if (h.length !== 6) return "#ffffff";
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 175 ? "#0b1220" : "#ffffff";
}

function segHitsRect(x0, y0, x1, y1, rx0, ry0, rx1, ry1) {
  if ((x0 < rx0 && x1 < rx0) || (x0 > rx1 && x1 > rx1) ||
      (y0 < ry0 && y1 < ry0) || (y0 > ry1 && y1 > ry1)) return false;
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - rx0, rx1 - x0, y0 - ry0, ry1 - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

function collectAvoidGeom(px, py) {
  const pts = [{ x: px, y: py, r: 12 }];
  const segs = [];
  const o = MS.origin;
  if (o && o.gcj && S.proj) {
    const op = toScreen(o.gcj[0], o.gcj[1]);
    pts.push({ x: op[0], y: op[1], r: 14 });
  }
  const hr = S.hoverRoute;
  if (hr && S.proj) {
    const ep = toScreen(hr.exitGcj[0], hr.exitGcj[1]);
    segs.push([ep[0], ep[1], px, py]);
    if (o && o.type !== "station" && o.gcj) {
      const op = toScreen(o.gcj[0], o.gcj[1]);
      const np = toScreen(hr.entryGcj[0], hr.entryGcj[1]);
      segs.push([op[0], op[1], np[0], np[1]]);
    }
    for (let i = 0; i < hr.segments.length; i++) {
      const spts = hr.segments[i].pts;
      if (!spts || spts.length < 2) continue;
      let prev = toScreen(spts[0][0], spts[0][1]);
      for (let q = 1; q < spts.length; q++) {
        const cur = toScreen(spts[q][0], spts[q][1]);
        segs.push([prev[0], prev[1], cur[0], cur[1]]);
        prev = cur;
      }
    }
  }
  return { pts, segs };
}

function placeMetroTip(tip, px, py) {
  const rect = $("#map").getBoundingClientRect();
  const tipW = tip.offsetWidth || 168;
  const tipH = tip.offsetHeight || 52;
  const minX = 14, maxX = Math.max(minX, rect.width - 14 - tipW);
  const minY = 68, maxY = Math.max(minY, rect.height - 92 - tipH);
  const { pts, segs } = collectAvoidGeom(px, py);
  const margin = 6;
  const rings = [16, 34, 62, 100];

  let bestX = clamp(px - tipW / 2, minX, maxX);
  let bestY = clamp(py - 16 - tipH, minY, maxY);
  let bestHits = Infinity;

  outer:
  for (let ri = 0; ri < rings.length; ri++) {
    const d = rings[ri];
    const dDiag = d * 0.72;
    const cands = [
      [px - tipW / 2,    py - d - tipH],
      [px - tipW / 2,    py + d],
      [px + d,           py - tipH / 2],
      [px - d - tipW,    py - tipH / 2],
      [px + dDiag,       py - dDiag - tipH],
      [px - dDiag - tipW, py - dDiag - tipH],
      [px + dDiag,       py + dDiag],
      [px - dDiag - tipW, py + dDiag]
    ];
    for (let ci = 0; ci < cands.length; ci++) {
      const cx = cands[ci][0], cy = cands[ci][1];
      if (cx < minX || cx > maxX || cy < minY || cy > maxY) continue;
      const rx0 = cx - margin, ry0 = cy - margin;
      const rx1 = cx + tipW + margin, ry1 = cy + tipH + margin;
      let hits = 0;
      for (let pi = 0; pi < pts.length; pi++) {
        const pt = pts[pi];
        if (pt.x + pt.r >= rx0 && pt.x - pt.r <= rx1 && pt.y + pt.r >= ry0 && pt.y - pt.r <= ry1) {
          hits += 10;
        }
      }
      for (let si = 0; si < segs.length; si++) {
        const sg = segs[si];
        if (segHitsRect(sg[0], sg[1], sg[2], sg[3], rx0, ry0, rx1, ry1)) hits++;
      }
      if (hits < bestHits) {
        bestHits = hits;
        bestX = cx;
        bestY = cy;
        if (hits === 0) break outer;
      }
    }
  }

  tip.style.left = (rect.left + bestX) + "px";
  tip.style.top = (rect.top + bestY) + "px";
}

export function onMapMove(e) {
  hideTooltip();
  if (!MS.active || MS.view !== "iso" || !MS.showHover || !S.iso || !MS.origin || !S.graph || mapInteracting) return;
  const lng = e.lnglat.getLng(), lat = e.lnglat.getLat();
  const px = e.pixel.x, py = e.pixel.y;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (!MS.active || MS.view !== "iso" || !MS.showHover || mapInteracting || !S.iso || !MS.origin || !S.graph) return;
    const wg = gcj02ToWgs84(lng, lat);
    const list = patchLookup(wg[0], wg[1]);
    if (!list.length) return;

    const T = S.iso.T;
    let t = Infinity, sid = -1, wmin = Infinity;
    for (let q = 0; q < list.length; q++) {
      const a = T[list[q].sid] + list[q].w;
      if (a < t) { t = a; sid = list[q].sid; wmin = list[q].w; }
    }
    if (sid < 0 || !isFinite(t) || t > 120) return;

    const tip = $("#metroTip");
    if (t > MS.maxMin) {
      S.hoverRoute = null;
      tip.classList.add("is-over");
      tip.querySelector(".mt-time").innerHTML = Math.max(1, Math.round(t)) + "<small>分</small>";
      tip.querySelector(".mt-badges").innerHTML = '<span class="mt-over-note">超出当前 ' + MS.maxMin + " 分</span>";
      placeMetroTip(tip, px, py);
      tip.classList.add("show");
      return;
    }

    tip.classList.remove("is-over");
    buildHoverRoute(sid, [lng, lat]);

    const walkOutMin = wmin;
    let walkInMin = 0;
    if (MS.origin.type !== "station") {
      const entrySid = S.hoverRoute ? S.hoverRoute.entrySid : -1;
      if (entrySid >= 0) {
        const srcList = S.reachStations || patchLookup(MS.origin.wgs[0], MS.origin.wgs[1]);
        for (let k = 0; k < srcList.length; k++) {
          if (srcList[k].sid === entrySid) { walkInMin = srcList[k].w; break; }
        }
      }
    }
    const totalMin = Math.max(1, Math.round(t));
    const metroMin = Math.max(0, t - walkInMin - walkOutMin);
    const lines = routeLines(sid);

    tip.querySelector(".mt-time").innerHTML = totalMin + "<small>分</small>";

    const badgesEl = tip.querySelector(".mt-badges");
    if (lines.length && metroMin >= 0.5) {
      const shown = lines.slice(0, 3);
      let bHtml = shown.map(ln => {
        const col = (S.lineByName && S.lineByName.get(ln)?.color) || "#38bdf8";
        const fg = badgeTextColor(col);
        return '<span class="mt-badge" style="background:' + col + ';color:' + fg + '">' + shortLineName(ln) + "</span>";
      }).join('<span class="mt-arrow">›</span>');
      if (lines.length > 3) bHtml += '<span class="mt-arrow">…</span>';
      badgesEl.innerHTML = bHtml;
    } else {
      badgesEl.innerHTML = '<span class="mt-badge walk-only">步行</span>';
    }

    const barEl = tip.querySelector(".mt-bar");
    let barHtml = "";
    if (walkInMin >= 0.5) {
      barHtml += '<span class="mt-seg walk" style="flex:' + walkInMin.toFixed(2) + '"></span>';
    }
    if (metroMin >= 0.5) {
      const sliceLines = lines.length ? lines : ["地铁"];
      const slices = sliceLines.map(ln => {
        const col = (S.lineByName && S.lineByName.get(ln)?.color) || "#38bdf8";
        return '<span class="mt-seg metro-line" style="background:' + col + '"></span>';
      }).join("");
      barHtml += '<span class="mt-seg metro-wrap" style="flex:' + metroMin.toFixed(2) + '">' + slices + "</span>";
    }
    if (walkOutMin >= 0.5) {
      barHtml += '<span class="mt-seg walk" style="flex:' + walkOutMin.toFixed(2) + '"></span>';
    }
    if (!barHtml) barHtml = '<span class="mt-seg walk" style="flex:1"></span>';
    barEl.innerHTML = barHtml;

    const subEl = tip.querySelector(".mt-sub");
    if (metroMin < 0.5) {
      subEl.textContent = "步行 " + Math.max(1, Math.round(walkInMin + walkOutMin)) + " 分钟";
    } else if (walkInMin >= 0.5) {
      subEl.textContent = "步 " + Math.round(walkInMin) + " · 乘 " + Math.round(metroMin) + " · 步 " + Math.round(walkOutMin);
    } else {
      subEl.textContent = "乘 " + Math.round(metroMin) + " · 步 " + Math.round(walkOutMin);
    }

    placeMetroTip(tip, px, py);
    tip.classList.add("show");
  }, 120);
}

export function hideTooltip() {
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
  S.hoverRoute = null;
  const tip = $("#metroTip");
  if (tip) tip.classList.remove("show");
}

/* ================= UI ================= */
export function focusMetroCity(cityId) {
  const map = bridge().map;
  if (!map) return;
  const cfg = METRO_CITIES[cityId || MS.cityId] || METRO_CITIES.bj;
  try {
    if (map.setZooms) map.setZooms([8, 19]);
    if (map.setZoomAndCenter) map.setZoomAndCenter(cfg.zoom, cfg.center, false, 300);
    else { map.setZoom(cfg.zoom); map.setCenter(cfg.center); }
  } catch (e) { /* ignore */ }
}

export function focusBeijing() {
  focusMetroCity(MS.cityId);
}

export function syncMetroCityUI() {
  const cid = METRO_CITIES[MS.cityId] ? MS.cityId : "bj";
  document.querySelectorAll("#metroCitySwitch .mode-btn").forEach(b => {
    const on = b.dataset.metroCity === cid;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
}

export function setMetroCity(cityId) {
  const next = METRO_CITIES[cityId] ? cityId : "bj";
  if (MS.cityId === next && S.loadedCityId === next && S.graph) {
    focusMetroCity(next);
    return;
  }
  MS.cityId = next;
  syncMetroCityUI();
  hideTooltip();
  S.hoverRoute = null;
  S.iso = null;
  const glRenderer = bridge().glRenderer;
  if (glRenderer) glRenderer.clear();
  try {
    const sp = new URLSearchParams(location.search);
    if (next === "bj") sp.delete("mcity");
    else sp.set("mcity", next);
    const qs = sp.toString();
    history.replaceState(null, "", qs ? "?" + qs : location.pathname);
  } catch (e) {}
  focusMetroCity(next);
  ensureData(next).then(() => {
    if (MS.cityId !== next) return;
    if (MS.view === "iso" && MS.origin) computeIsochrone();
    MS.rebuildPending = true;
    MS.projDirty = true;
    S.staticDirty = true;
  }).catch(() => {});
}

export function renderMetroDrawerList(box, filter = "", closeOverlays) {
  if (!box || !S.graph || !S.graph.landmarks || !S.graph.landmarks.length) return false;
  const groups = ["科技园区", "核心商圈", "通勤居住", "交通枢纽"];
  const kw = (filter || "").trim().toLowerCase();
  const activeName = MS.origin ? MS.origin.name : "";
  box.innerHTML = groups.map(g => {
    const list = S.graph.landmarks.filter(o =>
      o.group === g && (!kw || o.name.toLowerCase().includes(kw) || o.id.toLowerCase().includes(kw))
    );
    if (!list.length) return "";
    return (
      '<div>' +
        '<div class="drawer-group-title">' + g + '</div>' +
        '<div class="drawer-chips">' +
          list.map(o => '<button class="drawer-chip ' + (o.name === activeName ? "active" : "") + '" data-lm-id="' + o.id + '">' + o.name + '</button>').join("") +
        '</div>' +
      '</div>'
    );
  }).join("");
  box.querySelectorAll(".drawer-chip").forEach(b => {
    b.addEventListener("click", () => {
      const lm = S.graph.landmarks.find(x => x.id === b.dataset.lmId);
      if (!lm) return;
      if (window.innerWidth <= 720 && typeof closeOverlays === "function") {
        closeOverlays();
      } else {
        box.querySelectorAll(".drawer-chip").forEach(x => x.classList.toggle("active", x === b));
      }
      setOriginLandmark(lm, false);
    });
  });
  return true;
}

export function syncMetroViewUI() {
  const view = MS.view === "walk" ? "walk" : "iso";
  document.body.dataset.metroView = view;
  document.querySelectorAll("#metroViewSwitch .md-seg-btn").forEach(b => {
    const on = b.dataset.view === view;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  const prefix = $("#timePrefix");
  const slider = $("#timeSlider");
  const readout = $("#timeReadout");
  if (view === "walk") {
    if (prefix) prefix.textContent = "走多久";
    if (slider) {
      slider.min = "3";
      slider.max = "30";
      slider.step = "1";
      slider.value = String(MS.walkMaxMin);
    }
    if (readout) readout.textContent = MS.walkMaxMin + " 分钟";
  } else {
    if (prefix) prefix.textContent = "坐多久";
    if (slider) {
      slider.min = "15";
      slider.max = "120";
      slider.step = "1";
      slider.value = String(MS.maxMin);
    }
    if (readout) readout.textContent = MS.maxMin + " 分钟";
  }
}

export function setMetroView(view) {
  const next = view === "walk" ? "walk" : "iso";
  const changed = MS.view !== next;
  MS.view = next;
  syncMetroViewUI();
  hideTooltip();
  if (S.graph) {
    if (next === "iso" && MS.origin) computeIsochrone();
    if (changed || next === "walk") {
      MS.rebuildPending = true;
      S.staticDirty = true;
    }
  }
}

export function bindUI() {
  document.querySelectorAll("#metroCitySwitch .mode-btn").forEach(btn => {
    btn.addEventListener("click", () => setMetroCity(btn.dataset.metroCity));
  });

  document.querySelectorAll("#metroViewSwitch .md-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => setMetroView(btn.dataset.view));
  });

  const slider = $("#timeSlider");
  if (slider) {
    slider.addEventListener("input", () => {
      const val = Number(slider.value);
      const glRenderer = bridge().glRenderer;
      if (MS.view === "iso") {
        MS.maxMin = val;
        $("#timeReadout").textContent = val + " 分钟";
        if (glRenderer) glRenderer.setRawParams(val * 60.0);
      } else {
        MS.walkMaxMin = val;
        $("#timeReadout").textContent = val + " 分钟";
        if (glRenderer) glRenderer.setRawParams(val * 60.0);
      }
    });
  }

  const tMetro = $("#toggleMetro");
  if (tMetro) {
    tMetro.classList.toggle("active", MS.showMetro);
    tMetro.addEventListener("click", () => {
      MS.showMetro = !MS.showMetro;
      tMetro.classList.toggle("active", MS.showMetro);
    });
  }

  const tHover = $("#toggleHover");
  if (tHover) {
    tHover.classList.toggle("active", MS.showHover);
    tHover.addEventListener("click", function () {
      MS.showHover = !MS.showHover;
      this.classList.toggle("active", MS.showHover);
      if (!MS.showHover) hideTooltip();
    });
  }

  syncMetroCityUI();
  syncMetroViewUI();
}
