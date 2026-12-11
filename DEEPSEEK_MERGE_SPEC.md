# 统一网页合并规格书：将 `metro.html` 迁移整合进 `index.html`（DeepSeek 交接版）

## 0. 背景与保护基线
- 当前线上纯驾车版本（`web/index.html`）已通过 Git tag **`ep01-car-v1`**（及分支 `backup/ep01-car-v1`）完整固化。
- 独立原型 `web/metro.html` 已验证通过，所需数据位于 `web/data/beijing_metro/`（`metro_graph.json` + `walk_grid.bin`）。
- **本任务目标**：将 `web/metro.html` 的 **「地铁等时图」** 和 **「10 分钟步行覆盖」** 两大模式无损整合进 `web/index.html`，打造统一的《北京 · 城市可达性地图》单页应用。

---

## 1. 架构整合方案（最小侵入、零冲突）

### 1.1 顶层三模式切换
在 `index.html` 顶部（桌面端居中顶部，移动端紧凑胶囊，不遮挡左上起点胶囊与右上 KPI 胶囊）新增三态模式切换器：
- **`drive`**：「驾车分时」（默认模式，100% 保持现有 EP01 行为）
- **`metro`**：「地铁等时」
- **`walk`**：「10分步行」

支持 URL 参数 `?mode=drive|metro|walk` 直达任意模式（并在切换时同步 `history.replaceState`）。

### 1.2 共享同一个高德地图实例 `map`
- **绝对不要**创建第二个 `AMap.Map` 实例！直接复用 `index.html` 已初始化的 `map`（以及现有的 `#darkBasemapFilter` BiliApp/WebView 暗色兜底逻辑）。
- 叠加层分工：
  - `drive` 模式：显示现有 `#glOverlay`（WebGL 驾车 24h 等时场）+ `originMarker` + `destTags`；隐藏地铁叠加 Canvas。
  - `metro` / `walk` 模式：隐藏 `#glOverlay` 与 `destTags`，显示新增的 `#metroOverlay`（全屏 Canvas，位于 `z-index: 4`，与 `#glOverlay` 同层，复用 `map.lngLatToContainer()` 投影，绑定 `mapmove / zoomchange / resize` 重绘）。
- **懒加载**：只有当用户首次切到 `metro` 或 `walk` 时才 `fetch` `data/beijing_metro/metro_graph.json` 和 `walk_grid.bin`（并缓存），确保默认进入 `drive` 模式的首屏加载速度与 EP01 完全一致！

### 1.3 统一 UI 显隐与状态联动
- 通过在 `document.body` 上切换 `data-mode="drive|metro|walk"` 控制各模式专属面板显隐：
  - **`drive` 模式专属**：底部 24h 拥堵时间轴 + 凌晨对比按钮 `#btnCompare` + 分享海报按钮 + 驾车教程浮层。
  - **`metro` 模式专属**：底部地铁时间滑块（15/30/45/60/75 min 快捷胶囊 + 连续滑块）+ 线路网开关 + 悬停路线 Tooltip + 点击地图任意站/任意点切换起点（支持与 `landmarks` 同步）。
  - **`walk` 模式专属**：底部步行覆盖控制条（「叠加 800m 直线理想圆」开关 + 「多线红利模式」开关 + 「10–15 分钟」可选档 + 线路网开关）+ 右侧/移动端抽屉环线统计卡。
- **左上起点胶囊与右上 KPI 胶囊**：
  - `drive` / `metro` 共用左上起点胶囊（切换地标时两边同步 `originId`！）和右上 KPI（`drive` 显示驾车面积，`metro` 显示地铁可达面积 & 可达站数）。
  - `walk` 模式左上显示「北京 · 地铁 10 分钟步行覆盖」，右上显示「五环内真实覆盖 30.9%」。

---

## 2. 本次合并顺手修复的 3 个体验细节

1. **环线统计卡固定高亮「五环内」**：
   - 将 `walk` 模式统计卡的默认高亮结论固定为 **五环内**（800m 直线圆 `56.3%` vs 真实 10 分钟步行 `30.9%`，直线圆幻觉 `45.2%`），而非六环内。
2. **本机与线上高德底图无缝兼容**：
   - 保持 `index.html` 原有的 `AMAP_KEY` / `AMAP_SECURITY_CODE` 与 `#darkBasemapFilter` 逻辑不动；
   - 本机测试请访问 **`http://127.0.0.1:8000/`**（`127.0.0.1` 已加入高德白名单，可正常加载高德深色底图，务必验证 `#metroOverlay` 与高德底图完全对齐、无偏移！）。
3. **等时带边缘视觉柔化**：
   - 在 `metro` / `walk` Canvas 绘制 `walk_grid.bin` 离屏纹理时启用 `ctx.imageSmoothingEnabled = true`（高画质双线性插值），并适当调柔分档描边透明度，消除深缩放下的生硬栅格台阶感。

---

## 3. 红线与验收清单（严禁破坏）

- [ ] **不得破坏现有驾车模式**：默认打开 `index.html` 时，WebGL 24h 驾车渲染、时间轴动画、凌晨对比、地标抽屉、新手教程、移动端长按分享海报、URL 参数解析全部正常，无 console 报错。
- [ ] **合规与版权**：保留 `.amap-logo` / `.amap-copyright`，并在「这是怎么算的？」弹窗中补充地铁与步行覆盖的方法说明（OSM 真实步行路网 + 1,114 个真实地铁出入口 + 28 条运营轨交，`© OpenStreetMap contributors (ODbL)`）。
- [ ] **本地实测验收**：用 `http://127.0.0.1:8000/` 在桌面端与移动端视口分别验证 `drive` / `metro` / `walk` 三模式切换、高德底图精准对齐、滑块流畅度、以及切换回 `drive` 后无事件监听残留。
- [ ] 合并验证通过后，可将旧原型 `web/metro.html` 删除（或留待用户确认后再删）。
