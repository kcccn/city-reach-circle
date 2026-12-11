# 北京地铁等时图 + 10 分钟步行覆盖图 — 前端开发规格书（DeepSeek 交接版）

请基于以下已生成好的本地静态数据，编写一个**零构建、单文件 HTML** 页面：`web/metro.html`（直接放在 `web/` 目录下，通过本地静态服务器打开 `http://localhost:8000/metro.html` 即可运行）。

---

## 1. 视觉风格与技术约束

- **整体美学**：沿用暗色赛博/地理信息风格（深海蓝黑底 `#060b16` + 玻璃拟态 HUD `rgba(8,13,26,0.78)` + `backdrop-filter: blur(20px)` + 霓虹青/天蓝/琥珀/珊瑚色阶），桌面端与移动端均可用。
- **底图**：使用高德地图 JS API 2.0（与 `web/index.html` 相同 Key 与暗色滤镜风格）：
  ```html
  <script>
    window._AMapSecurityConfig = { securityJsCode: "6d50ab097d3bdc0dd445ce70c4919cf7" };
  </script>
  <script src="https://webapi.amap.com/maps?v=2.0&key=8be82ed3301f2a002051a9c97b50006d"></script>
  ```
  - 高德地图默认使用 `mapStyle: "amap://styles/darkblue"`，初始中心 `[116.3974, 39.9087]`（GCJ-02），`zoom: 11.2`。
  - **必须保留**左下角 `.amap-logo` / `.amap-copyright`，并在页脚/说明中保留 `© OpenStreetMap contributors (ODbL)` 署名。
- **叠加层渲染**：使用全屏 `<canvas id="overlayCanvas">`（或 WebGL2，Canvas 2D `ImageData` 配合离屏 `512×448` canvas + `drawImage` 投影到高德地图 `lngLatToContainer` 四角也极快且稳定），随高德地图 `mapmove / zoomchange / resize` 实时重绘。
- **坐标系注意**：
  - 高德地图使用 **GCJ-02**；
  - `walk_grid.bin` 网格边界 `bbox_wgs` 是 **WGS-84**，渲染到高德地图前需将 `bbox_wgs` 的西南角 `(lon0, lat0)` 和东北角 `(lon1, lat1)` 用标准 `wgs84ToGcj02` 转为 GCJ-02 后再用 `map.lngLatToContainer()` 定位！
  - `metro_graph.json` 中的 `stations[i].gcj`、`lines[i].coords_gcj`、`landmarks[i].gcj` **已预先转为 GCJ-02**，可直接用于高德绘图与标注。

---

## 2. 已生成的本地数据协议（路径相对 `web/metro.html`）

### 2.1 `data/beijing_metro/metro_graph.json`（106.9 KB）

```json
{
  "city": "beijing",
  "city_name": "北京",
  "grid": {
    "w": 512,
    "h": 448,
    "bbox_wgs": [116.02, 39.66, 116.78, 40.26]
  },
  "params": {
    "walk_speed_kmh": 4.5,
    "boarding_sec": 210,
    "egress_sec": 75
  },
  "ring_stats": [
    {
      "ring": "二环内", "radius_km": 4.4, "area_km2": 60.8,
      "real_5m_pct": ..., "real_10m_pct": 64.1, "real_15m_pct": ...,
      "naive_800m_pct": 86.7, "multi_line_10m_pct": 40.6,
      "illusion_gap_pct": 26.2, "real_10m_km2": 39.0
    }
    // 依次为：二环内、三环内、四环内、五环内、六环内
  ],
  "lines": [
    {
      "name": "1号线/八通线",
      "color": "#A12830",
      "stops": [12, 45, ...],
      "coords_gcj": [[116.xxx, 39.xxx], ...]
    }
    // 共 28 条运营轨交线路
  ],
  "stations": [
    {
      "id": 0,
      "name": "国贸",
      "wgs": [116.4559, 39.9086],
      "gcj": [116.4621, 39.9099],
      "lines": ["1号线/八通线", "10号线"],
      "n_ent": 6
    }
    // 共 420 个统一地铁站，id 严格等于数组下标 0..419
  ],
  "edges": [
    [u_sid, v_sid, "1号线/八通线", 138.4]
    // 有向站间运行边（单位：秒，已含停站时间）
  ],
  "transfers": [
    [sid, "1号线/八通线", "10号线", 315.2]
    // 换乘边（单位：秒，已含站台间真实步行 + 候车）
  ],
  "landmarks": [
    {
      "id": "guomao", "name": "国贸 CBD", "group": "核心商圈",
      "wgs": [116.456, 39.9085], "gcj": [116.4622, 39.9098],
      "has_car_field": true
    }
    // 25 个核心地标（与 EP01 开车版对齐）
  ]
}
```

### 2.2 `data/beijing_metro/walk_grid.bin`（1,568 KB，固定 `512 × 448 × 7` 字节 `Uint8Array`）

网格按**行优先**存储：`row = 0` 为最北端 `lat1 = 40.26`，`row = 447` 为最南端 `lat0 = 39.66`；`col = 0` 为最西端 `lon0 = 116.02`，`col = 511` 为最东端 `lon1 = 116.78`。

每个像素 `p = row * 512 + col` 占 **7 字节**（偏移 `off = p * 7`）：
- `st0 = buf[off] | (buf[off + 1] << 8)`：真实步行路网最近的地铁站 `id`（`65535` 表示不可达）
- `w0_min = buf[off + 2] === 255 ? Infinity : buf[off + 2] * 0.25`：走到 `st0` 最近真实地铁出入口的步行分钟数（0.25 分钟精度）
- `st1 = buf[off + 3] | (buf[off + 4] << 8)`：真实步行路网**第 2 近**的不同地铁站 `id`（`65535` 表示无）
- `w1_min = buf[off + 5] === 255 ? Infinity : buf[off + 5] * 0.25`：走到 `st1` 的步行分钟数
- `lines10 = buf[off + 6]`：从该像素出发 **10 分钟步行内可达的不同地铁线路数量**（`0..4`）

