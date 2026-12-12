import { METRO_CITIES, MS, S, $, bridge } from "./state.js";
import { ensureData } from "./data.js";
import { computeIsochrone, setOriginLandmark } from "./router.js";
import { resizeCanvas, syncViewImmediate, frame } from "./render.js";
import {
  onMapClick, onMapMove, hideTooltip, setMapInteracting,
  focusMetroCity, syncMetroCityUI, renderMetroDrawerList, setMetroView, bindUI
} from "./ui.js";

/* ================= 对主程序暴露的接口 ================= */
export function onModeChange(mode, opts) {
  const wasActive = MS.active;
  if (mode === "drive") {
    MS.active = false;
    hideTooltip();
    return;
  }
  MS.active = true;
  MS.timeMin = 18 * 60;
  try {
    const sp = new URLSearchParams(location.search);
    const reqMc = sp.get("mcity") || (sp.get("city") === "sh" ? "sh" : null);
    if (reqMc && METRO_CITIES[reqMc]) MS.cityId = reqMc;
  } catch (e) {}
  syncMetroCityUI();
  const targetView = (opts && opts.subView === "walk")
    ? "walk"
    : (opts && opts.subView === "iso" ? "iso" : MS.view);
  setMetroView(targetView);
  const cid = MS.cityId;
  ensureData(cid).then(() => {
    if (MS.cityId !== cid) return;
    if (MS.view === "iso" && MS.origin) {
      computeIsochrone();
    }
    if (!wasActive) focusMetroCity(cid);
    MS.rebuildPending = true;
    MS.projDirty = true;
    S.staticDirty = true;
  }).catch(() => {});
}

export function afterMapReady() {
  const db = bridge();
  const map = db.map;
  if (!map) return;
  MS.mapReady = true;
  MS.projDirty = true;
  if (!S.mapHooked) {
    S.mapHooked = true;
    const onSync = () => {
      if (MS.active) syncViewImmediate();
    };
    const onSettle = () => {
      setMapInteracting(false);
      MS.projDirty = true;
      S.staticDirty = true;
    };
    map.on("mapmove", onSync);
    map.on("zoomchange", onSync);
    map.on("moveend", onSettle);
    map.on("zoomend", onSettle);
    map.on("dragstart", () => setMapInteracting(true));
    map.on("zoomstart", () => setMapInteracting(true));
    map.on("dragend", onSettle);
    map.on("resize", onSettle);
    map.on("click", onMapClick);
    map.on("mousemove", onMapMove);
    map.on("mouseout", hideTooltip);
  }
  if (MS.active) {
    try { map.setZooms([8, 19]); } catch (e) {}
    focusMetroCity(MS.cityId);
  }
}

export function syncOriginFromDrive(id) {
  if (MS.cityId !== "bj") return;
  if (!S.graph) { MS.pendingDriveId = id; return; }
  const lm = S.graph.landmarks.find(x => x.id === id);
  if (lm) setOriginLandmark(lm, true);
}

export function initModule() {
  S.canvas = $("#metroOverlay");
  if (!S.canvas) return;
  S.ctx = S.canvas.getContext("2d");
  resizeCanvas();
  bindUI();
  requestAnimationFrame(frame);
}

initModule();

const MetroModule = { onModeChange, afterMapReady, syncOriginFromDrive, renderDrawerList: renderMetroDrawerList };
window.MetroModule = MetroModule;

bridge().init().catch(err => {
  console.error(err);
  document.getElementById("heroStory").textContent = "数据加载失败";
});
