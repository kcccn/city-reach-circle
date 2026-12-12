export const METRO_CITIES = {
  bj: {
    id: "bj",
    name: "北京",
    dataBase: "data/beijing_metro/",
    center: [116.3974, 39.9087],
    zoom: 11.35,
    defaultOriginId: "guomao"
  },
  sh: {
    id: "sh",
    name: "上海",
    dataBase: "data/shanghai_metro/",
    center: [121.4737, 31.2304],
    zoom: 11.35,
    defaultOriginId: "people_sq"
  }
};
export const DATA_BASE = METRO_CITIES.bj.dataBase;
export const TAU = Math.PI * 2;
export const PI = Math.PI;
export const $ = sel => document.querySelector(sel);
export const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
export const fmtInt = v => Math.round(v).toLocaleString("en-US");
export const fmt1 = v => (Math.round(v * 10) / 10).toFixed(1);

export const bridge = () => window.DriveBridge;
export function wgsToGcj(lon, lat) {
  return window.DriveBridge.wgsToGcj(lon, lat);
}
export function fmtTimeMin(m) {
  return window.DriveBridge.fmtTimeMin(m);
}
export function showToast(msg) {
  return window.DriveBridge.showToast(msg);
}

/* ---- GCJ-02 -> WGS-84（逆变换，供地图点击使用） ---- */
function outOfChina2(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
export function gcj02ToWgs84(lng, lat) {
  if (outOfChina2(lng, lat)) return [lng, lat];
  let x = lng, y = lat;
  for (let i = 0; i < 3; i++) {
    const g = wgsToGcj(x, y);
    x -= g[0] - lng;
    y -= g[1] - lat;
  }
  return [x, y];
}

/* ---- 状态 ---- */
export const MS = {
  active: false,
  cityId: "bj",            // bj | sh
  view: "iso",             // iso | walk
  maxMin: 45,
  walkMaxMin: 10,
  timeMin: 18 * 60,        // 0..1435, synced with drive mode state.timeMin
  origin: null,            // {type,name,gcj,wgs,sid}
  showMetro: true,
  showHover: true,
  rebuildPending: false,
  projDirty: true,
  mapReady: false,
  pendingDriveId: null,
  glReady: false
};

/* ---- 共享可变模块状态 ---- */
export const S = {
  GRID_W: 1,
  GRID_H: 1,
  N_PIX: 1,
  GRID_LON0: 0,
  GRID_LAT1: 0,
  GRID_DLON: 1,
  GRID_DLAT: 1,
  gridEdgeBB: [0, 0, 1, 1],
  PATCH: null,             // Uint8Array(nStations * S * S), 0.1 min / step, 255 = unreachable
  PS: 128,
  PHALF: 64,
  PCELL: 31.25,
  PSTEP: 0.1,
  PCOS: 0.766,
  stMX: null,
  stMY: null,
  stGX: null,
  stGY: null,
  walkMin: null,
  walkTexBuf: null,

  glTexBuf: null,

  graph: null,
  cityCache: new Map(),
  loadPromise: null,
  loadedCityId: null,
  mapHooked: false,

  st0Arr: undefined,
  w0Arr: undefined,
  st1Arr: undefined,
  w1Arr: undefined,
  states: [],
  stateKey: new Map(),
  stationStates: [],
  adj: [],
  iso: null,
  timeGrid: null,

  offCanvas: null,
  offCtx: null,
  offImage: null,
  staticCanvas: null,
  staticCtx: null,
  staticProj: null,
  staticDirty: true,
  lastStaticKey: "",
  stopDotsByLine: null,
  gridRect: null,
  screenLines: null,
  screenTracks: null,
  screenSpans: null,
  screenStations: null,
  screenEntrances: null,
  screenStopDots: null,
  screenPlatLabels: null,
  reachStations: null,     // [{sid, w}] stations walkable within 30 min from a picked point
  lineByName: null,        // line name -> line object (color, stitched track polyline)
  hoverRoute: null,        // {entrySid, exitSid, segments, hoverGcj}
  circleRadius: 24,
  pixelAreaKm2: 0.0189,
  proj: null,
  canvas: null,
  ctx: null,
  dpr: 1,
  cssW: 0,
  cssH: 0,
  smoothTmp: null
};

// Official Beijing Metro weekday timetable profile per line:
// [firstMin, lastMin, peakHeadwaySec, offPeakHeadwaySec, nightHeadwaySec]
export const METRO_TIMETABLE = {
  "1号线/八通线": [300, 1405, 120, 240, 390],
  "2号线":       [305, 1400, 120, 240, 390],
  "3号线":       [315, 1395, 180, 330, 480],
  "4号线/大兴线": [300, 1400, 120, 250, 420],
  "5号线":       [300, 1395, 125, 255, 420],
  "6号线":       [300, 1400, 130, 260, 420],
  "7号线":       [310, 1395, 150, 280, 450],
  "8号线":       [305, 1395, 145, 270, 450],
  "9号线":       [310, 1395, 150, 285, 450],
  "10号线":      [300, 1405, 120, 240, 390],
  "11号线":      [330, 1350, 270, 420, 540],
  "12号线":      [315, 1395, 180, 330, 480],
  "13号线":      [305, 1390, 150, 300, 480],
  "14号线":      [310, 1390, 150, 290, 450],
  "15号线":      [315, 1380, 180, 340, 510],
  "16号线":      [315, 1380, 180, 330, 480],
  "17号线":      [315, 1380, 180, 330, 480],
  "18号线":      [320, 1370, 210, 360, 510],
  "19号线":      [320, 1395, 180, 330, 480],
  "房山线":      [315, 1360, 180, 360, 540],
  "昌平线":      [315, 1365, 180, 360, 540],
  "亦庄线":      [320, 1365, 210, 360, 540],
  "燕房线":      [325, 1345, 270, 450, 600],
  "S1线":        [325, 1345, 270, 420, 570],
  "首都机场线":  [360, 1365, 480, 540, 600],
  "大兴机场线":  [360, 1360, 480, 540, 600],
  "西郊线":      [330, 1290, 360, 480, 600],
  "亦庄T1线":    [335, 1290, 360, 480, 600],
  // Shanghai Metro specific lines (numbered 1..18 share defaults or explicit profiles below)
  "浦江线":      [315, 1350, 240, 420, 540],
  "磁浮线":      [405, 1300, 900, 1200, 1200],
  "市域机场线":  [360, 1320, 900, 900, 900]
};
export const DEFAULT_TT = [315, 1380, 180, 330, 480];

export function lineStatusAt(lineName, tMin) {
  const tt = METRO_TIMETABLE[lineName] || DEFAULT_TT;
  const m = ((tMin % 1440) + 1440) % 1440;
  if (m < tt[0] || m > tt[1]) return { open: false, waitSec: Infinity };
  const h = m / 60.0;
  let hw;
  if ((h >= 7.2 && h <= 9.2) || (h >= 17.3 && h <= 19.5)) hw = tt[2];
  else if (h >= 21.0 || h < 6.0) hw = tt[4];
  else hw = tt[3];
  return { open: true, waitSec: hw * 0.5 };
}

export function metroCrowdAt(tMin) {
  const h = (((tMin % 1440) + 1440) % 1440) / 60.0;
  // Returns { boardingSec, transferWalkMult, rushVisual }
  if (h >= 7.25 && h <= 9.15) return { boardingSec: 255, transferWalkMult: 1.18, rushVisual: 0.72 };
  if (h >= 17.4 && h <= 19.4) return { boardingSec: 215, transferWalkMult: 1.14, rushVisual: 0.55 };
  if (h >= 21.0 || h < 6.0)  return { boardingSec: 150, transferWalkMult: 1.00, rushVisual: 0.0 };
  return { boardingSec: 165, transferWalkMult: 1.00, rushVisual: 0.15 };
}

export const LANDMARK_STATION_MAP = {
  zgc: "中关村", xeqi: "西二旗", wangjing: "望京", wdk: "五道口",
  shangdi: "上地", jxxq: "酒仙桥", ftkjy: "丰台科技园", yizhuang: "亦庄桥",
  guomao: "国贸", xidan: "西单", jrj: "复兴门", slt: "团结湖",
  lize: "丽泽商务区", oly: "奥林匹克公园", wfj: "王府井",
  hlg: "回龙观", tty: "天通苑", tongzhou: "通州北苑",
  changping: "昌平", shunyi: "顺义", daxing: "黄村西大街",
  liangxiang: "良乡大学城西", shahe: "沙河", gucheng: "古城",
  t3: "首都机场3号航站楼", pkx: "大兴机场",
  bjs: "北京南站", bjw: "北京西站", bjz: "北京站", bjcy: "朝阳",
  // Shanghai landmarks
  zhangjiang: "张江高科", caohejing: "漕河泾开发区", zizhu: "紫竹高新区", shibei: "汶水路",
  people_sq: "人民广场", lujiazui: "陆家嘴", xujiahui: "徐家汇", jingansi: "静安寺",
  shijidadao: "世纪大道", xintiandi: "一大会址·新天地", wujiaochang: "五角场",
  zhongshan: "中山公园", xinzhuang: "莘庄", jiading: "嘉定新城", songjiang: "松江新城",
  dishuihu: "滴水湖", hongqiao: "虹桥火车站", pudong_ap: "浦东1号2号航站楼",
  sh_station: "上海火车站", sh_south: "上海南站"
};

export const ISO_BANDS = [
  { max: 15,  r: 103, g: 232, b: 249, a: 0.60, er: 156, eg: 246, eb: 255 },
  { max: 30,  r: 56,  g: 189, b: 248, a: 0.54, er: 118, eg: 214, eb: 255 },
  { max: 45,  r: 129, g: 140, b: 248, a: 0.48, er: 172, eg: 178, eb: 255 },
  { max: 60,  r: 232, g: 121, b: 249, a: 0.42, er: 244, eg: 164, eb: 255 },
  { max: 1e9, r: 251, g: 113, b: 133, a: 0.38, er: 255, eg: 156, eb: 168 }
];
export const WALK_BANDS = [
  { max: 5,  r: 16,  g: 185, b: 129, a: 0.72, er: 120, eg: 255, eb: 212 },
  { max: 10, r: 14,  g: 165, b: 233, a: 0.58, er: 140, eg: 224, eb: 255 },
  { max: 15, r: 245, g: 158, b: 11,  a: 0.34, er: 255, eg: 214, eb: 128 }
];
export const MULTI_COLORS = [
  null,
  { r: 56,  g: 189, b: 248, a: 0.42, er: 150, eg: 224, eb: 255 },
  { r: 167, g: 139, b: 250, a: 0.48, er: 206, eg: 188, eb: 255 },
  { r: 251, g: 191, b: 36,  a: 0.52, er: 255, eg: 224, eb: 150 },
  { r: 244, g: 114, b: 182, a: 0.58, er: 255, eg: 170, eb: 222 }
];
export const EDGE_ALPHA = 160;   // 柔化后的分档描边透明度

export function isoBandIndex(t) {
  if (t <= 15) return 0;
  if (t <= 30) return 1;
  if (t <= 45) return 2;
  if (t <= 60) return 3;
  return 4;
}

export function merc(lng, lat) {
  const x = (lng + 180) / 360;
  const s = Math.sin(lat * PI / 180);
  const y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * PI);
  return [x, y];
}

export function toScreen(lng, lat) {
  if (!S.proj) return [0, 0];
  const m = merc(lng, lat);
  return [S.proj.ox + m[0] * S.proj.kx, S.proj.oy + m[1] * S.proj.ky];
}