---

## 3. 核心算法（浏览器端实时运行，< 15 ms）

### 3.1 任意起点 → 全城门到门地铁等时图

当用户选择任意预设地标、点击任意地铁站、或点击地图任意位置 `(lon_wgs, lat_wgs)` 时：
1. **确定起点进站方式**：
   - 若直接点了某个地铁站 `sid0`：初始节点为 `(sid0, ln)`（对该站所有线路 `ln`），初始耗时 `t = params.boarding_sec`（210 秒 = 3.5 分钟）。
   - 若点了地图任意位置：在 `walk_grid.bin` 查该点对应的 `(st0, w0_min)` 与 `(st1, w1_min)`，将两者作为多源进站起点，初始耗时 `t = w_min * 60 + params.boarding_sec`。
2. **在 `(sid, line)` 扩展图上跑一次 Dijkstra**（仅 ~530 个状态节点，JS 二叉堆耗时 **< 0.5 ms**）：
   - 沿 `edges` 走同线站间边，沿 `transfers` 走换乘边；
   - 记录到达每个站 `s` 的最短出站时间 `T_st[s] = (min_line_sec[s] + params.egress_sec) / 60.0`（分钟），同时记录前驱以便悬停提示**换乘路线**（如 `10号线 → 昌平线`）。
3. **全城 `512 × 448` 网格合成**（单次线性循环 ~23 万像素，JS 耗时 **~6 ms**）：
   - 对每个像素 `p`：
     ```js
     let t = Infinity;
     if (st0 !== 65535) t = Math.min(t, T_st[st0] + w0_min);
     if (st1 !== 65535) t = Math.min(t, T_st[st1] + w1_min);
     ```
   - 根据当前用户选定的阈值 `maxMin`（滑块 15 ~ 75 分钟，默认 45 或 60 分钟），将 `t <= maxMin` 的像素按等时色阶写入 `ImageData`（建议分档等值带 + 清晰等时边界线，形成沿地铁线绽放的“霓虹葡萄串”视觉效果）。

---

## 4. 两大核心视图模式与 UI 交互

顶部提供清晰的双模式切换胶囊：**「地铁等时图」** | **「10 分钟步行覆盖」**。

### 模式 A：地铁等时图（默认）
- **交互**：
  - 顶部左侧地标下拉菜单（25 个 `landmarks`，默认选中 `国贸 CBD`）；
  - **支持直接点击地图上任意地铁站或任意位置**切换起点（起点显示呼吸脉冲 Pin）；
  - 底部时间滑块：**15 / 30 / 45 / 60 / 75 分钟**（带快捷胶囊按钮 + 连续拖动，拖动时等时圈丝滑生长）；
  - 右上角 KPI 胶囊：显示当前阈值下的**地铁可达面积（km²）** 与 **可达地铁站数（如 218 / 420 站）**；
  - 鼠标悬停地图任意点显示轻量 Tooltip：如 `距国贸约 38 分钟 · 经 10号线→4号线 · 出站步行 5 分钟`。
- **等时色阶建议**（深色底图高对比度）：
  - `0–15 min`：亮青白 `#67e8f9`
  - `15–30 min`：电光蓝 `#38bdf8`
  - `30–45 min`：紫罗兰 `#818cf8`
  - `45–60 min`：品红琥珀 `#e879f9` / `#fb7185`
  - 在 15 / 30 / 45 / 60 分钟处渲染细亮等值线边缘，突出“沿站点长出的孤岛”。

### 模式 B：地铁 10 分钟步行覆盖图
- **基础图层**（直接读取 `walk_grid.bin` 的 `w0_min`）：
  - `0–5 min`：翡翠绿 `#10b981`（alpha ~0.72）
  - `5–10 min`：天青蓝 `#0ea5e9`（alpha ~0.58）
  - `10–15 min`：暗琥珀 `#f59e0b`（alpha ~0.35，可勾选是否显示）
  - `> 15 min`：透明（透出暗色底图，形成强烈的“地铁盲区”暗色视觉）
- **两个核心子开关**（底部控制条）：
  1. **「叠加 800m 直线理想圆」**：开启后在每个地铁站 `gcj` 坐标处绘制半径 800m 的淡白色/珊瑚红虚线圆（可用高德地图比例尺换算像素半径），直观暴露**“在 800m 圆内、但真实路网 10 分钟走不到的假地铁房”**！
  2. **「多线红利模式」**：切换为按 `lines10` 着色——`1 条线`（蓝）、`2 条线`（紫）、`3 条线`（金）、`4 条线`（亮粉），一眼找出北京最顶级的轨道交通黄金地段。
- **右侧/左下统计卡片**：直接渲染 `ring_stats` 表格/对比条（二环内 → 六环内）：
  - 例如突出显示：**五环内 800m 直线圆覆盖 56.3%，但真实步行 10 分钟仅 30.9%（45.2% 是直线圆幻觉）**。

### 公共底图图层开关
- **「地铁线路网」**（默认开启）：在 Canvas 上用每条线的官方 `color` 绘制 28 条地铁线折线与站点小圆点（zoom >= 12.5 时显示站名标签）。

---

## 5. 交付要求

- 仅生成单文件 `web/metro.html`（不修改现有的 `web/index.html`）。
- 保证无 console 报错、切换模式/拖动滑块/缩放平移地图流畅无闪烁、代码结构清晰易调色。
